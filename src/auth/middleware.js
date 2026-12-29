import { ipKeyGenerator, rateLimit } from 'express-rate-limit';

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
 * Failed logins are counted against the caller's IP before they are rejected,
 * which also limits guessing.
 */
export function createRequestGuards({ authRequired, authenticate, rateLimitPerMinute }) {
  const guards = [];

  if (authRequired) {
    guards.push(async (req, _res, next) => {
      try {
        req.principal = await authenticate(req);
      } catch {
        req.invalidCredentials = true;
      }
      next();
    });
  }

  if (rateLimitPerMinute > 0) {
    guards.push(
      rateLimit({
        windowMs: RATE_LIMIT_WINDOW_MS,
        limit: rateLimitPerMinute,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        keyGenerator: (req) => (req.principal ? `principal:${req.principal.id}` : `ip:${ipKeyGenerator(req.ip)}`),
        handler: (req, res) => sendRequestError(req, res, 429, 'RATE_LIMITED', 'Too many requests. Please retry later.'),
      })
    );
  }

  guards.push((req, res, next) => {
    if (!req.invalidCredentials) return next();
    res.set('WWW-Authenticate', 'Bearer');
    sendRequestError(req, res, 401, 'UNAUTHENTICATED', 'Invalid credentials.');
  });

  return guards;
}
