import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { graphql } from 'graphql';

import { createConfiguredStore } from '../src/config/store.js';
import { createStore, store as defaultStore } from '../src/data/store.js';
import { paginate } from '../src/domain/finance.js';
import { createSubgraphSchema } from '../src/federation.js';
import { decodeCursor, encodeCursor } from '../src/pagination/cursor.js';
import { createSchema } from '../src/schema.js';
import { createFinanceService } from '../src/services/financeService.js';
import { createPubSub } from '../src/streaming/pubsub.js';

const schema = createSchema();
const sqlite = await import('../src/data/sqliteStore.js').catch((error) => {
  if (error.code !== 'ERR_UNKNOWN_BUILTIN_MODULE') throw error;
  return null;
});

function createRunner(store = createStore(), finance = createFinanceService(), targetSchema = schema) {
  const pubsub = createPubSub();
  return async (source, variableValues, context = {}) =>
    graphql({ schema: targetSchema, source, variableValues, contextValue: { store, finance, pubsub, ...context } });
}

/** Wraps a store so every call is recorded by method name. */
function countCalls(store) {
  const calls = {};
  const counted = Object.fromEntries(
    Object.entries(store).map(([name, method]) => [
      name,
      (...args) => {
        calls[name] = (calls[name] ?? 0) + 1;
        return method(...args);
      },
    ])
  );
  return { calls, counted };
}

describe('relation loaders', () => {
  it('reads each level of a nested query once', async () => {
    const store = createStore();
    for (let i = 0; i < 5; i += 1) store.createPost({ title: `Post ${i}`, content: 'x', authorId: String((i % 2) + 1) });
    const { calls, counted } = countCalls(store);

    const { data, errors } = await createRunner(counted)('{ users { id posts { authorId: id author { id } } } }');
    assert.equal(errors, undefined);
    assert.deepEqual(calls, { listUsers: 1, listPostsByAuthors: 1, getUsersByIds: 1 });
    for (const user of data.users) assert.ok(user.posts.every((post) => post.author.id === user.id));
  });

  it('sees changes made earlier in the same operation', async () => {
    const { data } = await createRunner()(`mutation {
      a: createPost(title: "A", content: "x", authorId: "1") { author { name } }
      updateUser(id: "1", name: "Renamed") { id }
      b: createPost(title: "B", content: "x", authorId: "1") { author { name posts { id } } }
    }`);
    assert.equal(data.a.author.name, 'Ada Lovelace');
    assert.equal(data.b.author.name, 'Renamed');
    assert.equal(data.b.author.posts.length, 3);
  });
});

describe('cursor pagination', () => {
  const PAGE = `query ($first: Int, $after: String) {
    usersConnection(first: $first, after: $after) {
      edges { cursor node { id } }
      pageInfo { hasNextPage hasPreviousPage startCursor endCursor }
    }
  }`;

  it('neither skips nor repeats records while others are deleted and created', async () => {
    const store = createStore();
    for (const name of ['C', 'D', 'E']) store.createUser({ name, email: `${name}@example.com` });
    const run = createRunner(store);
    const page = async (after) => (await run(PAGE, { first: 2, after })).data.usersConnection;

    const first = await page();
    assert.deepEqual(first.edges.map(({ node }) => node.id), ['1', '2']);
    assert.deepEqual({ ...first.pageInfo }, {
      hasNextPage: true,
      hasPreviousPage: false,
      startCursor: first.edges[0].cursor,
      endCursor: first.edges[1].cursor,
    });

    // Even the record the cursor points at may disappear.
    store.deleteUser('2');
    const second = await page(first.pageInfo.endCursor);
    assert.deepEqual(second.edges.map(({ node }) => node.id), ['3', '4']);
    store.createUser({ name: 'F', email: 'f@example.com' });
    const third = await page(second.pageInfo.endCursor);
    assert.deepEqual(third.edges.map(({ node }) => node.id), ['5', '6']);
    assert.equal(third.pageInfo.hasNextPage, false);
    assert.equal(third.pageInfo.hasPreviousPage, true);
  });

  it('rejects malformed cursors, cursors of other collections and bad sizes', async () => {
    const run = createRunner();
    for (const variables of [{ after: 'nonsense' }, { after: encodeCursor('post', '1') }, { first: 0 }, { first: 101 }]) {
      const { errors } = await run(PAGE, variables);
      assert.equal(errors[0].extensions.code, 'BAD_USER_INPUT', JSON.stringify(variables));
    }
    assert.equal(decodeCursor('item', encodeCursor('item', 'é:1')), 'é:1');
  });

  it('pages through finance records and matches offset paging', async () => {
    const run = createRunner();
    const all = (await run('{ tradeHistory { trades { id } } }')).data.tradeHistory.trades.map(({ id }) => id);
    assert.ok(all.length > 1);

    const seen = [];
    let after = null;
    do {
      const { data, errors } = await run(
        'query ($after: String) { tradeHistory(limit: 1, after: $after) { trades { id } pageInfo { hasNextPage endCursor } } }',
        { after }
      );
      assert.equal(errors, undefined);
      seen.push(...data.tradeHistory.trades.map(({ id }) => id));
      after = data.tradeHistory.pageInfo.hasNextPage ? data.tradeHistory.pageInfo.endCursor : null;
    } while (after);
    assert.deepEqual(seen, all);
  });

  it('reports unusable finance cursors as bad input', async () => {
    const run = createRunner();
    for (const args of [`after: "${encodeCursor('trade', 'gone')}"`, 'after: "x"', `after: "${encodeCursor('trade', 'x')}", offset: 1`]) {
      const { errors } = await run(`{ tradeHistory(${args}) { trades { id } } }`);
      assert.equal(errors[0].extensions.code, 'BAD_USER_INPUT', args);
    }
  });

  it('always makes progress when upstream ids repeat', () => {
    const records = [{ id: 'a' }, { id: 'a' }, { id: 'b' }];
    const { pageInfo } = paginate(records, { limit: 1 });
    assert.deepEqual(paginate(records, { limit: 1, after: pageInfo.endCursor }).items, [{ id: 'b' }]);
  });

  it('follows cursors of numeric upstream ids', () => {
    const records = [{ id: 1 }, { id: 2 }];
    const { pageInfo } = paginate(records, { limit: 1 });
    assert.deepEqual(paginate(records, { limit: 1, after: pageInfo.endCursor }).items, [{ id: 2 }]);
  });

  it('rejects a cursor whose id repeats further apart instead of skipping records', () => {
    const records = [{ id: 'a' }, { id: 'b' }, { id: 'a' }, { id: 'c' }];
    const { pageInfo } = paginate(records, { limit: 1 });
    assert.throws(() => paginate(records, { limit: 1, after: pageInfo.endCursor }), /several separate items/);
  });

  it('keeps upstream errors and partial data when a cursor cannot be located', async () => {
    const fail = async () => {
      throw new Error('down');
    };
    const list = async () => [{ id: 'x' }];
    const finance = createFinanceService({
      connectors: {
        openTrading: { listAccounts: list, listTrades: fail, listOrders: list },
        portfolioWatcher: { listPositions: fail, listPerformanceSnapshots: list },
        taxBreak: { mapTradesToTaxEvents: async () => [], estimateTax: async () => ({ events: [] }) },
      },
      logger: { error() {} },
    });
    const after = (kind) => ({ limit: 1, after: encodeCursor(kind, 'gone') });

    const overview = await finance.portfolioOverview(after('position'));
    const history = await finance.tradeHistory(after('trade'));
    const estimate = await finance.taxEstimate({ taxYear: 2024, ...after('taxEvent') });
    assert.equal(overview.accounts.length, 1);
    assert.deepEqual(history.orders, []);
    for (const result of [overview, history, estimate]) {
      assert.ok(result.errors.length > 0);
      assert.equal(result.pageInfo.hasNextPage, false);
    }
  });

  it('keeps the estimate error when the local fallback cannot locate a cursor', async () => {
    const empty = async () => [];
    const finance = createFinanceService({
      connectors: {
        openTrading: { listAccounts: empty, listTrades: empty, listOrders: empty },
        portfolioWatcher: { listPositions: empty, listPerformanceSnapshots: empty },
        taxBreak: {
          mapTradesToTaxEvents: empty,
          estimateTax: async () => {
            throw new Error('down');
          },
        },
      },
      logger: { error() {} },
    });

    const result = await finance.taxEstimate({ taxYear: 2024, limit: 1, after: encodeCursor('taxEvent', 'gone') });
    assert.deepEqual(result.events, []);
    assert.equal(result.errors.length, 1);
  });
});

describe('store selection', () => {
  it('uses the in-memory store unless told otherwise', async () => {
    assert.equal(await createConfiguredStore({}), defaultStore);
    await assert.rejects(createConfiguredStore({ DATA_STORE: 'mongo' }), /DATA_STORE/);
  });
});

describe('SQLite store', { skip: !sqlite && 'node:sqlite is not available' }, () => {
  function withDirectory(run) {
    const directory = mkdtempSync(join(tmpdir(), 'store-'));
    try {
      return run(join(directory, 'nested', 'test.sqlite'));
    } finally {
      rmSync(directory, { recursive: true });
    }
  }

  it('behaves like the in-memory store', () => {
    const scenario = (store) => [
      store.createUser({ name: 'Érica 50%', email: 'Erica@Example.com' }),
      store.createPost({ title: 'Third', content: 'c', authorId: '3' }),
      store.createPost({ title: 'Fourth', content: 'c', authorId: '1' }),
      store.listUsers(),
      store.listUsers({ search: ' ÉRICA 50% ' }),
      store.listUsers({ search: '_' }),
      store.listUsers({ limit: 1, offset: 1 }),
      store.listUsers({ limit: 0 }),
      store.listUsers({ afterId: '1', limit: 1 }),
      store.listPosts({ authorId: '1' }),
      store.listPosts({ authorId: 'nope' }),
      store.listPosts({ search: 'th', authorId: '3', offset: null }),
      store.getUser('99'),
      store.getUser("1' OR 1=1"),
      store.getUsersByIds(['3', '1', 'x']),
      store.getPostsByIds(['2']),
      store.listPostsByAuthor('1'),
      store.listPostsByAuthors(['1', '3']),
      store.findUserByEmail(' erica@example.COM '),
      store.updateUser('3', { name: 'Erica' }),
      store.updateUser('3', { email: 'new@example.com' }),
      store.findUserByEmail('new@example.com'),
      store.updateUser('99', { name: 'x' }),
      store.updatePost('3', { title: 'Renamed', content: undefined }),
      store.deletePost('4'),
      store.deletePost('4'),
      // Ids are not reused after the newest record was deleted.
      store.createPost({ title: 'Fifth', content: 'c', authorId: '1' }),
      store.deletePost('3'),
      store.deleteUser('3'),
      store.listUsers(),
      store.listPosts(),
    ];
    const store = sqlite.createSqliteStore({ file: ':memory:', seed: true });
    assert.deepEqual(scenario(store), scenario(createStore()));
    store.close();
  });

  it('keeps data across restarts and seeds only a new database', () => {
    withDirectory((file) => {
      let store = sqlite.createSqliteStore({ file, seed: true });
      store.deletePost('1');
      store.createUser({ name: 'Grace', email: 'grace@example.com' });
      store.close();

      store = sqlite.createSqliteStore({ file, seed: true });
      assert.deepEqual(store.listUsers().map(({ name }) => name), ['Ada Lovelace', 'Alan Turing', 'Grace']);
      assert.deepEqual(store.listPosts().map(({ id }) => id), ['2']);
      store.close();
    });
  });

  it('starts empty without seeding and enforces its constraints', () => {
    const store = sqlite.createSqliteStore({ file: ':memory:' });
    assert.deepEqual(store.listUsers(), []);
    const { id } = store.createUser({ name: 'A', email: 'a@example.com' });
    assert.throws(() => store.createUser({ name: 'B', email: 'A@example.com' }), { message: /UNIQUE/, constraint: 'unique' });
    assert.throws(() => store.createPost({ title: 't', content: 'c', authorId: '999' }), { constraint: 'foreign_key' });
    store.createPost({ title: 't', content: 'c', authorId: id });
    assert.throws(() => store.deleteUser(id), { message: /FOREIGN KEY/, constraint: 'foreign_key' });
    store.close();
  });

  it('refuses a database written by a newer version', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const directory = mkdtempSync(join(tmpdir(), 'store-'));
    const file = join(directory, 'future.sqlite');
    const db = new DatabaseSync(file);
    db.exec('PRAGMA user_version = 999');
    db.close();
    assert.throws(() => sqlite.createSqliteStore({ file }), /newer version/);
    rmSync(directory, { recursive: true });
  });

  it('serves the GraphQL API', async () => {
    const store = await createConfiguredStore({ DATA_STORE: 'sqlite', SQLITE_FILE: ':memory:', SQLITE_SEED: 'true' });
    const run = createRunner(store);
    const { data, errors } = await run('{ users { name posts { title author { id } } } }');
    assert.equal(errors, undefined);
    assert.equal(data.users[0].posts[0].author.id, '1');
    const conflict = await run('mutation { createUser(name: "X", email: "ADA@example.com") { id } }');
    assert.equal(conflict.errors[0].extensions.code, 'CONFLICT');
    store.close();
  });
});

describe('federation subgraph', () => {
  const ENTITIES = `query ($representations: [_Any!]!) {
    _entities(representations: $representations) { ... on User { name } ... on Post { title } }
  }`;
  const representations = [{ __typename: 'User', id: '1' }, { __typename: 'Post', id: '2' }, { __typename: 'User', id: '99' }];

  it('publishes its SDL and resolves entities by key', async () => {
    const run = createRunner(createStore(), undefined, createSubgraphSchema());
    const { data } = await run('{ _service { sdl } }');
    assert.match(data._service.sdl, /type User\s+@key\(fields: "id"\)/);
    assert.match(data._service.sdl, /type Post\s+@key\(fields: "id"\)/);

    const entities = await run(ENTITIES, { representations });
    assert.equal(entities.errors, undefined);
    assert.deepEqual(entities.data._entities.map((entity) => entity && { ...entity }), [
      { name: 'Ada Lovelace' },
      { title: 'On computable numbers' },
      null,
    ]);
  });

  it('protects the federation fields', async () => {
    const run = createRunner(createStore(), undefined, createSubgraphSchema({ authRequired: true }));
    const code = async (query, scopes) =>
      (await run(query, { representations }, { principal: scopes && { id: 'x', scopes } })).errors?.[0].extensions.code;
    assert.equal(await code(ENTITIES), 'UNAUTHENTICATED');
    assert.equal(await code(ENTITIES, ['users:read']), 'FORBIDDEN');
    assert.equal(await code(ENTITIES, ['users:read', 'posts:read']), undefined);
    assert.equal(await code('{ _service { sdl } }', ['users:read']), 'FORBIDDEN');
    assert.equal(await code('{ _service { sdl } }', ['schema:read']), undefined);
  });
});
