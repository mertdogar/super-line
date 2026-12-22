# Changelog

Generated from conventional commits by [git-cliff](https://git-cliff.org) —
run `pnpm changelog` rather than editing by hand.

## [control-center-v0.16.1] — 2026-12-22

### Bug Fixes

- **control-center,collections-cloudflare:** Show the server's error message, and say which filter remote rows need ([1a3ceb6])
- **control-center:** Name the Cloudflare wire instead of showing it as unknown ([d9c55a5])

## [control-center-v0.16.0] — 2026-12-22

### Features

- **control-center:** Drag the edge of a details panel to resize it, with one saved width for every page ([e2ef56b])

### Bug Fixes

- **control-center:** Open a job beside the table instead of over it ([1b3b809])

## [control-center-v0.15.0] — 2026-12-22

### Features

- **control-center:** Mask likely secrets in Queues and connection details ([d9a1706])
- **control-center:** A Live feed that keeps thousands of events, says what failed, and survives switching views ([4a44367])
- **control-center:** Topology shows real traffic, Connections can be filtered, sorted and linked ([b2b1716])
- **control-center:** Safer Settings, recent endpoints, and Queues with linkable jobs ([4f0d136])
- **control-center:** Show void for an entry that takes or returns nothing ([1a9f4d7])
- **control-center:** Readable Collections with real columns, masked secrets and honest counts ([5922d92])
- **control-center:** Searchable contract with TypeScript types, linked plugins, help per view ([997c8ca])
- **control-center:** Add a light theme, chosen in Settings ([5d05fbf])
- **control-center:** Linkable views, data kept through a drop, and far fewer inspector requests ([51a0984])

### Bug Fixes

- **control-center:** Mask API keys and JWTs under any name, count traffic as it arrives, and keep rows when a reload fails ([4b90ac4])
- **control-center:** Keep the whole graph visible beside a panel, and show a focus ring only after a key opens it ([92739b2])
- **control-center:** Rebuild the Queues page on the shared table and report true job states ([4600a17])

### Build

- **control-center:** Typecheck against the package's own React types ([871254a])

### Documentation

- Describe the Control Center as it is now, with links, shortcuts, Queues and masked secrets ([8a3dbb2])

## [control-center-v0.14.3] — 2026-10-24

### Bug Fixes

- **control-center:** The built app loads from any path prefix ([8d9fd34])

## [control-center-v0.14.2] — 2026-10-23

### Bug Fixes

- **control-center:** A live collection view with offset keeps its page ([783efca])
- **test:** Bind test servers to 127.0.0.1, the address their clients dial ([6727757])

### Testing

- One polling wait with backoff, and teardown that cannot hang ([e86664a])

## [control-center-v0.14.1] — 2026-07-29

### Bug Fixes

- **control-center:** Render the Queues nav entry once ([ad3ea2d])

## [control-center-v0.14.0] — 2026-07-28

### Features

- **control-center:** Credentials, and a terminal unauthorized state ([6faf64d])

### Documentation

- Record ADR-0022 and stop calling the inspector channel safe-by-omission ([caf10ca])

## [control-center-v0.13.0] — 2026-07-28

### Features

- **control-center:** A Queues view over a live collection subscription ([19cf094])
- Add queues explorer to control-center ([05ab6b6])

### Bug Fixes

- **core:** Derive column layout from Standard JSON Schema, not bundled zod classes ([02d182f])

### Refactor

- Use zod 4's namespace import form everywhere ([faebe1c])

### Chores

- Fix couple of lint errors ([6ce6478])

## [control-center-v0.12.0] — 2026-07-25

### Features

- **control-center:** Critique fixes — failure visibility, empty state, keyboard/a11y, one-accent color ([8fd628a])
- **control-center:** Topology graph polish + node interactivity ([87b4881])

### Bug Fixes

- **control-center:** De-strobe disconnect, pull cyan back to one accent, un-trap detail panel ([1448708])
- **deps:** Internal packages peer on their siblings instead of depending on them ([00375f6])

## [control-center-v0.11.0] — 2026-07-23

### Features

- **control-center:** Join plugin-auth identity onto connections ([5e1621e])
- **control-center:** Surface plugins as a first-class dimension ([dc7fe3a])
- **release:** Generate per-package changelogs from the commit history ([82a2232])

## [control-center-v0.10.5] — 2026-07-20

### Bug Fixes

- **plugin-chat,control-center:** Reset history during render + keyboard-reachable rows ([4a02fae])
- **react,control-center,examples:** Render-purity + explicit button types ([a07e688])

### Documentation

- Repo-wide refresh — counts, ctx policies, env propagation, front door, positioning ([13dd524])

## [control-center-v0.10.4] — 2026-07-17

### Features

- **env:** Server-vended, client-visible per-connection state (ADR-0012) ([1e43152])

## [control-center-v0.10.2] — 2026-07-13

### Security

- Surface collection/CRDT live-feed events; de-stale ai-canvas & CC READMEs ([203ea74])

### Features

- **control-center:** Filter collections by created/updated timestamps ([03aeaa9])
- **control-center:** Filter and sort the Collections view ([708c066])
- **control-center:** Show per-row created/updated in Collections view ([a982431])

## [control-center-v0.10.1] — 2026-07-13

### Features

- **inspector:** Surface collection & CRDT frames in the Control Center live feed ([72a4767])

### Documentation

- **diataxis:** Restructure guide into quadrants + flagship Collections ([036b4f7])

## [control-center-v0.10.0] — 2026-07-09

### Features

- **control-center:** Collections view — schema panel + row browser ([acd0203])

### Refactor

- **core:** Retire the store(n) API + delete the store packages (ADR-0007 Phase 3b) ([1693697])

## [control-center-v0.9.0] — 2026-07-04

### Features

- **control-center:** Filter/sort/paginate the store view ([7687bda])
- **plugins:** Plugin system + inspector-as-plugin (ADR-0005) ([4d89b89])
- **control-center:** Brand lockup with status-EKG pulse mark ([5a10426])
- **control-center:** Export the live feed as JSON / JSONL / CSV ([b6fc329])

### Chores

- **control-center:** Release 0.8.0 ([0604e8d])

### Documentation

- Document server-side store filtering + the Control Center Stores view ([2405edc])
- Adopt realtime-data-bus positioning; document stores, transports & deletion fan-out ([9d8f5d0])

## [control-center-v0.7.0] — 2026-06-26

### Features

- **inspector:** Live-feed filters + size/latency magnitude bars ([b4211db])
- **inspector:** Live-feed columns via InspectorEnvelope ([5113c4a])
- **control-center:** Inspect Store values + ai-canvas docker stack ([ad60902])
- **inspector,control-center:** Store.* events + Store live-feed filter (slice 6) ([3667353])
- **control-center:** Attribute live-feed rows to their wire (Phase 3) ([2f8cb07])
- **control-center:** Surface transport as a first-class dimension (Phase 2) ([d2d17d1])
- **transport:** Extract WebSocket behind a pluggable client↔server transport seam ([0111f06])

### Bug Fixes

- **inspector:** Address review — stable feed keys, pause-gated sort ([8fd4cba])

### Chores

- Bump versions for store-value inspection ([01b2d6c])
- Bump all packages to 0.5.0 for release ([7b9d027])
- Release v0.4.0 ([e80b6d0])

### Documentation

- Migrate guides, READMEs, and skills to the pluggable-transport API ([1777e73])

## [control-center-v0.3.0] — 2026-06-22

### Features

- **control-center:** Filter + pause controls on the live feed (T3.4) ([ea7751b])
- **control-center:** Render message traffic in the live feed (T3.3) ([09fc087])
- **control-center:** Resources page linking docs/landing/repo (T5) ([4c8a42f])
- **control-center:** Move the connection into a Settings page (T4) ([6900cc2])
- **control-center:** Copy button on JSON blocks (T1.5) ([a234803])
- **control-center:** Humanize timestamps in the table + conn drawer (T1.4) ([75ea696])
- **control-center:** Resolve connection names in the live feed (T1.3) ([61fad70])
- **control-center:** Label nodes by friendly name (T1.2) ([e427125])
- **control-center:** Bin redirects bare root to the --url endpoint ([c337a80])
- **control-center:** Npx bin + docs + publish prep (control-center slice 9) ([0e4115c])
- **control-center:** Connections table + ctx drawer, contract explorer, live feed (control-center slice 8) ([0c82317])
- **control-center:** Topology graph — React Flow hub-and-spoke (control-center slice 7) ([bc69172])
- **control-center:** SPA scaffold + typed inspector client (control-center slice 6) ([268df6b])

### Bug Fixes

- Reconcile the inspector with serverToServer removal ([f92b456])

### Refactor

- Rename Socket* API to SuperLine* brand language ([a2da0ad])

### Testing

- **inspector:** Cross-node message events over Redis + docs (T3.5) ([e68a5b7])


