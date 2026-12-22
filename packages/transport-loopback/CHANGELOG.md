# Changelog

Generated from conventional commits by [git-cliff](https://git-cliff.org) —
run `pnpm changelog` rather than editing by hand.

## [transport-loopback-v0.8.0] — 2026-12-22

### Features

- **core,client,server,transport-websocket,transport-loopback:** A close carries its reason to the app ([a859a1a])

## [transport-loopback-v0.7.0] — 2026-10-18

### Features

- A refused credential closes 4401, and the client stops retrying it ([35c6e25])

## [transport-loopback-v0.6.0] — 2026-07-23

### Features

- **release:** Generate per-package changelogs from the commit history ([82a2232])

### Bug Fixes

- **deps:** Internal packages peer on their siblings instead of depending on them ([00375f6])

### Documentation

- **changelog:** Refresh the root aggregate and the per-package backlog ([1b17da1])

## [transport-loopback-v0.5.1] — 2026-07-16

### Features

- **transport:** Extract WebSocket behind a pluggable client↔server transport seam ([0111f06])

### Chores

- Bump all packages to 0.5.0 for release ([7b9d027])
- Release v0.4.0 ([e80b6d0])

### Documentation

- **diataxis:** Restructure guide into quadrants + flagship Collections ([036b4f7])
- Adopt realtime-data-bus positioning; document stores, transports & deletion fan-out ([9d8f5d0])


