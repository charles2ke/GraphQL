import { useEffect, useRef, useState } from 'react'
import { backendSamples } from './backendSamples'
import { exampleGroups, explorerExamples, schemaFields } from './explorerExamples'
import { detectOperationType, executeOperation, parseVariables, resolveEndpoints, streamOperation } from './graphqlClient'
import './App.css'

/** Sends operations to the API server configured with VITE_GRAPHQL_URL. */
function createServerApi(endpoints) {
  return {
    executeOperation: (options) => executeOperation({ ...options, url: endpoints.http }),
    streamOperation: (options) => streamOperation({ ...options, url: endpoints.stream }),
    failures: { http: 'Unable to reach the GraphQL server.', stream: 'Unable to reach the GraphQL stream endpoint.' },
  }
}

/** Runs the API in the page (see browserApi.js), loading it on first use. */
function createInBrowserApi() {
  let engine
  function load() {
    engine ??= import('./browserApi')
      .then(({ createBrowserApi }) => createBrowserApi())
      .catch((error) => {
        engine = undefined
        throw error
      })
    return engine
  }

  const failure = 'Unable to load the in-browser GraphQL API.'
  return {
    preload: () => load().catch(() => {}),
    executeOperation: async (options) => (await load()).executeOperation(options),
    streamOperation: async (options) => (await load()).streamOperation(options),
    failures: { http: failure, stream: failure },
  }
}

// Without a configured server (e.g. on GitHub Pages) the playground runs the API in the browser.
const serverUrl = import.meta.env.VITE_GRAPHQL_URL
const api = serverUrl ? createServerApi(resolveEndpoints(serverUrl)) : createInBrowserApi()
const MODE_NOTE = serverUrl
  ? `Sending operations to ${serverUrl}.`
  : 'Runs in your browser with the sample API’s real schema and resolvers. Data lives in memory and resets when you reload.'

const PLAYGROUND_HASHES = ['#playground', '#explorer']
const pageFromHash = () => (PLAYGROUND_HASHES.includes(window.location.hash) ? 'playground' : 'learn')

const firstQuery = explorerExamples.find((example) => example.id === 'users').query
const KIND_LABELS = { query: 'Query', mutation: 'Mutation', subscription: 'Subscription' }
const RUN_LABELS = { query: 'Run query', mutation: 'Run mutation', subscription: 'Subscribe' }

const formatVariables = (variables) => (variables ? JSON.stringify(variables, null, 2) : '')
const formatBody = (body) => (typeof body === 'string' ? body : JSON.stringify(body, null, 2))
const countEvents = (count) => `${count} event${count === 1 ? '' : 's'}`
const IDLE_OUTPUT = 'Run an operation to see the response here.'
const IDLE_STATUS = { tone: 'idle', label: 'Ready' }
const LISTENING_OUTPUT = 'Listening for events. Run a matching mutation (for example Create user) to see it arrive here.'
// Keeps a long-running subscription from growing the live events panel without bound.
const MAX_VISIBLE_EVENTS = 50

const lessons = [
  ['01', 'The graph', 'A schema describes the data your API can return. Types define fields and relationships.'],
  ['02', 'Queries', 'Ask for exactly the fields your screen needs—nothing more and nothing less.'],
  ['03', 'Mutations', 'Use mutations to create or change data. Their selection set returns the updated object.'],
  ['04', 'Variables', 'Keep dynamic values separate from operation text for reusable, safer requests.'],
  ['05', 'Subscriptions', 'Subscribe to events and receive each result the moment it happens—the sample API streams them over Server-Sent Events.'],
]

function CodeBlock({ children }) {
  return <pre tabIndex={0}><code>{children}</code></pre>
}

function BackendSamples() {
  return (
    <section className="samples" aria-labelledby="samples-title">
      <div className="section-intro">
        <p className="eyebrow">Backend samples</p>
        <h2 id="samples-title">GraphQL in 10 common backend languages.</h2>
        <p>Each sample is an illustrative snippet showing the smallest useful shape—defining schema or resolver code before wiring it to a GraphQL endpoint. Snippets may omit boilerplate and setup for brevity and are not meant to run as-is.</p>
      </div>
      <div className="sample-grid">
        {backendSamples.map(({ language, framework, code }) => (
          <article className="sample-card" key={language}>
            <div className="sample-meta">
              <h3>{language}</h3>
              <span>{framework}</span>
            </div>
            <CodeBlock>{code}</CodeBlock>
          </article>
        ))}
      </div>
    </section>
  )
}

function LearnPage({ openPlayground }) {
  return (
    <main className="page learn-page">
      <section className="hero">
        <p className="eyebrow">A practical guide to GraphQL</p>
        <h1>Build APIs people<br />love to use.</h1>
        <p className="hero-copy">Learn the mental model, write your first operation, and put each concept to work against the sample API.</p>
        <button className="primary-button" onClick={openPlayground}>Open the playground <span>→</span></button>
      </section>

      <section className="principles" aria-labelledby="principles-title">
        <div>
          <p className="eyebrow">The essentials</p>
          <h2 id="principles-title">One endpoint.<br />Infinite possibilities.</h2>
        </div>
        <div className="principle-list">
          {lessons.map(([number, title, description]) => (
            <article className="principle" key={number}>
              <span>{number}</span>
              <div><h3>{title}</h3><p>{description}</p></div>
            </article>
          ))}
        </div>
      </section>

      <section className="query-section">
        <div className="section-intro">
          <p className="eyebrow">Your first query</p>
          <h2>Ask for what you need.</h2>
          <p>GraphQL lets clients choose the response shape. This query retrieves users and only the fields requested.</p>
        </div>
        <CodeBlock>{firstQuery}</CodeBlock>
      </section>

      <BackendSamples />

      <section className="tips" aria-labelledby="tips-title">
        <p className="eyebrow">Tips &amp; tricks</p>
        <h2 id="tips-title">Write better operations.</h2>
        <div className="tip-grid">
          <article><b>Use named operations</b><p>They make debugging, analytics, and error messages much clearer.</p></article>
          <article><b>Prefer variables</b><p>Pass changing IDs and form values as variables rather than interpolating strings.</p></article>
          <article><b>Follow the schema</b><p>Use descriptions and types as your API contract—your tooling can validate before requests run.</p></article>
        </div>
      </section>
    </main>
  )
}

function ExplorerSidebar({ selectedId, onSelect }) {
  return (
    <aside className="sidebar">
      {exampleGroups.map((group) => (
        <div className="example-group" key={group}>
          <p className="sidebar-label">{group}</p>
          {explorerExamples.filter((example) => example.group === group).map((example) => (
            <button
              key={example.id}
              className={example.id === selectedId ? 'active' : ''}
              aria-pressed={example.id === selectedId}
              onClick={() => onSelect(example)}
            >
              {example.label} <span>{KIND_LABELS[detectOperationType(example.query)]}</span>
            </button>
          ))}
        </div>
      ))}
      <div className="schema-note">
        <p className="sidebar-label">Schema fields</p>
        {Object.entries(schemaFields).map(([type, fields]) => (
          <details key={type} open>
            <summary>{type}</summary>
            {Object.entries(fields).map(([name, args]) => (
              <code key={name}>{name}{args.length > 0 && <small>({args.join(', ')})</small>}</code>
            ))}
          </details>
        ))}
      </div>
    </aside>
  )
}

function ExplorerPage() {
  const [selectedId, setSelectedId] = useState(explorerExamples[0].id)
  const [query, setQuery] = useState(explorerExamples[0].query)
  const [variablesText, setVariablesText] = useState(formatVariables(explorerExamples[0].variables))
  const [output, setOutput] = useState(IDLE_OUTPUT)
  const [status, setStatus] = useState(IDLE_STATUS)
  const [requestId, setRequestId] = useState(null)
  // Sent to a configured server only; kept in memory, never stored.
  const [authorization, setAuthorization] = useState('')
  // Live events panel of the latest subscription: { tone, label, output, requestId }, or null when closed.
  const [live, setLive] = useState(null)
  // Abort controllers of the in-flight query/mutation and of the open subscription.
  // Only the current one may update its panel; subscriptions keep listening while other operations run.
  const activeRun = useRef(null)
  const activeSubscription = useRef(null)

  const operationType = detectOperationType(query)
  const running = status.tone === 'running'

  useEffect(() => {
    api.preload?.()
    return () => {
      activeRun.current?.abort()
      activeSubscription.current?.abort()
    }
  }, [])

  function selectExample(example) {
    activeRun.current?.abort()
    activeRun.current = null
    setSelectedId(example.id)
    setQuery(example.query)
    setVariablesText(formatVariables(example.variables))
    setOutput(IDLE_OUTPUT)
    setStatus(IDLE_STATUS)
    setRequestId(null)
  }

  function finish(tone, label, body) {
    setStatus({ tone, label })
    if (body !== undefined) setOutput(formatBody(body))
  }

  async function runOnce(variables) {
    const controller = new AbortController()
    activeRun.current = controller
    const isCurrent = () => activeRun.current === controller
    setStatus({ tone: 'running', label: 'Running…' })
    setOutput('Sending request…')
    try {
      const result = await api.executeOperation({ query, variables, authorization, signal: controller.signal })
      if (!isCurrent()) return
      const failed = !result.ok || Boolean(result.body?.errors?.length)
      setRequestId(result.requestId)
      finish(failed ? 'error' : 'success', `${result.status} · ${result.durationMs} ms`, result.body)
    } catch (error) {
      if (isCurrent()) finish('error', 'Network error', { error: api.failures.http, detail: error.message })
    } finally {
      if (isCurrent()) activeRun.current = null
    }
  }

  async function runSubscription(variables) {
    // A new subscription replaces the open one.
    activeSubscription.current?.abort()
    const controller = new AbortController()
    activeSubscription.current = controller
    const isCurrent = () => activeSubscription.current === controller
    const update = (changes) => {
      if (isCurrent()) setLive((current) => ({ ...current, ...changes }))
    }
    const recent = []
    let count = 0
    // A failed setup or source stream sends an error payload right before `complete`.
    let lastHadErrors = false
    // The streaming tone shows the Stop button, so a hanging connect can be cancelled.
    setLive({ tone: 'streaming', label: 'Connecting…', output: 'Connecting…', requestId: null })

    try {
      const result = await api.streamOperation({
        query,
        variables,
        authorization,
        signal: controller.signal,
        onOpen(meta) {
          update({ label: 'Listening', output: LISTENING_OUTPUT, requestId: meta.requestId })
        },
        onNext(payload) {
          if (!isCurrent()) return
          count += 1
          lastHadErrors = Boolean(payload?.errors?.length)
          recent.unshift(`# event ${count}\n${formatBody(payload)}`)
          if (recent.length > MAX_VISIBLE_EVENTS) recent.pop()
          update({ label: `Streaming · ${countEvents(count)}`, output: recent.join('\n\n') })
        },
      })

      if (result.ended === 'rejected') {
        update({ tone: 'error', label: `${result.status}`, output: formatBody(result.body), requestId: result.requestId })
      } else if (result.ended === 'complete') {
        update({ tone: lastHadErrors ? 'error' : 'success', label: `${lastHadErrors ? 'Failed' : 'Completed'} · ${countEvents(count)}` })
      } else if (result.ended === 'aborted') {
        update({ tone: 'idle', label: `Stopped · ${countEvents(count)}` })
      } else {
        update({ tone: 'error', label: 'Disconnected by server' })
      }
    } catch (error) {
      update({ tone: 'error', label: 'Network error', output: formatBody({ error: api.failures.stream, detail: error.message }) })
    } finally {
      if (isCurrent()) activeSubscription.current = null
    }
  }

  function run() {
    if (running) return

    const { variables, error } = parseVariables(variablesText)
    if (error) {
      setRequestId(null)
      finish('error', 'Invalid variables', error)
      return
    }
    if (!operationType) {
      setRequestId(null)
      finish('error', 'No operation', 'Write a query, mutation or subscription to run.')
      return
    }

    if (operationType === 'subscription') {
      runSubscription(variables)
    } else {
      setRequestId(null)
      runOnce(variables)
    }
  }

  function runOnShortcut(event) {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      run()
    }
  }

  return (
    <main className="page explorer-page">
      <section className="explorer-heading">
        <div><p className="eyebrow">Interactive playground</p><h1>GraphQL Playground</h1></div>
        <p>
          Run queries, mutations and live subscriptions against the sample users, posts and finance API.
          <span className="mode-note">{MODE_NOTE}</span>
        </p>
      </section>

      <section className="explorer" aria-label="GraphQL playground">
        <ExplorerSidebar selectedId={selectedId} onSelect={selectExample} />
        <div className="workspace">
          <div className="panel editor-panel">
            <div className="panel-header">
              <span>Operation{operationType && <em className="kind-tag">{KIND_LABELS[operationType]}</em>}</span>
              <div className="run-controls">
                <kbd className="shortcut">Ctrl/⌘ + Enter</kbd>
                <button className="run-button" onClick={run} disabled={running}>{running ? 'Running…' : RUN_LABELS[operationType] ?? 'Run'} <span>▶</span></button>
              </div>
            </div>
            <textarea
              value={query}
              onChange={(event) => {
                setQuery(event.target.value)
                setSelectedId(null)
              }}
              onKeyDown={runOnShortcut}
              aria-label="GraphQL operation"
              spellCheck="false"
            />
            <div className="panel-header variables-header"><label htmlFor="explorer-variables">Variables (JSON)</label></div>
            <textarea
              id="explorer-variables"
              className="variables-input"
              value={variablesText}
              onChange={(event) => setVariablesText(event.target.value)}
              onKeyDown={runOnShortcut}
              placeholder='{ "id": "1" }'
              spellCheck="false"
            />
            {serverUrl && (
              <>
                <div className="panel-header variables-header"><label htmlFor="explorer-authorization">Authorization header</label></div>
                <input
                  id="explorer-authorization"
                  className="authorization-input"
                  type="password"
                  value={authorization}
                  onChange={(event) => setAuthorization(event.target.value)}
                  onKeyDown={runOnShortcut}
                  placeholder="Bearer &lt;API key&gt;"
                  autoComplete="off"
                  spellCheck="false"
                />
              </>
            )}
          </div>
          <div className="panel result-panel">
            <div className="panel-header">
              <span>Response</span>
              <span className="response-meta">
                {requestId && <span className="request-id" title={`X-Request-Id: ${requestId}`}>id {requestId.slice(0, 8)}</span>}
                <span className={`status-dot is-${status.tone}`} role="status">{status.label}</span>
              </span>
            </div>
            <pre aria-live="polite">{output}</pre>
          </div>
          {live && (
            <div className="panel result-panel live-panel">
              <div className="panel-header">
                <span>Live events</span>
                <span className="response-meta">
                  {live.requestId && <span className="request-id" title={`X-Request-Id: ${live.requestId}`}>id {live.requestId.slice(0, 8)}</span>}
                  <span className={`status-dot is-${live.tone}`} role="status">{live.label}</span>
                  {live.tone === 'streaming'
                    ? <button className="run-button stop-button" onClick={() => activeSubscription.current?.abort()}>Stop <span>■</span></button>
                    : <button className="run-button close-button" onClick={() => setLive(null)}>Close</button>}
                </span>
              </div>
              <pre aria-live="polite">{live.output}</pre>
            </div>
          )}
        </div>
      </section>
    </main>
  )
}

function App() {
  const [page, setPage] = useState(pageFromHash)

  useEffect(() => {
    const syncPage = () => setPage(pageFromHash())
    window.addEventListener('hashchange', syncPage)
    return () => window.removeEventListener('hashchange', syncPage)
  }, [])

  function navigate(nextPage) {
    window.location.hash = nextPage === 'playground' ? 'playground' : ''
    setPage(nextPage)
  }

  return (
    <>
      <header className="site-header">
        <a className="brand" href="#/" onClick={() => navigate('learn')}><span>◈</span> GraphQL <em>field guide</em></a>
        <nav aria-label="Main navigation">
          <button className={page === 'learn' ? 'active' : ''} onClick={() => navigate('learn')}>Learn</button>
          <button className={page === 'playground' ? 'active' : ''} onClick={() => navigate('playground')}>Playground</button>
        </nav>
      </header>
      {page === 'learn' ? <LearnPage openPlayground={() => navigate('playground')} /> : <ExplorerPage />}
      <footer>Built for curious API developers · Sample GraphQL service</footer>
    </>
  )
}

export default App
