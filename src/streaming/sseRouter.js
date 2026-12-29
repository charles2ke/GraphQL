import express from 'express';
import { GraphQLError, execute, getOperationAST, parse, specifiedRules, subscribe, validate } from 'graphql';

import { createSchema } from '../schema.js';

const DEFAULT_HEARTBEAT_MS = 15000;
const SSE_HEADERS = {
  'content-type': 'text/event-stream',
  'cache-control': 'no-cache, no-transform',
  connection: 'keep-alive',
  // Disable proxy buffering so events reach the client immediately.
  'x-accel-buffering': 'no',
};

/** Reads a parameter that is JSON text in query strings and an object in bodies. */
function readJson(source, name) {
  if (typeof source[name] !== 'string') return source[name];
  try {
    return JSON.parse(source[name]);
  } catch {
    throw new GraphQLError(`Invalid "${name}" parameter: expected JSON.`, { extensions: { code: 'BAD_USER_INPUT' } });
  }
}

function readOperation(req, persistedOperations) {
  const source = req.method === 'GET' ? req.query : req.body ?? {};
  const { operationName } = source;
  let { query } = source;
  const variables = readJson(source, 'variables');

  // Clients of the persisted operations allow-list may send only the hash.
  const hash = persistedOperations && readJson(source, 'extensions')?.persistedQuery?.sha256Hash;
  if (hash && query === undefined) {
    query = persistedOperations.get(hash);
    if (!query) throw new GraphQLError('PersistedQueryNotFound', { extensions: { code: 'PERSISTED_QUERY_NOT_FOUND' } });
  }

  if (typeof query !== 'string' || query.trim() === '') {
    throw new GraphQLError('A GraphQL "query" is required.', { extensions: { code: 'BAD_USER_INPUT' } });
  }

  const notAllowed = persistedOperations?.check(query);
  if (notAllowed) throw notAllowed;

  return { query, variables: variables ?? undefined, operationName: operationName ?? undefined };
}

function writeEvent(res, event, data) {
  let flushed = res.write(`event: ${event}\n`);
  if (data !== undefined) flushed = res.write(`data: ${JSON.stringify(data)}\n`) && flushed;
  return res.write('\n') && flushed;
}

/**
 * Resolves once the socket has flushed its buffer, or immediately when the
 * request is already aborted, so a slow client cannot make the server buffer
 * payloads without bound.
 */
function waitForDrain(res, signal) {
  return new Promise((resolve) => {
    if (signal.aborted || res.writableEnded) {
      resolve();
      return;
    }
    const finish = () => {
      res.off('drain', finish);
      res.off('close', finish);
      res.off('error', finish);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    res.once('drain', finish);
    res.once('close', finish);
    res.once('error', finish);
    signal.addEventListener('abort', finish, { once: true });
  });
}

/**
 * Express router streaming GraphQL results over Server-Sent Events.
 *
 * `GET|POST /graphql/stream` accepts the usual `query`/`variables`/
 * `operationName` payload. Subscriptions stream one `next` event per emitted
 * result and finish with `complete`; queries and mutations are executed once
 * and streamed as a single `next` + `complete` pair, so a single client
 * transport covers every operation type.
 *
 * `validationRules` run in addition to the spec rules (e.g. the depth limit).
 * `checkLimits` may reject a valid operation before it runs, and
 * `persistedOperations` restricts requests to registered operations.
 * When `shutdownSignal` aborts, open streams end without a `complete` event,
 * telling clients to reconnect elsewhere, and new requests get a 503.
 */
export function createStreamRouter({
  schema = createSchema(),
  contextValue,
  heartbeatMs = DEFAULT_HEARTBEAT_MS,
  logger,
  metrics,
  validationRules = [],
  checkLimits,
  persistedOperations,
  shutdownSignal,
} = {}) {
  const router = express.Router();
  const rules = [...specifiedRules, ...validationRules];
  const activeStreams = new Set();

  // One listener for the whole router instead of one per request.
  shutdownSignal?.addEventListener(
    'abort',
    () => {
      for (const controller of activeStreams) controller.abort();
    },
    { once: true }
  );

  async function handle(req, res) {
    if (shutdownSignal?.aborted) {
      res.status(503).json({
        errors: [{ message: 'Server is shutting down.', extensions: { code: 'SERVICE_UNAVAILABLE' } }],
      });
      return;
    }

    let operation;
    try {
      operation = readOperation(req, persistedOperations);
    } catch (error) {
      res.status(400).json({ errors: [{ message: error.message, extensions: error.extensions }] });
      return;
    }

    let document;
    try {
      document = parse(operation.query);
    } catch (error) {
      res.status(400).json({ errors: [{ message: error.message }] });
      return;
    }

    const validationErrors = validate(schema, document, rules);
    if (validationErrors.length > 0) {
      res.status(400).json({ errors: validationErrors.map((error) => ({ message: error.message })) });
      return;
    }

    const limitError = checkLimits?.({ document, operationName: operation.operationName, variables: operation.variables });
    if (limitError) {
      res.status(400).json({ errors: [{ message: limitError.message, extensions: limitError.extensions }] });
      return;
    }

    const operationType = getOperationAST(document, operation.operationName)?.operation;

    // GET requests may be prefetched or replayed, so they must stay side-effect free.
    if (req.method === 'GET' && operationType === 'mutation') {
      res.set('Allow', 'POST').status(405).json({
        errors: [
          { message: 'Mutations must be sent with POST.', extensions: { code: 'METHOD_NOT_ALLOWED' } },
        ],
      });
      return;
    }

    // Aborts in-flight subscriptions as soon as the client goes away or the
    // server starts shutting down.
    const controller = new AbortController();
    activeStreams.add(controller);
    res.on('close', () => {
      activeStreams.delete(controller);
      controller.abort();
    });

    const args = {
      schema,
      document,
      variableValues: operation.variables,
      operationName: operation.operationName,
    };

    const isSubscription = operationType === 'subscription';

    let result;
    try {
      // Context construction is awaited here so a throwing/rejecting context
      // factory answers the request instead of becoming an unhandled rejection.
      args.contextValue = {
        ...(typeof contextValue === 'function' ? await contextValue({ req }) : contextValue ?? {}),
        signal: controller.signal,
      };
      result = await (isSubscription ? subscribe(args) : execute(args));
    } catch (error) {
      res.status(500).json({ errors: [{ message: error?.message ?? String(error) }] });
      return;
    }

    // Queries, mutations, and failed subscription setups produce a single
    // ExecutionResult instead of an async iterator.
    if (!result || typeof result[Symbol.asyncIterator] !== 'function') {
      res.writeHead(200, SSE_HEADERS);
      writeEvent(res, 'next', result);
      writeEvent(res, 'complete');
      res.end();
      return;
    }

    metrics?.increment?.('graphql_stream_subscriptions_total', { transport: 'sse' });
    res.writeHead(200, SSE_HEADERS);
    // Comment frame flushes headers and keeps proxies from idling the socket.
    res.write(': connected\n\n');

    const heartbeat = heartbeatMs > 0 ? setInterval(() => res.write(': ping\n\n'), heartbeatMs) : null;
    heartbeat?.unref?.();

    try {
      for await (const payload of result) {
        if (controller.signal.aborted) break;
        // Stop pulling from the iterator until the socket drains so a slow
        // client cannot grow the response buffer at the publisher's rate.
        if (writeEvent(res, 'next', payload) === false) {
          await waitForDrain(res, controller.signal);
        }
      }
      if (!controller.signal.aborted) writeEvent(res, 'complete');
    } catch (error) {
      logger?.error?.('graphql stream failed', { requestId: req.requestId, error: error?.message ?? String(error) });
      if (!controller.signal.aborted) {
        writeEvent(res, 'next', { errors: [{ message: 'Subscription failed.' }] });
        writeEvent(res, 'complete');
      }
    } finally {
      if (heartbeat) clearInterval(heartbeat);
      await result.return?.();
      res.end();
    }
  }

  router.get('/', handle);
  router.post('/', handle);

  return router;
}
