import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { parse } from 'graphql';

import { createApp } from '../src/app.js';
import { parseApiKeys } from '../src/auth/apiKeys.js';
import { loadCorsOptions } from '../src/config/cors.js';
import { loadSecurityConfig } from '../src/config/security.js';
import { loadServerConfig } from '../src/config/server.js';
import { createStore } from '../src/data/store.js';
import { createLogger } from '../src/observability/logger.js';
import { createMetrics } from '../src/observability/metrics.js';
import { createSchema } from '../src/schema.js';
import { createFinanceService } from '../src/services/financeService.js';
import { createPubSub } from '../src/streaming/pubsub.js';
import { measureOperation } from '../src/validation/operationLimits.js';
import { createPersistedOperations } from '../src/validation/persistedOperations.js';

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const as = (key) => ({ authorization: ['Bearer', key].join(' ') });

const API_KEYS = JSON.stringify([
  { id: 'admin', sha256: sha256('admin-key'), scopes: ['*'] },
  { id: 'users-only', sha256: sha256('users-key'), scopes: ['users:read'] },
  { id: 'finance-only', sha256: sha256('finance-key'), scopes: ['finance:read'] },
]);
const PRODUCTION = { NODE_ENV: 'production', AUTH_API_KEYS: API_KEYS };

/** Boots the real wiring; `env` feeds the security and server settings. */
async function withApp(env, run, overrides = {}) {
  const lines = [];
  const { httpServer, shutdown } = await createApp({
    config: loadServerConfig(env),
    security: loadSecurityConfig(env),
    corsOptions: loadCorsOptions(env),
    store: createStore(),
    finance: createFinanceService(),
    logger: createLogger({ write: (line) => lines.push(JSON.parse(line)) }),
    metrics: createMetrics(),
    pubsub: createPubSub(),
    ...overrides,
  });
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${httpServer.address().port}`;

  const post = async (body, headers = {}, path = '/graphql') => {
    const response = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(typeof body === 'string' ? { query: body } : body),
    });
    const text = await response.text();
    return { status: response.status, headers: response.headers, text, body: text.startsWith('{') ? JSON.parse(text) : undefined };
  };

  try {
    await run({ baseUrl, post, lines });
  } finally {
    await shutdown();
  }
}

const codes = ({ body }) => (body.errors ?? []).map((error) => error.extensions.code);

describe('authentication and authorization', () => {
  it('is off by default, required in production, and rejects invalid settings', () => {
    assert.equal(loadSecurityConfig({}).authRequired, false);
    assert.equal(loadSecurityConfig({ NODE_ENV: 'production' }).authRequired, true);
    assert.equal(loadSecurityConfig({ NODE_ENV: 'production', AUTH_MODE: 'off' }).authRequired, false);
    assert.throws(() => loadSecurityConfig({ AUTH_MODE: 'no' }), /AUTH_MODE/);
    assert.throws(() => loadSecurityConfig({ GRAPHQL_MAX_COMPLEXITY: 'lots' }), /GRAPHQL_MAX_COMPLEXITY/);
    assert.throws(() => parseApiKeys('{'), /valid JSON/);
    assert.throws(() => parseApiKeys('[{"id":"a","sha256":"plain","scopes":[]}]'), /AUTH_API_KEYS\[0\]/);
  });

  it('denies every root field to unauthenticated callers', async () => {
    const schema = createSchema({ authRequired: true });
    const roots = [schema.getQueryType(), schema.getMutationType()].flatMap((type) => Object.values(type.getFields()));
    for (const field of roots) {
      assert.throws(() => field.resolve({}, {}, {}, {}), (error) => error.extensions.code === 'UNAUTHENTICATED', field.name);
    }
    for (const field of Object.values(schema.getSubscriptionType().getFields())) {
      assert.throws(() => field.subscribe({}, {}, {}, {}), (error) => error.extensions.code === 'UNAUTHENTICATED', field.name);
    }
  });

  it('checks scopes per field, including nested relations', async () => {
    await withApp(PRODUCTION, async ({ post }) => {
      assert.deepEqual(codes(await post('{ users { id } }')), ['UNAUTHENTICATED']);

      const plain = await post('{ user(id: "1") { name } }', as('users-key'));
      assert.deepEqual(plain.body, { data: { user: { name: 'Ada Lovelace' } } });

      const nested = await post('{ user(id: "1") { name posts { id } } }', as('users-key'));
      assert.deepEqual(codes(nested), ['FORBIDDEN']);
      assert.deepEqual(nested.body.errors[0].path, ['user', 'posts']);

      const finance = '{ taxEstimate(taxYear: 2025) { taxYear } }';
      assert.deepEqual(codes(await post(finance, as('users-key'))), ['FORBIDDEN']);
      assert.deepEqual(codes(await post(finance, as('finance-key'))), []);
    });
  });

  it('blocks mutations before they change data', async () => {
    await withApp(PRODUCTION, async ({ post }) => {
      const mutation = 'mutation { deletePost(id: "1") { id } }';
      assert.deepEqual(codes(await post(mutation)), ['UNAUTHENTICATED']);
      assert.deepEqual(codes(await post(mutation, as('users-key'))), ['FORBIDDEN']);
      assert.deepEqual(codes(await post('{ post(id: "1") { id } }', as('admin-key'))), []);
      assert.equal((await post(mutation, as('admin-key'))).body.data.deletePost.id, '1');
    });
  });

  it('answers 401 to invalid credentials on every endpoint', async () => {
    await withApp(PRODUCTION, async ({ baseUrl, post }) => {
      for (const headers of [as('wrong'), { authorization: 'Basic abc' }]) {
        const response = await post('{ users { id } }', headers);
        assert.equal(response.status, 401);
        assert.equal(response.headers.get('www-authenticate'), 'Bearer');
        assert.deepEqual(codes(response), ['UNAUTHENTICATED']);
      }
      assert.equal((await post('{ users { id } }', as('wrong'), '/graphql/stream')).status, 401);
      const exported = await fetch(`${baseUrl}/export/users`, { headers: as('wrong') });
      assert.equal(exported.status, 401);
      assert.equal((await exported.json()).code, 'UNAUTHENTICATED');
    });
  });

  it('gates subscriptions and streamed operations', async () => {
    await withApp(PRODUCTION, async ({ post }) => {
      const subscription = await post('subscription { userCreated { id } }', {}, '/graphql/stream');
      assert.match(subscription.text, /UNAUTHENTICATED/);
      const query = await post('{ posts { id } }', as('users-key'), '/graphql/stream');
      assert.match(query.text, /FORBIDDEN/);
      assert.doesNotMatch(query.text, /"id"/);
    });
  });

  it('gates exports per dataset', async () => {
    await withApp(PRODUCTION, async ({ baseUrl }) => {
      const status = async (path, key) => (await fetch(`${baseUrl}/export${path}`, { headers: key ? as(key) : {} })).status;
      assert.equal(await status(''), 401);
      assert.equal(await status('/users'), 401);
      assert.equal(await status('/constructor'), 401);
      // The users export counts posts, so it needs both read scopes.
      assert.equal(await status('/users', 'users-key'), 403);
      assert.equal(await status('/trades.xlsx', 'users-key'), 403);
      assert.equal(await status('/trades.xlsx', 'finance-key'), 200);
      assert.equal(await status('/users', 'admin-key'), 200);
      assert.equal(await status('/constructor', 'admin-key'), 404);
    });
  });

  it('accepts a custom authenticator and warns about unusable settings', async () => {
    const authenticate = async (req) => (req.get('x-user') ? { id: req.get('x-user'), scopes: ['users:read'] } : null);
    await withApp({ AUTH_MODE: 'required' }, async ({ post, lines }) => {
      assert.deepEqual(codes(await post('{ users { id } }', { 'x-user': 'eve' })), []);
      assert.ok(!lines.some(({ level }) => level === 'warn'));
    }, { authenticate });
    await withApp({ AUTH_MODE: 'required' }, async ({ lines }) => {
      assert.ok(lines.some(({ level, message }) => level === 'warn' && /AUTH_API_KEYS is empty/.test(message)));
    });
  });

  it('rejects malformed custom principal scopes on GraphQL and exports', async () => {
    const authenticate = (req) => ({ id: 'custom', scopes: req.get('x-scopes') });
    await withApp({ AUTH_MODE: 'required' }, async ({ post, baseUrl }) => {
      for (const scopes of ['reports:*', 'users:read-extra']) {
        assert.deepEqual(codes(await post('{ users { id } }', { 'x-scopes': scopes })), ['FORBIDDEN']);
        const response = await fetch(`${baseUrl}/export`, { headers: { 'x-scopes': scopes } });
        assert.equal(response.status, 403);
      }
    }, { authenticate });
  });
});

describe('operation limits', () => {
  const schema = createSchema();
  const measure = (query, variables) => measureOperation({ schema, document: parse(query), variables });

  it('multiplies nested lists by the requested page size', () => {
    assert.equal(measure('{ user(id: "1") { name } }').cost, 1);
    assert.equal(measure('{ users(limit: 10) { posts { id } } }').cost, 1 + 10 * (1 + 1 + 25));
    assert.equal(measure('query ($n: Int = 4) { users(limit: $n) { id } }').cost, 5);
    assert.equal(measure('query ($n: Int = 4) { users(limit: $n) { id } }', { n: 9 }).cost, 10);
    assert.equal(measure('{ usersConnection(first: 5) { edges { node { id } } } }').cost, 1 + 1 + 5 * (1 + 1));
  });

  it('counts aliases through fragments without expanding them exponentially', () => {
    const levels = Array.from({ length: 40 }, (_, i) => `fragment F${i} on Query { ...F${i + 1} ...F${i + 1} }`).join('\n');
    const { aliases } = measure(`{ ...F0 } ${levels} fragment F40 on Query { a: users { id } }`);
    assert.equal(aliases, 2 ** 40);
  });

  it('rejects abusive operations before any resolver runs, on both endpoints', async () => {
    const store = createStore();
    let reads = 0;
    const listUsers = store.listUsers;
    store.listUsers = (...args) => {
      reads += 1;
      return listUsers(...args);
    };

    await withApp({}, async ({ post }) => {
      const aliased = `{ ${Array.from({ length: 16 }, (_, i) => `a${i}: users(limit: 1) { id }`).join(' ')} }`;
      const variables = { query: 'query ($n: Int) { users(limit: $n) { id } }', variables: { n: 1_000_000 } };
      for (const path of ['/graphql', '/graphql/stream']) {
        for (const [operation, code] of [[aliased, 'TOO_MANY_ALIASES'], [variables, 'QUERY_TOO_COMPLEX']]) {
          const response = await post(operation, {}, path);
          assert.equal(response.status, 400);
          assert.deepEqual(codes(response), [code]);
        }
      }
      assert.equal(reads, 0);
      assert.deepEqual(codes(await post('{ users { posts { author { name } } } }')), []);
    }, { store });
  });

  it('rejects batched requests', async () => {
    await withApp({}, async ({ post }) => {
      assert.equal((await post([{ query: '{ users { id } }' }, { query: '{ users { id } }' }])).status, 400);
    });
  });

  it('limits requests per caller with a stable code', async () => {
    await withApp({ ...PRODUCTION, RATE_LIMIT_PER_MINUTE: '2' }, async ({ baseUrl, post }) => {
      await post('{ __typename }', as('users-key'));
      await post('{ __typename }', as('users-key'), '/graphql/stream');
      const limited = await post('{ __typename }', as('users-key'));
      assert.equal(limited.status, 429);
      assert.deepEqual(codes(limited), ['RATE_LIMITED']);
      assert.ok(limited.headers.get('retry-after'));

      const exported = await fetch(`${baseUrl}/export/users`, { headers: as('users-key') });
      assert.equal(exported.status, 429);
      assert.equal((await exported.json()).code, 'RATE_LIMITED');

      // Other callers keep their own budget; failed logins count per address.
      assert.equal((await post('{ __typename }', as('admin-key'))).status, 200);
      assert.deepEqual(
        [await post('{ a }', as('x')), await post('{ a }', as('y')), await post('{ a }', as('z'))].map(({ status }) => status),
        [401, 401, 429]
      );
      assert.equal((await fetch(`${baseUrl}/health`)).status, 200);
    });
  });

  it('stops verifying credentials once an address used up its failed logins', async () => {
    const attempted = [];
    const authenticate = async (req) => {
      attempted.push(req.headers.authorization);
      if (req.headers.authorization !== 'right') throw new Error('invalid');
      return { id: 'admin', scopes: ['*'] };
    };
    await withApp({ ...PRODUCTION, RATE_LIMIT_PER_MINUTE: '3' }, async ({ post }) => {
      const attempt = (authorization) => post('{ __typename }', { authorization });
      // Successful logins do not use up the attempt budget.
      assert.equal((await attempt('right')).status, 200);
      for (const guess of ['a', 'b', 'c']) assert.equal((await attempt(guess)).status, 401);
      const blocked = await attempt('right');
      assert.equal(blocked.status, 429);
      assert.ok(blocked.headers.get('retry-after'));
      assert.deepEqual(attempted, ['right', 'a', 'b', 'c']);
    }, { authenticate });
  });
});

describe('complexity estimate', () => {
  const schema = createSchema();
  const cost = (source, variables) => measureOperation({ schema, document: parse(source), variables }).cost;

  it('applies defaults of variables named like Object.prototype members', () => {
    for (const name of ['constructor', 'toString']) {
      const source = `query ($${name}: Int = 5000) { users(limit: $${name}) { id } }`;
      assert.equal(cost(source), 5001, name);
      assert.equal(cost(source, {}), 5001, name);
    }
  });

  it('applies a page size only to the lists it pages', () => {
    assert.equal(cost('{ portfolioOverview(limit: 0) { accounts { id } positions { id } performance { id } } }'), 11 + 26 + 1 + 26);
  });
});

describe('persisted operations', () => {
  const allowed = 'query Names { users { name } }';
  const manifest = {
    format: 'apollo-persisted-query-manifest',
    version: 1,
    operations: [{ id: sha256(allowed), name: 'Names', type: 'query', body: allowed }],
  };

  it('refuses malformed manifests', () => {
    assert.throws(() => createPersistedOperations({ operations: [] }), /version 1/);
    assert.throws(
      () => createPersistedOperations({ ...manifest, operations: [{ id: 'abc', name: 'Names', body: allowed }] }),
      /"Names" has an id that is not the SHA-256/
    );
  });

  it('runs only registered operations, by text or by hash', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'operations-'));
    const file = join(directory, 'manifest.json');
    writeFileSync(file, JSON.stringify(manifest));
    const byHash = (hash) => ({ extensions: { persistedQuery: { version: 1, sha256Hash: hash } } });

    try {
      await withApp({ PERSISTED_OPERATIONS_FILE: file }, async ({ baseUrl, post }) => {
        for (const path of ['/graphql', '/graphql/stream']) {
          for (const request of [allowed, byHash(sha256(allowed))]) {
            const response = await post(request, {}, path);
            assert.equal(response.status, 200);
            assert.match(response.text, /Ada Lovelace/);
          }
          assert.deepEqual(codes(await post('{ users { email } }', {}, path)), ['OPERATION_NOT_ALLOWED']);
          assert.deepEqual(codes(await post(byHash(sha256('{ users { email } }')), {}, path)), ['PERSISTED_QUERY_NOT_FOUND']);
          // Sending text with its hash must not register it.
          const other = '{ users { email } }';
          assert.deepEqual(codes(await post({ query: other, ...byHash(sha256(other)) }, {}, path)), ['OPERATION_NOT_ALLOWED']);
        }
        const extensions = encodeURIComponent(JSON.stringify(byHash(sha256(allowed)).extensions));
        assert.match(await (await fetch(`${baseUrl}/graphql/stream?extensions=${extensions}`)).text(), /Ada Lovelace/);
      });
    } finally {
      rmSync(directory, { recursive: true });
    }
  });

  it('rejects unknown text before GraphQL parsing and validation on GET and POST', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'operations-'));
    const file = join(directory, 'manifest.json');
    writeFileSync(file, JSON.stringify(manifest));
    try {
      await withApp({ NODE_ENV: 'production', AUTH_MODE: 'off', PERSISTED_OPERATIONS_FILE: file }, async ({ baseUrl, post }) => {
        for (const query of ['{ usres { id } }', '{ users {']) {
          const postResponse = await post(query);
          const getResponse = await fetch(`${baseUrl}/graphql?query=${encodeURIComponent(query)}`, { headers: { 'Apollo-Require-Preflight': 'true' } });
          assert.equal(postResponse.status, 400);
          assert.deepEqual(codes(postResponse), ['OPERATION_NOT_ALLOWED']);
          assert.equal(getResponse.status, 400);
          assert.deepEqual((await getResponse.json()).errors.map((error) => error.extensions.code), ['OPERATION_NOT_ALLOWED']);
        }
        const getResponse = await fetch(`${baseUrl}/graphql?query=${encodeURIComponent(allowed)}`, { headers: { 'Apollo-Require-Preflight': 'true' } });
        assert.equal(getResponse.status, 200);
        assert.match(await getResponse.text(), /Ada Lovelace/);
        const extensions = encodeURIComponent(JSON.stringify({ persistedQuery: { version: 1, sha256Hash: sha256(allowed) } }));
        const hashResponse = await fetch(`${baseUrl}/graphql?extensions=${extensions}`, { headers: { 'Apollo-Require-Preflight': 'true' } });
        assert.equal(hashResponse.status, 200);
        assert.match(await hashResponse.text(), /Ada Lovelace/);
      });
    } finally {
      rmSync(directory, { recursive: true });
    }
  });

  it('supports automatic persisted queries without an allow-list', async () => {
    await withApp({}, async ({ post }) => {
      const persisted = { extensions: { persistedQuery: { version: 1, sha256Hash: sha256(allowed) } } };
      assert.deepEqual(codes(await post(persisted)), ['PERSISTED_QUERY_NOT_FOUND']);
      assert.deepEqual(codes(await post({ query: allowed, ...persisted })), []);
      assert.equal((await post(persisted)).body.data.users.length, 2);
    });
  });
});
