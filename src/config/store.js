import { store as memoryStore } from '../data/store.js';

/**
 * Selects the data store from `DATA_STORE`: `memory` (default, resets on
 * restart) or `sqlite`, which persists to `SQLITE_FILE`.
 */
export async function createConfiguredStore(env = process.env) {
  const kind = env.DATA_STORE || 'memory';
  if (kind === 'memory') return memoryStore;
  if (kind !== 'sqlite') throw new Error('DATA_STORE must be one of: memory, sqlite');

  // Imported on demand: node:sqlite does not exist in every supported Node.js version.
  let sqlite;
  try {
    sqlite = await import('../data/sqliteStore.js');
  } catch (error) {
    if (error.code !== 'ERR_UNKNOWN_BUILTIN_MODULE') throw error;
    throw new Error('DATA_STORE=sqlite requires Node.js 22.13 or newer', { cause: error });
  }
  return sqlite.createSqliteStore({ file: env.SQLITE_FILE || '.data/graphql.sqlite', seed: env.SQLITE_SEED === 'true' });
}
