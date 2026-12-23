# Changelog

Generated from conventional commits by [git-cliff](https://git-cliff.org) —
run `pnpm changelog` rather than editing by hand.

## [transport-http-v0.7.0] — 2026-12-23

### Features

- **transport-http:** A refused or closed client learns the code and reason ([b8fbed6])

## [transport-http-v0.6.1] — 2026-12-21

### Bug Fixes

- **transport-http:** A client that leaves during authenticate no longer leaves a session behind ([d8298c9])
- **transports:** A bad request, frame or socket reset can no longer crash the process ([5e673f8])
- **test:** Bind test servers to 127.0.0.1, the address their clients dial ([6727757])

### Testing

- One polling wait with backoff, and teardown that cannot hang ([e86664a])

## [transport-http-v0.6.0] — 2026-07-23

### Features

- **release:** Generate per-package changelogs from the commit history ([82a2232])

### Bug Fixes

- **deps:** Internal packages peer on their siblings instead of depending on them ([00375f6])

### Refactor

- **example:** Port react-chat-transports to plugin-auth + plugin-chat ([afea616])

### Documentation

- **changelog:** Refresh the root aggregate and the per-package backlog ([1b17da1])

## [transport-http-v0.5.1] — 2026-07-16

### Features

- **transport-http:** Add SSE + long-poll HTTP transport ([7e4e8f6])

### Chores

- Bump all packages to 0.5.0 for release ([7b9d027])
- Release v0.4.0 ([e80b6d0])

### Documentation

- **diataxis:** Restructure guide into quadrants + flagship Collections ([036b4f7])
- Adopt realtime-data-bus positioning; document stores, transports & deletion fan-out ([9d8f5d0])


