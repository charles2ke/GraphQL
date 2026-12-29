import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { normalizeSearch, seedPosts, seedUsers } from './store.js';

/**
 * Applied in order, each exactly once; `PRAGMA user_version` counts how many
 * ran. Never edit a released migration, append a new one instead.
 */
const MIGRATIONS = [
  `
  -- AUTOINCREMENT guarantees that ids are never reused after a delete.
  CREATE TABLE users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    email_key TEXT NOT NULL UNIQUE
  ) STRICT;
  CREATE TABLE posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    author_id INTEGER NOT NULL REFERENCES users (id) ON DELETE RESTRICT
  ) STRICT;
  CREATE INDEX posts_author_id ON posts (author_id);
  `,
];

const emailKey = (email) => String(email).trim().toLowerCase();

/** GraphQL ids are strings; anything that is not a row id matches nothing. */
function toRowId(id) {
  const rowId = /^[1-9]\d*$/.test(id) ? Number(id) : NaN;
  return Number.isSafeInteger(rowId) ? rowId : null;
}

const toRowIds = (ids) => JSON.stringify(ids.map(toRowId).filter((id) => id !== null));

const toUser = (row) => (row ? { id: String(row.id), name: row.name, email: row.email } : null);
const toPost = (row) =>
  row ? { id: String(row.id), title: row.title, content: row.content, authorId: String(row.author_id) } : null;

/**
 * SQLite implementation of the store contract in `store.js`, using Node's
 * built-in driver. Synchronous calls cannot interleave within one process, but
 * another process using the same file can write between a resolver's calls.
 *
 * @param {{ file: string, seed?: boolean }} options `seed` adds the demo
 *   records, only when the database is created.
 */
export function createSqliteStore({ file, seed = false }) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  // SQLite's own lower() only handles ASCII; match the in-memory store instead.
  db.function('js_lower', { deterministic: true }, (value) => value.toLowerCase());

  const insertUser = (user) =>
    db.prepare('INSERT INTO users (name, email, email_key) VALUES (?, ?, ?) RETURNING *').get(user.name, user.email, emailKey(user.email));
  const insertPost = (post) =>
    db.prepare('INSERT INTO posts (title, content, author_id) VALUES (?, ?, ?) RETURNING *').get(post.title, post.content, toRowId(post.authorId));

  function normalizeMutationError(operation) {
    try {
      return operation();
    } catch (error) {
      const message = String(error?.message ?? '');
      if (/UNIQUE constraint|SQLITE_CONSTRAINT_UNIQUE/i.test(message)) error.constraint = 'unique';
      if (/FOREIGN KEY constraint|SQLITE_CONSTRAINT_FOREIGNKEY/i.test(message)) error.constraint = 'foreign_key';
      throw error;
    }
  }

  function migrate() {
    // IMMEDIATE takes the write lock, so concurrent processes migrate in turn.
    db.exec('BEGIN IMMEDIATE');
    try {
      const { user_version: version } = db.prepare('PRAGMA user_version').get();
      if (version > MIGRATIONS.length) throw new Error(`database ${file} was created by a newer version of this service`);

      for (const migration of MIGRATIONS.slice(version)) db.exec(migration);
      db.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
      if (seed && version === 0) {
        seedUsers.forEach(insertUser);
        seedPosts.forEach(insertPost);
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  try {
    migrate();
  } catch (error) {
    db.close();
    throw error;
  }

  /** Runs a filtered, id-ordered page query. A negative LIMIT means no limit. */
  function selectPage(table, conditions, { afterId, limit, offset }) {
    const active = conditions.filter(Boolean);
    if (afterId !== undefined && afterId !== null) active.push(['id > ?', toRowId(afterId)]);
    const where = active.length > 0 ? `WHERE ${active.map(([sql]) => sql).join(' AND ')}` : '';
    return db
      .prepare(`SELECT * FROM ${table} ${where} ORDER BY id LIMIT ? OFFSET ?`)
      .all(...active.flatMap(([, ...values]) => values), limit ?? -1, offset ?? 0);
  }

  const getUser = (id) => toUser(db.prepare('SELECT * FROM users WHERE id = ?').get(toRowId(id)));
  const getPost = (id) => toPost(db.prepare('SELECT * FROM posts WHERE id = ?').get(toRowId(id)));
  const listPostsByAuthors = (authorIds) =>
    db
      .prepare('SELECT * FROM posts WHERE author_id IN (SELECT value FROM json_each(?)) ORDER BY id')
      .all(toRowIds(authorIds))
      .map(toPost);

  return {
    listUsers: ({ search, ...page } = {}) => {
      const term = normalizeSearch(search);
      const matches = term && ['(instr(js_lower(name), ?) > 0 OR instr(js_lower(email), ?) > 0)', term, term];
      return selectPage('users', [matches], page).map(toUser);
    },
    getUser,
    getUsersByIds: (ids) =>
      db.prepare('SELECT * FROM users WHERE id IN (SELECT value FROM json_each(?))').all(toRowIds(ids)).map(toUser),
    findUserByEmail: (email) => toUser(db.prepare('SELECT * FROM users WHERE email_key = ?').get(emailKey(email))),

    listPosts: ({ search, authorId, ...page } = {}) => {
      const term = normalizeSearch(search);
      const byAuthor = authorId !== undefined && authorId !== null && ['author_id = ?', toRowId(authorId)];
      const matches = term && ['(instr(js_lower(title), ?) > 0 OR instr(js_lower(content), ?) > 0)', term, term];
      return selectPage('posts', [byAuthor, matches], page).map(toPost);
    },
    getPost,
    getPostsByIds: (ids) =>
      db.prepare('SELECT * FROM posts WHERE id IN (SELECT value FROM json_each(?))').all(toRowIds(ids)).map(toPost),
    listPostsByAuthor: (authorId) => listPostsByAuthors([authorId]),
    listPostsByAuthors,

    createUser: (user) => normalizeMutationError(() => toUser(insertUser(user))),
    updateUser: (id, { name, email } = {}) =>
      normalizeMutationError(() =>
        toUser(
          db
            .prepare(
              `UPDATE users SET name = coalesce(?, name), email = coalesce(?, email), email_key = coalesce(?, email_key)
               WHERE id = ? RETURNING *`
            )
            .get(name ?? null, email ?? null, email ? emailKey(email) : null, toRowId(id))
        )
      ),
    deleteUser: (id) => normalizeMutationError(() => toUser(db.prepare('DELETE FROM users WHERE id = ? RETURNING *').get(toRowId(id)))),

    createPost: (post) => normalizeMutationError(() => toPost(insertPost(post))),
    updatePost: (id, { title, content } = {}) =>
      toPost(
        db
          .prepare('UPDATE posts SET title = coalesce(?, title), content = coalesce(?, content) WHERE id = ? RETURNING *')
          .get(title ?? null, content ?? null, toRowId(id))
      ),
    deletePost: (id) => toPost(db.prepare('DELETE FROM posts WHERE id = ? RETURNING *').get(toRowId(id))),

    /** Releases the database file on shutdown. */
    close: () => db.close(),
  };
}
