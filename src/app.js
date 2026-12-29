import { createServer } from 'node:http';

import { ApolloServerPluginDrainHttpServer } from '@apollo/server/plugin/drainHttpServer';
import { expressMiddleware } from '@as-integrations/express5';
import cors from 'cors';
import express from 'express';
import { NoSchemaIntrospectionCustomRule } from 'graphql';

import { createApiKeyAuthenticator } from './auth/apiKeys.js';
import { createRequestGuards } from './auth/middleware.js';
import { loadCorsOptions } from './config/cors.js';
import { loadSecurityConfig } from './config/security.js';
import { loadServerConfig } from './config/server.js';
import { store as defaultStore } from './data/store.js';
import { createExportRouter } from './export/router.js';
import { logger as defaultLogger } from './observability/logger.js';
import { metrics as defaultMetrics } from './observability/metrics.js';
import { requestIdMiddleware } from './observability/requestId.js';
import { createSchema } from './schema.js';
import { financeService } from './services/financeService.js';
import { createApolloServer } from './server.js';
import { pubsub as defaultPubsub } from './streaming/pubsub.js';
import { createStreamRouter } from './streaming/sseRouter.js';
import { createDepthLimitRule } from './validation/depthLimit.js';
import { createOperationGuardPlugin } from './validation/operationGuardPlugin.js';
import { createOperationLimiter } from './validation/operationLimits.js';
import { loadPersistedOperations } from './validation/persistedOperations.js';

// Extra time on top of the drain period before the process is force-exited.
const FORCE_EXIT_MARGIN_MS = 5000;
// One Ctrl+C can reach the server more than once: the terminal signals the
// whole process group and `node --watch` (npm run dev) forwards it again.
const REPEAT_SIGNAL_WINDOW_MS = 1000;

/**
 * Returns a SIGTERM/SIGINT listener that runs `shutdown()` once. A further
 * signal skips the drain and exits with code 1, unless it arrives within
 * REPEAT_SIGNAL_WINDOW_MS of the first: that is a duplicate delivery of the
 * same Ctrl+C rather than a deliberate second one, so it is ignored.
 */
export function createSignalHandler({
  shutdown,
  shutdownTimeoutMs,
  logger = defaultLogger,
  exit = (code) => process.exit(code),
  now = () => performance.now(),
}) {
  let firstSignalAt = null;

  return async function onSignal(signal) {
    if (firstSignalAt !== null) {
      if (now() - firstSignalAt < REPEAT_SIGNAL_WINDOW_MS) return;
      logger.warn('forced shutdown', { signal });
      exit(1);
      return;
    }
    firstSignalAt = now();
    logger.info('shutting down', { signal, timeoutMs: shutdownTimeoutMs });

    // Backstop in case a handle keeps the event loop alive after the drain.
    setTimeout(() => {
      logger.error('shutdown timed out, forcing exit', { signal });
      exit(1);
    }, shutdownTimeoutMs + FORCE_EXIT_MARGIN_MS).unref();

    try {
      await shutdown();
      logger.info('shutdown complete', { signal });
    } catch (error) {
      logger.error('shutdown failed', { signal, error: error?.message ?? String(error) });
      process.exitCode = 1;
    }
  };
}

/**
 * Wires the HTTP server: probes, metrics, /export, /graphql/stream and
 * /graphql. Nothing listens yet, so tests can boot the exact production
 * wiring on an ephemeral port.
 *
 * `shutdown()` is idempotent: it ends open SSE streams, stops accepting
 * connections, lets in-flight requests finish (forcing sockets closed after
 * `config.shutdownTimeoutMs`) and finally flushes the finance cache and closes
 * the store.
 *
 * `authenticate` replaces the API key check; see createApiKeyAuthenticator for
 * the contract.
 */
export async function createApp({
  config = loadServerConfig(),
  security = loadSecurityConfig(),
  authenticate,
  // Cross-origin access is restricted to the CORS_ALLOWED_ORIGINS allow-list so
  // a malicious page can never read GraphQL or export responses.
  corsOptions = loadCorsOptions(),
  store = defaultStore,
  finance = financeService,
  logger = defaultLogger,
  metrics = defaultMetrics,
  pubsub = defaultPubsub,
} = {}) {
  const { authRequired } = security;
  if (!authRequired && security.production) logger.warn('authentication is disabled in production');
  if (authRequired && !authenticate && security.apiKeys.length === 0) {
    logger.warn('authentication is required but AUTH_API_KEYS is empty, so every operation will be denied');
  }

  // Loaded on demand: only federated deployments need the subgraph library.
  const buildSchema = security.federation ? (await import('./federation.js')).createSubgraphSchema : createSchema;
  const schema = buildSchema({ authRequired });
  const app = express();
  app.set('trust proxy', security.trustProxyHops);
  const httpServer = createServer(app);
  const shutdownController = new AbortController();

  const validationRules = [createDepthLimitRule(config.maxQueryDepth)];
  const checkLimits = createOperationLimiter({ schema, maxComplexity: security.maxComplexity, maxAliases: security.maxAliases });
  const persistedOperations = security.persistedOperationsFile
    ? loadPersistedOperations(security.persistedOperationsFile)
    : undefined;

  const apolloServer = createApolloServer({
    schema,
    logger,
    metrics,
    enableObservability: true,
    introspection: config.introspection,
    validationRules,
    // Signals are handled by the caller so streams and caches shut down too.
    stopOnTerminationSignals: false,
    // Without an allow-list Apollo keeps its default: automatic persisted queries.
    persistedQueries: persistedOperations && { cache: persistedOperations.apolloCache },
    plugins: [
      createOperationGuardPlugin({ checkLimits, persistedOperations }),
      ApolloServerPluginDrainHttpServer({ httpServer, stopGracePeriodMillis: config.shutdownTimeoutMs }),
    ],
  });
  await apolloServer.start();

  // Every request shares the same store; the logger is scoped to
  // the request so resolver logs can be correlated with access logs.
  const createContext = (req) => ({
    store,
    finance,
    metrics,
    pubsub,
    principal: req.principal ?? null,
    requestId: req.requestId,
    logger: logger.child?.({ requestId: req.requestId }) ?? logger,
  });

  // Every response carries an X-Request-Id (a well-formed incoming one is reused).
  app.use(requestIdMiddleware());

  // Liveness probe: the process is up and serving.
  app.get('/health', (_req, res) => res.json({ status: 'ok' }));

  // Readiness probe: reports per-upstream connector status so a degraded
  // finance cluster is visible without inspecting logs.
  app.get('/ready', async (_req, res) => {
    const health = await finance.health();
    res.status(health.status === 'ok' ? 200 : 503).json(health);
  });

  // Prometheus-style scrape endpoint for connector and GraphQL metrics.
  app.get('/metrics', (_req, res) => {
    res.set('content-type', 'text/plain; version=0.0.4').send(metrics.toPrometheus());
  });

  // Applies to everything that serves data; /graphql includes /graphql/stream.
  // CORS runs first so browsers can read rejections and preflights need no key.
  app.use(
    ['/graphql', '/export'],
    cors(corsOptions),
    createRequestGuards({
      authRequired,
      authenticate: authenticate ?? createApiKeyAuthenticator(security.apiKeys),
      rateLimitPerMinute: security.rateLimitPerMinute,
    })
  );

  // Spreadsheet downloads (.xlsx) for the same data the GraphQL API serves.
  app.use('/export', createExportRouter({ store, finance, logger, authRequired }));

  // Streaming endpoint (Server-Sent Events) for subscriptions and one-shot
  // operations, mounted before /graphql so it keeps its own body parsing.
  app.use(
    '/graphql/stream',
    express.json(),
    createStreamRouter({
      schema,
      logger,
      metrics,
      // Apollo disables introspection itself; the stream endpoint must match.
      validationRules: config.introspection ? validationRules : [...validationRules, NoSchemaIntrospectionCustomRule],
      checkLimits,
      persistedOperations,
      shutdownSignal: shutdownController.signal,
      contextValue: ({ req }) => createContext(req),
    })
  );

  app.use(
    '/graphql',
    express.json(),
    (req, res, next) => {
      const query = req.method === 'GET' ? req.query.query : req.body?.query;
      if (persistedOperations && typeof query === 'string') {
        const error = persistedOperations.check(query);
        if (error) return res.status(400).json({ errors: [{ message: error.message, extensions: error.extensions }] });
      }
      next();
    },
    expressMiddleware(apolloServer, { context: async ({ req }) => createContext(req) })
  );

  let stopping;
  function shutdown() {
    stopping ??= (async () => {
      shutdownController.abort();
      // Drains the HTTP server via ApolloServerPluginDrainHttpServer.
      await apolloServer.stop();
      await finance.close?.();
      store.close?.();
    })();
    return stopping;
  }

  return { app, httpServer, apolloServer, shutdown };
}
