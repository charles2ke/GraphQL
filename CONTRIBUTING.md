# Contributing

Use a supported Node.js version from `package.json` and install the locked
dependencies with `npm ci` at the repository root and in `website/`. Before
opening a pull request, run:

```bash
npm test
npm audit --audit-level=high
cd website
npm run lint
npm test
GITHUB_PAGES=true npm run build
npm audit --audit-level=high
```

Keep dependency manifests and lockfiles together in changes. Describe behavior
changes and add tests for them. Report security issues privately as described
in [SECURITY.md](SECURITY.md), not in public issues.
