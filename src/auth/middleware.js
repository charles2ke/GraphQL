import { MemoryStore, ipKeyGenerator, rateLimit } from 'express-rate-limit';

const RATE_LIMIT_WINDOW_MS = 60_000;

/** Answers in the error format of the endpoint: GraphQL errors, or the export's `{ error }`. */
function sendRequestError(req, res, status, code, message) {
  res.status(status).json(
    req.baseUrl === '/export' ? { error: message, code } : { errors: [{ message, extensions: { code } }] }
  );
}

/**
 * Middleware shared by /graphql, /graphql/stream and /export. It sets
 * `req.principal`, applies the per-minute rate limit, and answers 401 when
 * credentials were sent but are invalid. Requests without credentials
 * continue anonymously and are stopped by the field and dataset policies.
 *
 * A second budget of the same size counts failed logins per IP and is checked
 * before authentication, so once it is used up no further credentials from that
 * address are verified. Successful authentication gives its attempt back.
 */
export function createRequestGuards({ authRequired, authenticate, rateLimitPerMinute }) {
  const guards = [];
  const limited = rateLimitPerMinute > 0;
  const ipKey = (req) => `ip:${ipKeyGenerator(req.ip)}`;
  const createLimiter = (options) =>
    rateLimit({
      windowMs: RATE_LIMIT_WINDOW_MS,
      limit: rateLimitPerMinute,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      handler: (req, res) => sendRequestError(req, res, 429, 'RATE_LIMITED', 'Too many requests. Please retry later.'),
      ...options,
    });

  if (authRequired) {
    const attempts = limited ? new MemoryStore() : null;
    if (limited) guards.push(createLimiter({ store: attempts, keyGenerator: ipKey }));

    guards.push(async (req, _res, next) => {
      try {
        req.principal = await authenticate(req);
        await attempts?.decrement(ipKey(req));
      } catch {
        req.invalidCredentials = true;
      }
      next();
    });
  }

  if (limited) {
    guards.push(createLimiter({ keyGenerator: (req) => (req.principal ? `principal:${req.principal.id}` : ipKey(req)) }));
  }

  guards.push((req, res, next) => {
    if (!req.invalidCredentials) return next();
    res.set('WWW-Authenticate', 'Bearer');
    sendRequestError(req, res, 401, 'UNAUTHENTICATED', 'Invalid credentials.');
  });

  return guards;
}
