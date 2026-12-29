# GraphQL

Make any microservice have a GraphQL implementation.

[![CI](https://github.com/charles2ke/GraphQL/actions/workflows/ci.yml/badge.svg)](https://github.com/charles2ke/GraphQL/actions/workflows/ci.yml)
[![Deploy website to GitHub Pages](https://github.com/charles2ke/GraphQL/actions/workflows/deploy-pages.yml/badge.svg)](https://github.com/charles2ke/GraphQL/actions/workflows/deploy-pages.yml)
[![Node.js 20+](https://img.shields.io/badge/node-%3E%3D20-brightgreen)](https://nodejs.org/)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

**Live website: <https://charles2ke.github.io/GraphQL/>**

This repository contains a minimal, working backend service that exposes a GraphQL
API for a small `User` / `Post` domain, plus an optional finance surface that
aggregates three upstream domains. By default it uses in-memory storage and mock
connectors, so it runs from a clean checkout without any database or other external
dependency.

## Quick start

```bash
git clone https://github.com/charles2ke/GraphQL.git
cd GraphQL
npm install
npm start          # http://localhost:4000/graphql
npm test           # node:test suite
```

Open <http://localhost:4000/graphql> in a browser to explore the schema in the
Apollo Sandbox, or jump to [Example queries](#example-queries).

## Contents

- [Stack](#stack)
- [Project structure](#project-structure)
- [Installation and running locally](#installation-and-running-locally)
- [Learning website](#learning-website)
- [Tests](#tests)
- [Continuous integration](#continuous-integration)
- [API](#api)
- [Streaming](#streaming)
- [Authentication and authorization](#authentication-and-authorization)
- [CORS](#cors)
- [Hardening](#hardening)
- [Excel export](#excel-export)
- [Finance cluster integration](#finance-cluster-integration)
- [Persistence](#persistence)
- [Federation](#federation)
- [Schema checks](#schema-checks)
- [Notes](#notes)
- [Security and license](#security-and-license)

## Stack

- [Node.js](https://nodejs.org/) 20+ (ES modules)
- [Apollo Server 5](https://www.apollographql.com/docs/apollo-server/) on [Express 5](https://expressjs.com/) via `@as-integrations/express5`
- [graphql-js](https://github.com/graphql/graphql-js)
- Tests with the built-in `node:test` runner

## Project structure

```
src/
  index.js         # Process entry point: listens and shuts down gracefully on SIGTERM/SIGINT
  app.js           # Express wiring (probes, /metrics, /export, /graphql/stream, /graphql) and signal handling
  server.js        # Apollo Server factory (reused by the tests)
  schema.js        # GraphQL type definitions and executable schema factory
  resolvers.js     # Query / Mutation / Subscription / field resolvers
  federation.js    # Optional Apollo Federation 2 subgraph variant of the schema
  auth/            # API keys, @auth policy enforcement, and request guards (401, rate limit)
  cache/index.js   # Pluggable TTL cache (memory, file, shared provider)
  config/          # Environment-driven server, security, store, finance, and CORS configuration
  connectors/      # OpenTrading, Portfolio-Watcher, tax-break adapters + HTTP client
  data/            # In-memory store (default), SQLite store with migrations, DataLoader batching
  domain/finance.js # Canonical finance models and normalization helpers
  export/          # Excel (.xlsx) writer, dataset registry, and /export routes
  observability/   # Structured logging, metrics, request IDs, error classification, Apollo plugin
  pagination/cursor.js # Opaque pagination cursors
  services/financeService.js # Finance aggregation, caching, and error handling
  streaming/       # In-process pub/sub and the SSE streaming endpoint
  validation/      # User/post and finance argument validation; depth, complexity, alias, and persisted-operation checks
scripts/schema-check.js # Schema snapshot and breaking-change check
schema.graphql     # Committed schema snapshot (npm run schema:update)
test/
  graphql.test.js      # API tests executed against the schema
  finance.test.js      # Finance service, filtering, and pagination tests
  connectors.test.js   # Connector selection and HTTP client tests
  cors.test.js         # CORS allow-list tests
  export.test.js       # Excel export writer, dataset, and route tests
  observability.test.js # Logging, metrics, and error classification tests
  resilience.test.js   # Timeout, retry, and partial-failure tests
  data-access.test.js  # DataLoader, cursor pagination, SQLite store, and federation tests
  schema-check.test.js # Snapshot and breaking-change detection
  security.test.js     # Auth, operation limits, rate limiting, and persisted operations
  server.test.js       # Depth limit, introspection, request IDs, and graceful shutdown
  streaming.test.js    # Pub/sub and Server-Sent Events streaming tests
  website-examples.test.js # Runs every playground example against the real schema
website/
  src/App.jsx      # Learning site: primer, tips, GraphQL Playground
  src/explorerExamples.js # Playground example operations and schema field list
  src/browserApi.js       # Runs the API's schema and resolvers in the browser (default playground mode)
  src/graphqlClient.js    # Dependency-free HTTP and SSE client used with VITE_GRAPHQL_URL
  src/backendSamples.js  # GraphQL server samples in 10 backend languages
  vite.config.js   # Vite config (GitHub Pages base path, /graphql dev proxy, browser build of src/)
.github/workflows/
  ci.yml           # Backend tests plus website lint/test/build on push and PRs
  schema-check.yml # Schema snapshot and breaking changes on PRs
  deploy-pages.yml # Builds website/ and publishes it to GitHub Pages
```

## Installation and running locally

```bash
git clone https://github.com/charles2ke/GraphQL.git
cd GraphQL
npm install
npm start          # or: npm run dev  (restarts on file changes)
```

The server listens on port `4000` by default (override with the `PORT`
environment variable):

- GraphQL endpoint: <http://localhost:4000/graphql>
- Liveness check: <http://localhost:4000/health>
- Readiness check (per-upstream): <http://localhost:4000/ready>
- Metrics (Prometheus text): <http://localhost:4000/metrics>
- Excel exports: <http://localhost:4000/export>
- Streaming (SSE) endpoint: <http://localhost:4000/graphql/stream>

Opening the GraphQL endpoint in a browser loads the Apollo Sandbox, where you can
explore the schema and run the operations below. Stop the server with Ctrl+C or
`SIGTERM`; it finishes in-flight requests before exiting (see
[Hardening](#hardening)).

## Learning website

The React learning website includes a GraphQL primer, side-by-side server samples
for ten backend languages, practical tips, and an interactive **GraphQL
Playground** that runs this service's schema and resolvers.

The site is published with GitHub Pages at
<https://charles2ke.github.io/GraphQL/> (the playground is at
<https://charles2ke.github.io/GraphQL/#playground>). Every push to `main` is
deployed by the
[`Deploy website to GitHub Pages`](.github/workflows/deploy-pages.yml) workflow;
the workflow can also be run manually from the Actions tab.

Pages should use **Settings → Pages → Source → GitHub Actions**, so that only
the built website is published. This is a one-time change that only a repository
admin can make; the workflow's token cannot change it. While the source is still
**Deploy from a branch**, GitHub also runs its own `pages-build-deployment`
workflow on every push, which publishes this README rendered with Jekyll. The
deploy workflow then deploys the website again once that run completes, so the
website is the last deployment, and it logs a warning that names the setting.

```bash
npm ci             # at the repository root: the playground bundles src/
cd website
npm install
npm run dev
```

Open the URL printed by Vite (normally <http://localhost:5173>). The playground
is at `/#playground` (`/#explorer` still works). By default it runs entirely in
the browser: it bundles the schema, resolvers, validation rules, query depth
limit and pub/sub from `src/`, so no server is needed. Data lives in memory and
resets when the page reloads.

To send operations to a running API instead, start Vite with `VITE_GRAPHQL_URL`
set to its GraphQL endpoint; subscriptions then use `$VITE_GRAPHQL_URL/stream`.
For the local API on port `4000`, use the path, which Vite proxies (including
`/graphql/stream`):

```bash
npm start                               # at the repository root
cd website && VITE_GRAPHQL_URL=/graphql npm run dev
```

The playground offers:

- Ready-made examples for users and posts (search, pagination, create, update,
  delete), the finance queries, and subscriptions, plus the full list of root
  fields and their arguments.
- A **Variables (JSON)** editor; invalid JSON is reported before anything is sent.
- **Subscriptions** in a **Live events** panel with an event counter and a
  **Stop** button. Queries and mutations keep working while it listens, so run a
  matching mutation (for example **Create user**) to see events arrive. With
  `VITE_GRAPHQL_URL`, subscriptions stream over `/graphql/stream` (Server-Sent
  Events).
- With `VITE_GRAPHQL_URL`, an **Authorization header** field (the `Bearer`
  scheme followed by an API key) for servers that require authentication. It is
  sent with queries, mutations and subscriptions and is not stored.
- <kbd>Ctrl</kbd>/<kbd>⌘</kbd> + <kbd>Enter</kbd> to run, plus the status and
  duration of every response, and the `X-Request-Id` for correlating with server
  logs when a server is used.

To build the same static site that GitHub Pages deploys:

```bash
cd website
GITHUB_PAGES=true npm run build   # output in website/dist
GITHUB_PAGES=true npm run preview # serve it at http://localhost:4173/GraphQL/
npm run lint                      # Oxlint
npm test                          # node:test unit tests (GraphQL client, in-browser API)
```

## Tests

```bash
npm test                  # backend suite (node:test), incl. the playground examples contract
cd website && npm test    # website unit tests (GraphQL HTTP/SSE client, in-browser API)
```

The root suite also runs every playground example against the real schema
and checks the playground's field list against it, so the website cannot drift
from the API.

## Continuous integration

The [`CI`](.github/workflows/ci.yml) workflow runs on every push to `main`, on
every pull request, and on demand from the Actions tab. It has two jobs:

- **Backend tests** — `npm ci` then `npm test` (node:test) at the repository root.
- **Website lint and build** — `npm ci` at the repository root (the playground
  bundles `src/`), then `npm ci`, `npm run lint` (Oxlint), `npm test`
  and `GITHUB_PAGES=true npm run build` inside `website/`, matching what the
  Pages deployment builds.

The [`Schema check`](.github/workflows/schema-check.yml) workflow also runs on
pull requests; see [Schema checks](#schema-checks).

Runs are grouped per branch and superseded runs are cancelled automatically.

## API

| Type | Operation | Description |
| --- | --- | --- |
| Query | `users(search, limit, offset)` | List users, optionally searched by name/email (case-insensitive) and paged |
| Query | `user(id: ID!)` | Fetch a single user, `null` when unknown |
| Query | `posts(search, authorId, limit, offset)` | List posts, optionally by author and searched by title/content, paged |
| Query | `post(id: ID!)` | Fetch a single post, `null` when unknown |
| Query | `usersConnection(search, first, after)` | Users with cursor pagination |
| Query | `postsConnection(search, authorId, first, after)` | Posts with cursor pagination |
| Query | `portfolioOverview(accountId, from, to, limit, offset, after)` | Fetch finance accounts, positions, snapshots, and P/L |
| Query | `tradeHistory(accountId, symbol, side, status, from, to, limit, offset, after)` | Fetch trades/orders enriched with tax events |
| Query | `taxEstimate(taxYear, accountId, symbol, from, to, limit, offset, after)` | Estimate tax from tax-relevant trading activity |
| Mutation | `createUser(name, email)` | Create a user |
| Mutation | `updateUser(id, name, email)` | Change a user's name and/or email |
| Mutation | `deleteUser(id)` | Delete a user who has no posts; returns the deleted user |
| Mutation | `createPost(title, content, authorId)` | Create a post for an existing user |
| Mutation | `updatePost(id, title, content)` | Change a post's title and/or content |
| Mutation | `deletePost(id)` | Delete a post; returns the deleted post |
| Subscription | `userCreated` / `userUpdated` / `userDeleted` | Streams every created, updated, or deleted user |
| Subscription | `postCreated(authorId)` / `postUpdated(authorId)` / `postDeleted(authorId)` | Streams post changes, optionally for one author |

The finance operations are documented in detail under
[Finance cluster integration](#finance-cluster-integration); subscriptions are
delivered over SSE, see [Streaming](#streaming).

`users` and `posts` return every match when `limit` is omitted; `limit` and
`offset` must be non-negative integers. Prefer `usersConnection` and
`postsConnection` for paging: pass `pageInfo.endCursor` as `after` to get the next
page. Unlike offsets, cursors neither skip nor repeat records when others are
created or deleted in between. `first` defaults to `20` and must be 1–100.

```graphql
query { postsConnection(first: 1) { edges { node { id title } } pageInfo { hasNextPage endCursor } } }
```

Mutation input is validated and every
problem is reported at once:

- Names, emails, and titles are trimmed and must not be blank; post content
  must not be blank either but keeps its formatting. Maximum lengths: name 100,
  email 254, title 200, content 10,000 characters.
- Emails must look like `local@domain.tld` and are unique, ignoring case.
- `updateUser` and `updatePost` change only the fields you pass; at least one is
  required.
- IDs are never reused after a delete.

Errors carry a stable `extensions.code`:

| Code | When |
| --- | --- |
| `BAD_USER_INPUT` | Invalid arguments; `extensions.details` lists every issue. Also returned for an unknown `authorId` in `createPost` |
| `NOT_FOUND` | `update*` / `delete*` with an unknown `id` |
| `CONFLICT` | Email already used by another user, or deleting a user who still has posts (delete the posts first) |
| `UNAUTHENTICATED` | Credentials are missing, or invalid (HTTP `401`) |
| `FORBIDDEN` | The caller lacks a scope the field requires |
| `QUERY_TOO_COMPLEX` / `TOO_MANY_ALIASES` | The operation exceeds a limit (HTTP `400`), see [Hardening](#hardening) |
| `OPERATION_NOT_ALLOWED` | The operation is not in the persisted operations allow-list (HTTP `400`) |
| `PERSISTED_QUERY_NOT_FOUND` | Unknown persisted query hash; send the full query |
| `RATE_LIMITED` | Too many requests (HTTP `429` with `Retry-After`) |

### Example queries

List users with their posts:

```graphql
query Users {
  users {
    id
    name
    email
    posts {
      id
      title
    }
  }
}
```

Fetch one user:

```graphql
query User {
  user(id: "1") {
    name
    email
  }
}
```

List posts with their author:

```graphql
query Posts {
  posts {
    id
    title
    content
    author {
      id
      name
    }
  }
}
```

Search and page through users with variables:

```graphql
query SearchUsers($search: String, $limit: Int, $offset: Int) {
  users(search: $search, limit: $limit, offset: $offset) {
    id
    name
    email
  }
}
```

```json
{ "search": "ada", "limit": 5, "offset": 0 }
```

### Example mutations

```graphql
mutation CreateUser {
  createUser(name: "Grace Hopper", email: "grace@example.com") {
    id
    name
  }
}
```

```graphql
mutation CreatePost {
  createPost(title: "Nanoseconds", content: "A talk about wire lengths.", authorId: "1") {
    id
    title
    author {
      name
    }
  }
}
```

Creating a post for an unknown `authorId` returns a `BAD_USER_INPUT` error.

```graphql
mutation UpdateUser {
  updateUser(id: "1", name: "Augusta Ada King") {
    id
    name
    email
  }
}
```

```graphql
mutation DeletePost {
  deletePost(id: "2") {
    id
    title
  }
}
```

### With curl

```bash
curl http://localhost:4000/graphql \
  -H 'Content-Type: application/json' \
  -d '{"query":"{ users { id name posts { title } } }"}'
```

## Streaming

Subscriptions can be streamed over Server-Sent Events at `POST /graphql/stream`
or `GET /graphql/stream`. **`GET` is read-only streaming**: it only accepts `query`
and `subscription` operations, taken from plain `query`/`variables`/
`operationName` query-string parameters, and is therefore safe to treat as a
"simple" cross-origin request. This is *not* the same payload contract as
`/graphql` — **mutations sent with `GET` are rejected with `405 Method Not
Allowed`** so a mutating operation can never be triggered from a plain
cross-site navigation or `<img>`/`<script>` style request.

**Mutations must be sent with `POST`**, using a request shape that a simple
cross-origin form or link cannot forge: a `Content-Type` such as
`application/json` (which is not a CORS "simple" content type) and/or a
custom header (e.g. `X-Requested-With`), matching the CSRF-prevention shape
that Apollo Server enforces by default on `/graphql`. Requests that omit
this shape should be rejected before they reach resolvers.

SSE keeps the transport plain HTTP — no WebSocket upgrade or extra service is
required.

```bash
# Stream new users as they are created (query/subscription only over GET)
curl -N -H 'Accept: text/event-stream' \
  --get http://localhost:4000/graphql/stream \
  --data-urlencode 'query=subscription { userCreated { id name email } }'

# Mutations must go to /graphql over POST with a non-simple Content-Type
curl -X POST http://localhost:4000/graphql \
  -H 'Content-Type: application/json' \
  -d '{"query":"mutation { createUser(name: \"Grace\", email: \"grace@example.com\") { id } }"}'
```

Each emitted result arrives as an `event: next` frame carrying the usual
GraphQL response body, and the stream finishes with `event: complete`.
Queries sent to `/graphql/stream` produce exactly one `next` frame followed
by `complete`. Comment frames (`: ping`) act as heartbeats so idle
connections survive proxies, and a subscription is torn down as soon as the
client disconnects. Operations are validated (including the
[depth limit](#hardening)) before a stream opens, so an invalid operation gets a
regular JSON error response instead. During a graceful shutdown, open streams
end without a `complete` frame and new stream requests receive `503`, so
clients know to reconnect.

Events are dispatched by an in-process pub/sub (`src/streaming/pubsub.js`).
It is intentionally dependency-free, which means subscribers only see events
published by their own instance; swap that module for a Redis/NATS-backed
implementation with the same `publish`/`subscribe` contract to run more than
one replica.

## Authentication and authorization

Authentication is **required when `NODE_ENV=production`** and off otherwise, so a
clean checkout keeps working without credentials. `AUTH_MODE=required` or
`AUTH_MODE=off` overrides the default.

Clients send an API key in the `Authorization` header, using the `Bearer` scheme. The
server is configured with the SHA-256 digests of the keys, never the keys:

```bash
KEY=$(openssl rand -hex 32)      # hand this to the client
DIGEST=$(printf %s "$KEY" | sha256sum | cut -d' ' -f1)
export AUTH_API_KEYS='[{"id":"reporting","sha256":"'$DIGEST'","scopes":["finance:read"]}]'
NODE_ENV=production npm start
```

Always use long random keys: the digest is unsalted, so a guessable key could be
recovered from it. Each field declares its scopes in the schema with `@auth`:

| Scope | Grants |
| --- | --- |
| `users:read` | `users`, `user`, `usersConnection`, `Post.author`, user subscriptions |
| `posts:read` | `posts`, `post`, `postsConnection`, `User.posts`, post subscriptions |
| `users:write` / `posts:write` | The user / post mutations |
| `finance:read` | All finance queries and finance exports |
| `schema:read` | The subgraph SDL (`_service`), only in [federation](#federation) mode |
| `*` | Everything |

- Access is denied by default: a query, mutation, or subscription field without
  an `@auth` policy is refused when authentication is required.
- `/export/users` and `/export/posts` combine both domains, so they need
  `users:read` and `posts:read`.
- `/health`, `/ready`, and `/metrics` stay public; restrict them at the network
  level if needed.
- Subscriptions are authorized when they are opened. Revoking a key (which needs a
  restart) ends them because the restart closes the stream.
- Browsers' `EventSource` cannot send an `Authorization` header; use `fetch` to
  read `/graphql/stream` with credentials.

To use another identity system (e.g. JWTs), pass `authenticate` to `createApp`. It
receives the Express request and returns `{ id, scopes }`, returns `null` without
credentials, and throws when they are invalid.

## CORS

`/graphql`, `/graphql/stream`, and `/export` are served behind an **explicit
origin allow-list** — a wildcard (`*`) `Access-Control-Allow-Origin` is never
emitted — so that only trusted front-ends can read responses cross-origin.

The allow-list is built in `src/config/cors.js` from the
`CORS_ALLOWED_ORIGINS` environment variable and applied by `src/app.js`:

```bash
CORS_ALLOWED_ORIGINS='https://app.example.com,https://admin.example.com' npm start
```

```js
import { loadCorsOptions } from './config/cors.js';

const corsOptions = loadCorsOptions();
app.use('/graphql', cors(corsOptions), /* ... */);
```

An allowed `Origin` is echoed back verbatim; any other origin receives **no**
CORS headers, so the browser blocks the response. When
`CORS_ALLOWED_ORIGINS` is unset every cross-origin read is denied — this is
the secure default, so the variable must be set for browser front-ends that
live on a different origin. Requests without an `Origin` header (curl,
server-to-server calls) are unaffected. Allowed origins can also read the
`X-Request-Id` response header.

## Hardening

- **Query depth limit** — operations nested deeper than `GRAPHQL_MAX_DEPTH`
  fields (default `10`) are rejected during validation, before any resolver
  runs, on both `/graphql` and `/graphql/stream` (HTTP `400`). Fragments are
  expanded when measuring depth; introspection fields (`__schema`, `__type`)
  are not counted, so Apollo Sandbox keeps working.
- **Complexity limit** — operations whose estimated cost exceeds
  `GRAPHQL_MAX_COMPLEXITY` (default `2000`) are rejected before any resolver runs.
  Each object costs 1, finance queries cost 10 extra, and lists multiply the cost
  of their items by `limit`/`first`, or by 25 when no size is given. A finance
  or connection page size applies only to the lists it pages (for example
  `positions`, not `accounts`). This is an
  estimate: `users` and `posts` without `limit` still return every match, however
  many there are.
- **Alias and batch limits** — at most `GRAPHQL_MAX_ALIASES` (default `15`) aliases
  per operation. Batched (array) requests are not supported.
- **Rate limiting** — `RATE_LIMIT_PER_MINUTE` (default `600`, `0` disables it)
  requests per API key, or per IP address for anonymous callers, shared by
  `/graphql`, `/graphql/stream`, and `/export`. Counters are kept per process. Set
  `TRUST_PROXY_HOPS` to the number of reverse proxies in front of the service;
  otherwise all anonymous clients behind a proxy share one budget. When
  authentication is required, failed logins also have a budget of the same size
  per IP address; once it is used up, every request from that address is refused
  before authentication until the window resets.
- **Persisted operations** — `/graphql` supports Apollo's automatic persisted
  queries. To accept only known operations, point `PERSISTED_OPERATIONS_FILE` to an
  [Apollo manifest](https://www.apollographql.com/docs/graphos/platform/security/persisted-queries)
  (`apollo-persisted-query-manifest`, version 1, with SHA-256 ids). Clients can then
  send the exact text or only its hash, on both endpoints.
- **Introspection** — disabled on both endpoints when `NODE_ENV=production`.
  Apollo Server also omits stack traces from error responses in that mode.
- **Request IDs** — every response carries an `X-Request-Id` header. A
  well-formed incoming `X-Request-Id` (1–128 letters, digits, `_`, `.`, `:` or
  `-`, e.g. set by a gateway) is reused; anything else is replaced with a
  random UUID. The ID is added to the per-operation log line and to the
  request-scoped logger passed to resolvers, so an ID reported by a client can
  be found in the logs.
- **Graceful shutdown** — on `SIGTERM` or `SIGINT` the server stops accepting
  connections and ends open SSE streams; stream requests that still arrive
  receive `503 SERVICE_UNAVAILABLE`. In-flight requests get up to
  `SHUTDOWN_TIMEOUT_MS` (default `10000`) to finish before the remaining sockets
  are closed, then the finance cache is flushed. A second signal exits
  immediately with code `1`. Repeats within one second of the first signal are
  ignored, because a single Ctrl+C can be delivered more than once (for
  example under `npm run dev`, where `node --watch` forwards it again).

## Excel export

Any dataset the API serves can be downloaded as an Excel workbook (`.xlsx`) —
useful for sharing a portfolio snapshot or trade history with a spreadsheet.
The files are generated in-process, so no extra dependency or service is needed.

```bash
curl http://localhost:4000/export                       # list datasets
curl -O -J http://localhost:4000/export/trades.xlsx     # download a workbook
```

| Dataset | Path | Sheets |
| --- | --- | --- |
| `users` | `/export/users.xlsx` | Users (with post counts) |
| `posts` | `/export/posts.xlsx` | Posts (with author names) |
| `portfolio` | `/export/portfolio.xlsx` | Accounts, Positions, Performance |
| `trades` | `/export/trades.xlsx` | Trades, Orders, Tax Events |
| `tax-estimate` | `/export/tax-estimate.xlsx?taxYear=2024` | Summary, Tax Events |

Finance exports accept the same query parameters as their GraphQL counterparts
(`accountId`, `symbol`, `side`, `status`, `from`, `to`, `limit`, `offset`,
`after`, and `taxYear`, which is required for `tax-estimate`):

```bash
curl -O -J 'http://localhost:4000/export/trades.xlsx?accountId=acct-1&symbol=AAPL&limit=50'
```

When upstream connectors return partial data, the workbook gains an extra
`Errors` sheet describing each failure instead of hiding the gap.

## Finance cluster integration

This service exposes a unified finance GraphQL surface over three upstream
domains:

- **OpenTrading**: accounts, orders, trades, and fills
- **Portfolio-Watcher**: holdings/positions and performance snapshots
- **tax-break**: trade-to-tax-event mapping and tax estimate summaries

The initial implementation uses mock connectors under `src/connectors/` so the
API runs from a clean checkout. Each connector exposes a small async contract
that can be replaced later with HTTP, gRPC, queue, or database-backed clients
without changing the GraphQL schema.

### Configuration

The running server loads connector settings from the environment via
`src/config/finance.js`. The table also lists the variables read by
`src/config/server.js` (`PORT`, `GRAPHQL_MAX_DEPTH`, `SHUTDOWN_TIMEOUT_MS`,
`NODE_ENV`), `src/config/security.js` (`AUTH_*`, limits, federation),
`src/config/store.js` (`DATA_STORE`, `SQLITE_*`), the logger (`LOG_LEVEL`), and `src/config/cors.js`
(`CORS_ALLOWED_ORIGINS`) for a single view of the service configuration:

| Variable | Description | Default |
| --- | --- | --- |
| `PORT` | HTTP port the service listens on | `4000` |
| `OPENTRADING_ENDPOINT` | OpenTrading endpoint placeholder | `mock://opentrading` |
| `OPENTRADING_API_KEY` | OpenTrading credential placeholder | empty |
| `PORTFOLIO_WATCHER_ENDPOINT` | Portfolio-Watcher endpoint placeholder | `mock://portfolio-watcher` |
| `PORTFOLIO_WATCHER_API_KEY` | Portfolio-Watcher credential placeholder | empty |
| `TAX_BREAK_ENDPOINT` | tax-break endpoint placeholder | `mock://tax-break` |
| `TAX_BREAK_API_KEY` | tax-break credential placeholder | empty |
| `FINANCE_CACHE_TTL_MS` | Resolver cache TTL | `1000` |
| `FINANCE_CACHE_STORE` | Cache strategy: `memory`, `file` (persistent), or `shared` | `memory` |
| `FINANCE_CACHE_FILE` | Cache file used when `FINANCE_CACHE_STORE=file` | `.cache/finance-cache.json` |
| `FINANCE_CACHE_SHARED_MODULE` | Optional shared cache provider module path used when `FINANCE_CACHE_STORE=shared` | empty |
| `FINANCE_HTTP_TIMEOUT_MS` | Per-request upstream timeout | `5000` |
| `FINANCE_HTTP_MAX_RETRIES` | Retries for timeouts, 429s, and 5xx responses | `2` |
| `FINANCE_DEFAULT_PAGE_SIZE` | Default page size when `limit` is omitted | `25` |
| `FINANCE_MAX_PAGE_SIZE` | Upper bound applied to any requested `limit` | `100` |
| `LOG_LEVEL` | Structured log level (`debug`/`info`/`warn`/`error`) | `info` |
| `CORS_ALLOWED_ORIGINS` | Comma-separated list of origins allowed to read `/graphql`, `/graphql/stream`, and `/export` cross-origin | empty (all cross-origin reads denied) |
| `GRAPHQL_MAX_DEPTH` | Maximum field nesting depth accepted on `/graphql` and `/graphql/stream` | `10` |
| `SHUTDOWN_TIMEOUT_MS` | How long in-flight requests may run after `SIGTERM`/`SIGINT` before their sockets are closed | `10000` |
| `NODE_ENV` | `production` requires authentication and disables schema introspection (and Apollo's error stack traces) | unset |
| `AUTH_MODE` | `required` or `off` | `required` in production, otherwise `off` |
| `AUTH_API_KEYS` | JSON array of `{ id, sha256, scopes }` | empty |
| `GRAPHQL_MAX_COMPLEXITY` | Maximum estimated cost of an operation | `2000` |
| `GRAPHQL_MAX_ALIASES` | Maximum number of aliases in an operation | `15` |
| `RATE_LIMIT_PER_MINUTE` | Requests per minute and caller; `0` disables the limit | `600` |
| `TRUST_PROXY_HOPS` | Number of trusted reverse proxies in front of the service | `0` |
| `PERSISTED_OPERATIONS_FILE` | Persisted operations allow-list | empty (any operation) |
| `GRAPHQL_FEDERATION` | `true` serves a federation subgraph | `false` |
| `DATA_STORE` | `memory` or `sqlite` | `memory` |
| `SQLITE_FILE` | Database file used when `DATA_STORE=sqlite` | `.data/graphql.sqlite` |
| `SQLITE_SEED` | `true` adds the demo users and posts to a new database | `false` |

Each connector endpoint that is **not** a `mock://` URL is served by the
production HTTP client in `src/connectors/httpClient.js`, which adds bearer
authentication, request timeouts, bounded retries with exponential backoff, and
per-call metrics. Mock adapters remain the default so the service still runs
from a clean checkout. Live endpoints require the corresponding `*_API_KEY`;
when credentials are missing, connectors fail safely with a non-sensitive auth
error and readiness reports `degraded`.

Do not commit real credentials. Production connectors should read credentials
from environment variables or a secret manager and keep the same method names as
the mock adapters.

### Data flow

1. GraphQL resolvers call `financeService` through the request context.
2. `financeService` calls each upstream connector and normalizes inconsistent
   field names in `src/domain/finance.js`.
3. OpenTrading trades are enriched through tax-break into `TaxEvent` records.
4. Portfolio-Watcher positions and snapshots are aggregated with accounts into a
   portfolio overview with total market value and unrealized P/L.
5. Connector failures are captured as `FinanceUpstreamError` objects so clients
   receive actionable source/code/message details while still getting any
   partial data from healthy upstreams.
6. Upstream reads go through a short-lived TTL cache
   (`FINANCE_CACHE_TTL_MS`) that also de-duplicates concurrent requests, so
   overlapping resolvers share a single connector call.

### Finance queries

Portfolio overview with positions and P/L:

```graphql
query PortfolioOverview {
  portfolioOverview {
    accounts { id name provider currency }
    positions { symbol quantity marketValue unrealizedPnL }
    performance { asOf totalValue dayPnL totalPnL }
    totalMarketValue
    totalUnrealizedPnL
    errors { source code message }
  }
}
```

Trade history mapped to tax-relevant events:

```graphql
query TradeHistory {
  tradeHistory(symbol: "AAPL") {
    trades { id side symbol quantity price executedAt }
    taxEvents { tradeId proceeds costBasis realizedGain occurredAt }
    errors { source code message }
  }
}
```

Tax summary traceable to the underlying trading activity:

```graphql
query TaxEstimate {
  taxEstimate(taxYear: 2026) {
    totalProceeds
    totalCostBasis
    realizedGain
    estimatedTax
    events { id tradeId realizedGain }
    errors { source code message }
  }
}
```

### Filtering and pagination

Finance queries accept optional filters and offset or cursor pagination:

- `portfolioOverview(accountId, from, to, limit, offset)` — `from`/`to` bound
  performance snapshots (inclusive ISO-8601); `limit`/`offset` page positions.
- `tradeHistory(accountId, symbol, side, status, from, to, limit, offset)` —
  filters trades and orders, then pages them. Returned tax events always match
  the trades on the current page.
- `taxEstimate(taxYear, accountId, symbol, from, to, limit, offset)` — totals are
  always computed over every matching event; `limit`/`offset` only page the
  returned `events`.

Every finance payload includes `pageInfo { totalCount limit offset hasNextPage
hasPreviousPage endCursor }`. Pass `endCursor` as `after` (instead of `offset`) to
fetch the next page; in `tradeHistory` it follows the trades. The upstreams expose
no stable cursors, so the position is looked up in the freshly fetched results: if
that item is gone, the query fails with `BAD_USER_INPUT` and paging must restart.
It fails the same way if the item's id also appears further apart in the results;
use `offset` then. If the upstream read itself failed, the page is empty and
`errors` describes the failure, so the same cursor can be retried.
Requested limits are clamped to `FINANCE_MAX_PAGE_SIZE`.
Invalid date ranges (`from > to`) and malformed date/pagination inputs are
rejected with `BAD_USER_INPUT` and `extensions.category = "validation"`.

```graphql
query RecentSells {
  tradeHistory(side: "SELL", from: "2026-01-01T00:00:00.000Z", limit: 10) {
    trades { id symbol quantity price executedAt }
    pageInfo { totalCount hasNextPage }
  }
}
```

### Observability

- **Structured logs**: JSON lines from `src/observability/logger.js`, with
  credential-like fields redacted. One line per GraphQL operation includes the
  operation name, duration, outcome, error codes, and the request's
  `requestId` (see [Hardening](#hardening)).
- **Metrics**: `src/observability/metrics.js` records GraphQL operation
  counts/latency, connector call counts/latency per source and operation,
  upstream retry failures, classified failures
  (`finance_upstream_errors_total{source,operation,category,retryable}`), and
  cache hit/miss/coalesced counters labelled with the active store. Scrape them
  at `GET /metrics`.
- **Error classification**: `src/observability/errors.js` maps every upstream
  failure to a stable `category` (`AUTH`, `RATE_LIMIT`, `TIMEOUT`, `NETWORK`,
  `UPSTREAM_CLIENT_ERROR`, `UPSTREAM_SERVER_ERROR`, `UNKNOWN`) plus `status` and
  `retryable`. Those fields are returned on every payload's
  `errors { source code category status retryable message }`, so a partial
  response still explains what failed and whether retrying helps.
- **API-safe taxonomy**: finance resolver input and internal failures are
  normalized to GraphQL-safe categories: `validation`, `auth`, `upstream`, and
  `internal`, with non-sensitive messages.
- **Health**: `GET /health` is a liveness probe; `GET /ready` calls each
  connector's health check and returns `503` when any upstream is degraded.

### Caching

Upstream reads go through a TTL cache selected by `FINANCE_CACHE_STORE`
(`src/cache/index.js`):

- `memory` (default): in-process, fastest, cleared on restart.
- `file`: the same TTL semantics mirrored to `FINANCE_CACHE_FILE`, so a
  restarted process serves warm upstream data instead of refetching everything.
- `shared`: optional provider loaded from `FINANCE_CACHE_SHARED_MODULE`. The
  module must export `createSharedCacheStore()` returning a store with
  `get(key)`, `set(key, value, ttlMs)`, and `clear()` methods (Redis-like
  adapters can implement this contract), plus optional `flush()` and `close()`
  methods that are awaited during graceful shutdown. If loading fails, the
  service logs a warning and falls back to `memory`.

Concurrent resolvers asking for the same key share one in-flight request, and
payloads containing upstream errors are never cached so a transient outage is
not pinned for the whole TTL.

Follow-up production tasks:

- Move from offset pagination to cursor pagination if upstream APIs expose
  stable cursors.

## Persistence

Users and posts live in memory by default and reset to the seed data (two users and
two posts) on every restart. Set `DATA_STORE=sqlite` to keep them in a file:

```bash
DATA_STORE=sqlite SQLITE_SEED=true npm start   # .data/graphql.sqlite
```

This uses Node's built-in `node:sqlite` and therefore needs **Node.js 22.13+** (the
rest of the service runs on 20+). Pending migrations from `src/data/sqliteStore.js`
are applied at startup.

Other databases can implement the same methods as `src/data/store.js`. That contract
is synchronous, which keeps check-then-write mutations free of races; an adapter for
a networked database such as PostgreSQL would first need an asynchronous contract
with transactions, and is not included.

## Federation

`GRAPHQL_FEDERATION=true` serves the same API as an Apollo Federation 2 subgraph.
`User` and `Post` are entities with `@key(fields: "id")`, so other subgraphs can
reference and extend them; the finance fields join the supergraph as root fields.
With authentication required, the router's key needs `schema:read` to fetch the SDL,
and `users:read` plus `posts:read` to resolve entities. `@auth` is enforced by this
service, so the router must forward credentials or use its own key.

## Schema checks

`schema.graphql` is the committed snapshot of the public schema. After changing the
schema, run `npm run schema:update` and commit the result. On pull requests, the
Schema check workflow fails when the snapshot is stale or when the schema has
breaking changes compared with the base branch. Add the `breaking-schema-change`
label to the pull request to allow them.

The check compares schemas only: it knows nothing about which fields clients use, and
it does not see changes to `@auth` scopes.

## Notes

The resolvers receive the store through the GraphQL context, so tests and other
deployments can pass their own to `createApp`.

## Security and license

Report vulnerabilities as described in [SECURITY.md](SECURITY.md). This project
is licensed under the [Apache License 2.0](LICENSE).
