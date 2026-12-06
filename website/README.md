# GraphQL field guide (website)

The React + Vite learning website for this repository. It contains a GraphQL
primer, GraphQL server samples for ten backend languages, operation-writing tips,
and an interactive GraphQL Playground that runs the demo service in `../src`.

Published at <https://charles2ke.github.io/GraphQL/> (playground:
<https://charles2ke.github.io/GraphQL/#playground>).

## Development

The playground bundles the API's schema and resolvers from `../src`, so install
the root dependencies first:

```bash
(cd .. && npm ci)
npm install
npm run dev
```

The playground lives at `/#playground` (`/#explorer` still works). By default it
runs in the browser with no server: `src/browserApi.js` builds the schema from
`../src/schema.js` with an in-memory store, the mock finance connectors and the
in-process pub/sub, and applies the API's validation rules and query depth
limit. Data resets when the page reloads.

To send operations to an API server instead, set `VITE_GRAPHQL_URL` to its
GraphQL endpoint; subscriptions are sent to the same URL with `/stream`
appended. Vite proxies `/graphql` (including the `/graphql/stream` SSE endpoint)
to the local API on port `4000` (`npm start` in the repository root):

```bash
VITE_GRAPHQL_URL=/graphql npm run dev
VITE_GRAPHQL_URL=https://example.com/graphql npm run dev
```

## GraphQL Playground

- Grouped examples for users and posts, finance, and subscriptions, defined in
  `src/explorerExamples.js` together with the list of root fields shown in the
  sidebar. The root test suite (`test/website-examples.test.js`) runs every
  example against the real schema and fails if the field list drifts.
- A **Variables (JSON)** editor; malformed JSON is reported without sending a
  request.
- Subscriptions open a **Live events** panel with an event counter and a
  **Stop** button, and keep listening while you run queries and mutations. The
  latest 50 events are shown, newest first.
- <kbd>Ctrl</kbd>/<kbd>⌘</kbd> + <kbd>Enter</kbd> runs the operation from either
  editor. The response header shows the status and duration, plus the
  `X-Request-Id` to look up in the server logs when a server is used.

In the browser, operations go through `src/browserApi.js`, which returns the same
status codes and response bodies as the server (tests in
`src/browserApi.test.js`). Vite aliases the few Node built-ins that `../src`
imports to `src/nodeBuiltinStub.js`; they are only used by the server's file
cache. With `VITE_GRAPHQL_URL`, requests are made by `src/graphqlClient.js`, a
dependency-free `fetch` and SSE client with unit tests in
`src/graphqlClient.test.js`.

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Vite dev server with HMR |
| `npm run build` | Production build into `dist/` |
| `npm run preview` | Serve the production build |
| `npm run lint` | Oxlint |
| `npm test` | Unit tests with the built-in `node:test` runner |

## Deployment

`GITHUB_PAGES=true` sets the Vite `base` to `/GraphQL/`, matching the project
Pages URL:

```bash
GITHUB_PAGES=true npm run build
```

The `.github/workflows/deploy-pages.yml` workflow runs this build and publishes
`dist/` to GitHub Pages on every push to `main` and on manual dispatch. The
repository's **Settings → Pages → Source** should be **GitHub Actions**. While it
is **Deploy from a branch**, GitHub's own `pages-build-deployment` run publishes
the README after every push, and the workflow redeploys the website when that
run completes.
