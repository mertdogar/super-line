# Changelog

Generated from conventional commits by [git-cliff](https://git-cliff.org) —
run `pnpm changelog` rather than editing by hand.

## [transport-websocket-v0.12.0] — 2026-12-22

### Features

- **core,client,server,transport-websocket,transport-loopback:** A close carries its reason to the app ([a859a1a])

## [transport-websocket-v0.11.1] — 2026-12-21

### Bug Fixes

- **transports:** A bad request, frame or socket reset can no longer crash the process ([5e673f8])

## [transport-websocket-v0.11.0] — 2026-11-30

### Features

- **transport-websocket:** PerMessageDeflate option ([61e7d5d])

## [transport-websocket-v0.10.0] — 2026-10-18

### Features

- A refused credential closes 4401, and the client stops retrying it ([35c6e25])

### Bug Fixes

- **test:** Bind test servers to 127.0.0.1, the address their clients dial ([6727757])

### Testing

- One polling wait with backoff, and teardown that cannot hang ([e86664a])

## [transport-websocket-v0.9.1] — 2026-07-29

### Bug Fixes

- **transport-websocket:** Announce a close when the socket only reports an error ([42a9273])

### Testing

- **transport-websocket:** Type the scripted socket against the option type ([d26d734])

## [transport-websocket-v0.9.0] — 2026-07-28

### Features

- A plugin connection class authorizes its own admission ([9e15eb4])

## [transport-websocket-v0.8.0] — 2026-07-24

### Features

- **logging:** Surface swallowed auth throws + clarify the nodeKey requirement ([0120e54])

## [transport-websocket-v0.7.0] — 2026-07-23

### Features

- **release:** Generate per-package changelogs from the commit history ([82a2232])

### Bug Fixes

- **deps:** Internal packages peer on their siblings instead of depending on them ([00375f6])

### Documentation

- **changelog:** Refresh the root aggregate and the per-package backlog ([1b17da1])
- Repo-wide refresh — counts, ctx policies, env propagation, front door, positioning ([13dd524])

## [transport-websocket-v0.6.1] — 2026-07-16

### Documentation

- **diataxis:** Restructure guide into quadrants + flagship Collections ([036b4f7])

## [transport-websocket-v0.6.0] — 2026-07-04

### Features

- **plugins:** Plugin system + inspector-as-plugin (ADR-0005) ([4d89b89])
- **transport:** Extract WebSocket behind a pluggable client↔server transport seam ([0111f06])

### Chores

- Bump all packages to 0.5.0 for release ([7b9d027])
- Release v0.4.0 ([e80b6d0])

### Documentation

- Adopt realtime-data-bus positioning; document stores, transports & deletion fan-out ([9d8f5d0])


