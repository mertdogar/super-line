# Changelog

Generated from conventional commits by [git-cliff](https://git-cliff.org) —
run `pnpm changelog` rather than editing by hand.

## [transport-libp2p-v0.6.1] — 2026-12-21

### Bug Fixes

- **transports:** A bad request, frame or socket reset can no longer crash the process ([5e673f8])
- **core:** Derive column layout from Standard JSON Schema, not bundled zod classes ([02d182f])

### Refactor

- Use zod 4's namespace import form everywhere ([faebe1c])

### Testing

- One polling wait with backoff, and teardown that cannot hang ([e86664a])

## [transport-libp2p-v0.6.0] — 2026-07-23

### Features

- **release:** Generate per-package changelogs from the commit history ([82a2232])

### Bug Fixes

- **deps:** Internal packages peer on their siblings instead of depending on them ([00375f6])

### Documentation

- **changelog:** Refresh the root aggregate and the per-package backlog ([1b17da1])

## [transport-libp2p-v0.5.1] — 2026-07-16

### Features

- **transport-libp2p:** Add libp2p protocol-stream transport ([8a5bb47])

### Chores

- Bump all packages to 0.5.0 for release ([7b9d027])
- Release v0.4.0 ([e80b6d0])

### Documentation

- **diataxis:** Restructure guide into quadrants + flagship Collections ([036b4f7])
- Adopt realtime-data-bus positioning; document stores, transports & deletion fan-out ([9d8f5d0])


