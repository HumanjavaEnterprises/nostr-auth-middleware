# Contributing to nostr-auth-middleware

Thank you for considering a contribution.

## Code of Conduct

Everyone taking part in this project is expected to follow the
[Code of Conduct](CODE_OF_CONDUCT.md).

## Reporting security issues

Never report a vulnerability in a public issue. Use a private advisory:
https://github.com/HumanjavaEnterprises/nostr-auth-middleware/security/advisories/new

## Reporting bugs and suggesting features

Use the issue templates at
https://github.com/HumanjavaEnterprises/nostr-auth-middleware/issues/new/choose and search the
existing issues first. A good report includes a clear title, exact steps to
reproduce, a minimal code example, what you expected and what happened, and your
runtime and package version.

## Development setup

Requirements: Node.js 24.24 or newer (`.nvmrc` pins 24).

```bash
git clone https://github.com/<your-username>/nostr-auth-middleware.git
cd nostr-auth-middleware
nvm use
npm install
```

## Before opening a pull request

Run these and make sure they pass:

```bash
npm run lint
npm test
npm run build
```

## Pull requests

1. Fork the repo and branch from `main`.
2. Keep each change focused, and add or update tests.
3. Update README.md and CHANGELOG.md when behavior changes.
4. Fill in the pull request template.

## Style

- TypeScript, following the existing code style.
- JSDoc on public APIs.
- Prefer zero new runtime dependencies. This family uses its own Nostr libraries,
  not `nostr-tools`.

## License

By contributing, you agree that your contributions are licensed under the MIT License.
