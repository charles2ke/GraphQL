// In-browser GraphQL API used by the playground when no API server is
// configured (e.g. on GitHub Pages). It runs the service's real schema and
// resolvers from ../../src with graphql-js against an in-memory store, pub/sub
// and the mock finance connectors, so every operation works on a static site.
// Data lives in memory and resets when the page reloads.
//
// Results follow the graphqlClient.js contract and mirror the server's
// responses: executeOperation answers like Apollo on /graphql and
// streamOperation like the SSE router on /graphql/stream (src/streaming/
// sseRouter.js), minus request ids and stack traces.

import { GraphQLError, execute, getOperationAST, parse, specifiedRules, subscribe, validate } from 'graphql'

import { loadFinanceConfig } from '../../src/config/finance.js'
import { DEFAULT_MAX_QUERY_DEPTH } from '../../src/config/server.js'
import { createStore } from '../../src/data/store.js'
import { createSchema } from '../../src/schema.js'
import { createFinanceService } from '../../src/services/financeService.js'
import { createPubSub } from '../../src/streaming/pubsub.js'
import { createDepthLimitRule } from '../../src/validation/depthLimit.js'
import { createOperationLimiter } from '../../src/validation/operationLimits.js'

/** Serializes an error like Apollo Server, with a default `extensions.code`. */
function formatError(error, code) {
  const json = error.toJSON()
  return { ...json, extensions: { code, ...json.extensions } }
}

const unexpectedError = (error) => ({ errors: [{ message: error?.message ?? String(error) }] })

// Bodies go through JSON like the server's responses, which also turns the
// null-prototype objects graphql-js creates into plain ones.
const serialize = (body) => JSON.parse(JSON.stringify(body))

export function createBrowserApi({ now = () => performance.now() } = {}) {
  const schema = createSchema()
  const rules = [...specifiedRules, createDepthLimitRule(DEFAULT_MAX_QUERY_DEPTH)]
  const checkLimits = createOperationLimiter({ schema })
  // An empty environment selects the mock connectors and the in-memory cache.
  const context = { store: createStore(), finance: createFinanceService({ config: loadFinanceConfig({}) }), pubsub: createPubSub() }

  /** Parses and validates; `errors` and `code` describe why the server would answer 400. */
  function prepare(query, variables) {
    let document
    try {
      document = parse(query)
    } catch (error) {
      return { errors: [error], code: 'GRAPHQL_PARSE_FAILED' }
    }
    const errors = validate(schema, document, rules)
    if (errors.length > 0) return { errors, code: 'GRAPHQL_VALIDATION_FAILED' }
    const limitError = checkLimits({ document, variables })
    return limitError ? { errors: [limitError], code: limitError.extensions.code } : { document }
  }

  const argsFor = (document, variables, signal) => ({ schema, document, variableValues: variables, contextValue: { ...context, signal } })

  async function respond(query, variables, signal) {
    const { document, errors, code } = prepare(query, variables)
    if (errors) return { status: 400, body: { errors: errors.map((error) => formatError(error, code)) } }

    // Operations are sent without an operation name, as the HTTP client does.
    if (!getOperationAST(document)) {
      const error = new GraphQLError('Must provide operation name if query contains multiple operations.')
      return { status: 400, body: { errors: [formatError(error, 'OPERATION_RESOLUTION_FAILURE')] } }
    }

    try {
      const result = await execute(argsFor(document, variables, signal))
      // Without `data` the variables could not be coerced, which Apollo rejects with a 400.
      if (!('data' in result)) {
        return { status: 400, body: { errors: result.errors.map((error) => formatError(error, 'BAD_USER_INPUT')) } }
      }
      const formattedErrors = result.errors?.map((error) => formatError(error, 'INTERNAL_SERVER_ERROR'))
      return { status: 200, body: { ...(formattedErrors && { errors: formattedErrors }), data: result.data } }
    } catch (error) {
      return { status: 500, body: unexpectedError(error) }
    }
  }

  /** Same contract as graphqlClient's executeOperation, without the network. */
  async function executeOperation({ query, variables, signal }) {
    signal?.throwIfAborted()
    const startedAt = now()
    const { status, body } = await respond(query, variables, signal)
    return { status, ok: status < 300, requestId: null, durationMs: Math.round(now() - startedAt), body: serialize(body) }
  }

  /**
   * Same contract as graphqlClient's streamOperation. Subscriptions emit one
   * `onNext` per event until `signal` aborts; queries, mutations and failed
   * subscription setups emit a single result and complete.
   */
  async function streamOperation({ query, variables, signal, onOpen, onNext }) {
    if (signal?.aborted) return { ended: 'aborted', status: null, requestId: null }

    const { document, errors } = prepare(query, variables)
    if (errors) {
      return { ended: 'rejected', status: 400, requestId: null, body: { errors: errors.map(({ message, extensions }) => ({ message, ...(extensions.code && { extensions }) })) } }
    }

    const args = argsFor(document, variables, signal)
    let result
    try {
      result = await (getOperationAST(document)?.operation === 'subscription' ? subscribe(args) : execute(args))
    } catch (error) {
      return { ended: 'rejected', status: 500, requestId: null, body: unexpectedError(error) }
    }

    const meta = { status: 200, requestId: null }
    onOpen?.(meta)

    if (typeof result[Symbol.asyncIterator] !== 'function') {
      onNext(serialize(result))
      return { ...meta, ended: 'complete' }
    }

    // The resolvers end their event source when `signal` aborts.
    try {
      for await (const payload of result) {
        if (signal?.aborted) break
        onNext(serialize(payload))
      }
    } catch {
      if (!signal?.aborted) onNext({ errors: [{ message: 'Subscription failed.' }] })
    } finally {
      await result.return?.()
    }
    return { ...meta, ended: signal?.aborted ? 'aborted' : 'complete' }
  }

  return { executeOperation, streamOperation }
}
