/** Environment-driven access control, operation limits and federation settings. */
import { parseApiKeys } from '../auth/apiKeys.js';
import { DEFAULT_MAX_ALIASES, DEFAULT_MAX_COMPLEXITY } from '../validation/operationLimits.js';

export const DEFAULT_RATE_LIMIT_PER_MINUTE = 600;

/**
 * Reads an integer of at least `min`. Unlike tuning knobs, a mistyped security
 * setting stops the server instead of silently using another value.
 */
function readInt(env, name, fallback, min) {
  const value = env[name];
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min) throw new Error(`${name} must be an integer of at least ${min}`);
  return parsed;
}

function readChoice(env, name, choices, fallback) {
  const value = env[name] || fallback;
  if (!choices.includes(value)) throw new Error(`${name} must be one of: ${choices.join(', ')}`);
  return value;
}

export function loadSecurityConfig(env = process.env) {
  const production = env.NODE_ENV === 'production';

  return {
    production,
    authRequired: readChoice(env, 'AUTH_MODE', ['required', 'off'], production ? 'required' : 'off') === 'required',
    apiKeys: parseApiKeys(env.AUTH_API_KEYS),
    maxComplexity: readInt(env, 'GRAPHQL_MAX_COMPLEXITY', DEFAULT_MAX_COMPLEXITY, 1),
    maxAliases: readInt(env, 'GRAPHQL_MAX_ALIASES', DEFAULT_MAX_ALIASES, 0),
    // Requests per minute and caller; 0 disables the limit.
    rateLimitPerMinute: readInt(env, 'RATE_LIMIT_PER_MINUTE', DEFAULT_RATE_LIMIT_PER_MINUTE, 0),
    // Number of reverse proxies whose X-Forwarded-For entries are trusted.
    trustProxyHops: readInt(env, 'TRUST_PROXY_HOPS', 0, 0),
    persistedOperationsFile: env.PERSISTED_OPERATIONS_FILE || null,
    federation: readChoice(env, 'GRAPHQL_FEDERATION', ['true', 'false'], 'false') === 'true',
  };
}
