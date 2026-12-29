import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { GraphQLError } from 'graphql';

const MANIFEST_FORMAT = 'apollo-persisted-query-manifest';
// Apollo Server prefixes the keys it looks up in its persisted-query cache.
const APOLLO_CACHE_PREFIX = 'apq:';

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

/**
 * Builds the allow-list from an Apollo persisted query manifest, the format
 * written by `@apollo/generate-persisted-query-manifest`. Every id must be the
 * SHA-256 of its body, because clients and servers address operations by it.
 */
export function createPersistedOperations(manifest) {
  if (manifest?.format !== MANIFEST_FORMAT || manifest.version !== 1 || !Array.isArray(manifest.operations)) {
    throw new Error(`persisted operations must be a version 1 ${MANIFEST_FORMAT}`);
  }

  const bodies = new Map();
  for (const { id, body, name } of manifest.operations) {
    if (typeof body !== 'string' || sha256(body) !== id) {
      throw new Error(`persisted operation "${name ?? id}" has an id that is not the SHA-256 of its body`);
    }
    bodies.set(id, body);
  }

  return {
    /** Operation text for a hash, or undefined when it is not registered. */
    get: (hash) => bodies.get(hash),

    /** Returns an error when the operation text is not registered. */
    check: (query) =>
      bodies.has(sha256(query))
        ? null
        : new GraphQLError('Operation is not in the persisted operations allow-list.', {
            extensions: { code: 'OPERATION_NOT_ALLOWED' },
          }),

    /** Read-only cache serving the manifest to Apollo's hash-only requests. */
    apolloCache: {
      get: async (key) => bodies.get(key.startsWith(APOLLO_CACHE_PREFIX) ? key.slice(APOLLO_CACHE_PREFIX.length) : key),
      set: async () => {},
      delete: async () => false,
    },
  };
}

export function loadPersistedOperations(file) {
  return createPersistedOperations(JSON.parse(readFileSync(file, 'utf8')));
}
