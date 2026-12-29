import { createHash } from 'node:crypto';

const SHA256_HEX = /^[0-9a-f]{64}$/;

const isScopeList = (scopes) => Array.isArray(scopes) && scopes.every((scope) => typeof scope === 'string' && scope !== '');

/**
 * Parses `AUTH_API_KEYS`: a JSON array of `{ id, sha256, scopes }`. Only the
 * SHA-256 digest of each key is configured, so the setting never contains a
 * usable credential. Malformed input throws to stop the server from starting.
 */
export function parseApiKeys(value) {
  if (!value) return [];

  let keys;
  try {
    keys = JSON.parse(value);
  } catch {
    throw new Error('AUTH_API_KEYS must be valid JSON');
  }
  if (!Array.isArray(keys)) throw new Error('AUTH_API_KEYS must be a JSON array');

  return keys.map((key, index) => {
    if (typeof key?.id !== 'string' || key.id === '' || !SHA256_HEX.test(key.sha256) || !isScopeList(key.scopes)) {
      throw new Error(`AUTH_API_KEYS[${index}] must have an id, a lower-case hex sha256 digest, and a scopes array`);
    }
    return { id: key.id, sha256: key.sha256, scopes: key.scopes };
  });
}

/**
 * Builds the default authenticator. It expects an API key as the credential of
 * a bearer-scheme Authorization header.
 *
 * Any function with the same contract can replace it (e.g. to verify JWTs): it
 * receives the Express request and returns the principal `{ id, scopes }`, or
 * null when no credentials were sent. It must throw for invalid credentials.
 */
export function createApiKeyAuthenticator(apiKeys) {
  const principals = new Map(apiKeys.map(({ id, sha256, scopes }) => [sha256, { id, scopes }]));

  return (req) => {
    const header = req.get('authorization');
    if (!header) return null;

    const [scheme, credential, ...rest] = header.trim().split(/ +/);
    const wellFormed = scheme.toLowerCase() === 'bearer' && credential && rest.length === 0;
    // Keys are random and long, so a fast digest is enough, and looking up the
    // digest does not reveal anything about the key through timing.
    const principal = wellFormed && principals.get(createHash('sha256').update(credential).digest('hex'));
    if (!principal) throw new Error('invalid credentials');
    return principal;
  };
}
