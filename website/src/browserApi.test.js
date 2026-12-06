import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { createBrowserApi } from './browserApi.js'

const errorCodes = (body) => body.errors.map((error) => error.extensions?.code)

describe('createBrowserApi executeOperation', () => {
  it('runs queries against the seed data with the HTTP client result shape', async () => {
    const times = [100, 142]
    const api = createBrowserApi({ now: () => times.shift() })
    const result = await api.executeOperation({ query: '{ users { id name } }' })

    assert.deepEqual(result, {
      status: 200,
      ok: true,
      requestId: null,
      durationMs: 42,
      body: { data: { users: [{ id: '1', name: 'Ada Lovelace' }, { id: '2', name: 'Alan Turing' }] } },
    })
  })

  it('keeps mutations in memory per instance', async () => {
    const api = createBrowserApi()
    const created = await api.executeOperation({
      query: 'mutation ($name: String!, $email: String!) { createUser(name: $name, email: $email) { id name } }',
      variables: { name: 'Grace Hopper', email: 'grace@example.com' },
    })
    assert.deepEqual(created.body, { data: { createUser: { id: '3', name: 'Grace Hopper' } } })

    const users = async (instance) => (await instance.executeOperation({ query: '{ users { name } }' })).body.data.users.length
    assert.equal(await users(api), 3)
    assert.equal(await users(createBrowserApi()), 2)
  })

  it('answers with the status and error codes of the server', async () => {
    const api = createBrowserApi()
    const run = (query, variables) => api.executeOperation({ query, variables })

    const syntax = await run('{ users { id ')
    assert.equal(syntax.status, 400)
    assert.deepEqual(errorCodes(syntax.body), ['GRAPHQL_PARSE_FAILED'])

    const unknownField = await run('{ nope }')
    assert.equal(unknownField.status, 400)
    assert.deepEqual(errorCodes(unknownField.body), ['GRAPHQL_VALIDATION_FAILED'])

    const tooDeep = await run('{ users { posts { author { posts { author { posts { author { posts { author { posts { id } } } } } } } } } } }')
    assert.equal(tooDeep.status, 400)
    assert.match(tooDeep.body.errors[0].message, /exceeds the maximum query depth of 10/)

    const ambiguous = await run('query A { users { id } } query B { posts { id } }')
    assert.equal(ambiguous.status, 400)
    assert.deepEqual(errorCodes(ambiguous.body), ['OPERATION_RESOLUTION_FAILURE'])

    const missingVariable = await run('query ($id: ID!) { user(id: $id) { id } }')
    assert.equal(missingVariable.status, 400)
    assert.deepEqual(errorCodes(missingVariable.body), ['BAD_USER_INPUT'])

    const invalidInput = await run('mutation { createUser(name: "", email: "x") { id } }')
    assert.equal(invalidInput.status, 200)
    assert.equal(invalidInput.ok, true)
    assert.equal(invalidInput.body.data, null)
    assert.deepEqual(errorCodes(invalidInput.body), ['BAD_USER_INPUT'])
    assert.deepEqual(invalidInput.body.errors[0].path, ['createUser'])
  })

  it('serves the finance queries from the mock connectors', async () => {
    const result = await createBrowserApi().executeOperation({ query: '{ portfolioOverview { positions { symbol } errors { source } } }' })

    assert.equal(result.status, 200)
    assert.ok(result.body.data.portfolioOverview.positions.length > 0)
    assert.deepEqual(result.body.data.portfolioOverview.errors, [])
  })

  it('rejects like fetch when the signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    await assert.rejects(createBrowserApi().executeOperation({ query: '{ users { id } }', signal: controller.signal }), { name: 'AbortError' })
  })
})

describe('createBrowserApi streamOperation', () => {
  it('streams subscription events published by mutations until aborted', async () => {
    const api = createBrowserApi()
    const controller = new AbortController()
    const events = []
    let opened

    const stream = api.streamOperation({
      query: 'subscription { userCreated { name } }',
      signal: controller.signal,
      onOpen: (meta) => {
        opened = meta
      },
      onNext: (payload) => {
        events.push(payload)
        controller.abort()
      },
    })
    // Let the subscription start before publishing.
    await new Promise((resolve) => setTimeout(resolve, 0))
    await api.executeOperation({ query: 'mutation { createUser(name: "Grace Hopper", email: "grace@example.com") { id } }' })

    assert.deepEqual(await stream, { status: 200, requestId: null, ended: 'aborted' })
    assert.deepEqual(opened, { status: 200, requestId: null })
    assert.deepEqual(events, [{ data: { userCreated: { name: 'Grace Hopper' } } }])
  })

  it('completes queries after a single result and rejects invalid operations', async () => {
    const api = createBrowserApi()
    const payloads = []
    const completed = await api.streamOperation({ query: '{ post(id: "1") { title } }', onNext: (payload) => payloads.push(payload) })
    assert.equal(completed.ended, 'complete')
    assert.deepEqual(payloads, [{ data: { post: { title: 'Hello GraphQL' } } }])

    const rejected = await api.streamOperation({ query: 'subscription { nope }', onNext: () => assert.fail('no events expected') })
    assert.deepEqual(rejected, {
      ended: 'rejected',
      status: 400,
      requestId: null,
      body: { errors: [{ message: 'Cannot query field "nope" on type "Subscription".' }] },
    })
  })
})
