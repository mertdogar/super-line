# Changelog

Generated from conventional commits by [git-cliff](https://git-cliff.org) —
run `pnpm changelog` rather than editing by hand.

## 2026-12-23

### Features

- **client:** A client that has ended rejects every ready instead of leaving it waiting ([ee18cb0])

### Documentation

- **changelog:** Root aggregate for transport-http 0.7.0 ([891d42d])

## 2026-12-23

### Features

- **transport-http:** A refused or closed client learns the code and reason ([b8fbed6])

### Documentation

- **changelog:** Root aggregate for core 0.25.0, client 0.19.0, server 0.29.0, transport-websocket 0.12.0, transport-loopback 0.8.0 ([1e9bf15])

## 2026-12-22

### Features

- **devtools-extension:** Show the reason a connection closed ([793987a])
- **core,client,server,transport-websocket,transport-loopback:** A close carries its reason to the app ([a859a1a])

### Testing

- **plugin-auth:** A refused token reports the server's reason ([3d39a9e])

### Documentation

- **changelog:** Root aggregate for client 0.18.3 ([c6888a1])

## 2026-12-22

### Bug Fixes

- **client:** Keep growing the reconnect delay when a server accepts and then closes ([8004d66])

### Documentation

- **changelog:** Root aggregate for plugin-chat 0.13.2 ([71cb16b])

## 2026-12-22

### Bug Fixes

- **plugin-chat:** Keep every message newer than the loaded pages in useChatHistory ([60538b2])

### Documentation

- **changelog:** Root aggregate for collections-sqlite 0.5.4, collections-cloudflare 0.3.6, plugin-chat 0.13.1 ([8a3da55])

## 2026-12-22

### Bug Fixes

- **plugin-chat:** Load one message's parts without reading every part ([6608986])
- **collections-sqlite,collections-cloudflare:** Find rows by key in a collection stored as one JSON column ([a63ec4b])

### Documentation

- **changelog:** Root aggregate for collections-sqlite 0.5.3, collections-cloudflare 0.3.5, plugin-chat 0.13.0 ([9d901f9])

## 2026-12-22

### Features

- **plugin-chat:** Index messages by channel and time, and memberships by user and channel ([0c30b86])
- **react-chat-cloudflare:** Message reactions and file attachments ([ec2391a])
- **examples:** React-chat-cloudflare, a multi-tenant chat with one Durable Object per organization ([0aa9bbd])

### Bug Fixes

- **collections-sqlite,collections-cloudflare:** Keep a long list of strings in SQL on a Durable Object ([5d5e2cc])
- **react-chat-cloudflare:** Keep a removed member out, and let a failed removal be retried ([43c7123])

### Documentation

- **changelog:** Root aggregate for plugin-peer 0.1.3 ([2647e4e])

## 2026-12-22

### Bug Fixes

- **plugin-peer:** Deliver a farewell before the link closes, so members of a room its creator ended no longer close as lost ([1ba5ca8])

### Documentation

- **changelog:** Root aggregate for plugin-peer 0.1.2 ([8788601])

## 2026-12-22

### Bug Fixes

- **plugin-peer:** End a re-join when the link to the creator opens after all, so a working room no longer closes as lost ([6b484ef])

### Documentation

- **changelog:** Root aggregate for plugin-peer 0.1.1 ([be2504f])

## 2026-12-22

### Bug Fixes

- **plugin-peer:** Keep a connecting link when its connection reports failed, so a later candidate can still open it ([6af5dc6])

### Documentation

- **control-center:** Retake the six screenshots in the current design, with matching alt text ([5213693])
- **changelog:** Root aggregate for server 0.28.1, collections-cloudflare 0.3.4, control-center 0.16.1 ([8acb421])

## 2026-12-22

### Bug Fixes

- **collections-cloudflare:** Read one remote row by its key alone, so the Control Center can open it ([d80fb51])
- **control-center,collections-cloudflare:** Show the server's error message, and say which filter remote rows need ([1a3ceb6])
- **control-center:** Name the Cloudflare wire instead of showing it as unknown ([d9c55a5])
- **server:** Cluster.topology() lists the node that answers, even with no connections ([ff34d28])
- **examples:** Wait for the chat client after sign-in in collections-chat and chat-supervisor ([8036adb])
- **react-chat-transports:** Wait for the chat client after sign-in, and open documents in a token session ([a17d8da])

### Chores

- **docker:** Keep Unity output and worktrees out of the example images ([d40ccc3])

### Documentation

- **changelog:** Root aggregate for control-center 0.16.0 ([6316cfd])

## 2026-12-22

### Features

- **control-center:** Drag the edge of a details panel to resize it, with one saved width for every page ([e2ef56b])

### Bug Fixes

- **control-center:** Open a job beside the table instead of over it ([1b3b809])

### Documentation

- **changelog:** Root aggregate for server 0.28.0, collections-crdt-memory 0.3.1, plugin-inspector 0.5.2, control-center 0.15.0 ([13d14dc])

## 2026-12-22

### Features

- **control-center:** Mask likely secrets in Queues and connection details ([d9a1706])
- **control-center:** A Live feed that keeps thousands of events, says what failed, and survives switching views ([4a44367])
- **control-center:** Topology shows real traffic, Connections can be filtered, sorted and linked ([b2b1716])
- **control-center:** Safer Settings, recent endpoints, and Queues with linkable jobs ([4f0d136])
- **control-center:** Show void for an entry that takes or returns nothing ([1a9f4d7])
- **control-center:** Readable Collections with real columns, masked secrets and honest counts ([5922d92])

### Bug Fixes

- **control-center:** Mask API keys and JWTs under any name, count traffic as it arrives, and keep rows when a reload fails ([4b90ac4])
- **server,collections-crdt-memory:** Send a document write made in reaction to another node's edit ([b459a50])
- **server:** Report a relayed row change only on the node that wrote it ([7695b72])
- **control-center:** Keep the whole graph visible beside a panel, and show a focus ring only after a key opens it ([92739b2])
- **plugin-inspector:** Describe schemas that contain a transform, and ones that take nothing ([46237cc])

### Testing

- **multiplayer-cloudflare:** Wait for client peers to finish closing after a shutdown ([360e26c])

### Documentation

- Describe the Control Center as it is now, with links, shortcuts, Queues and masked secrets ([8a3dbb2])
- **changelog:** Root aggregate for server 0.27.0, transport-websocket 0.11.1, transport-http 0.6.1, transport-libp2p 0.6.1 ([80d1833])

## 2026-12-21

### Features

- **control-center:** Searchable contract with TypeScript types, linked plugins, help per view ([997c8ca])
- **control-center:** Add a light theme, chosen in Settings ([5d05fbf])
- **control-center:** Linkable views, data kept through a drop, and far fewer inspector requests ([51a0984])
- **server:** Report requests that fail before their handler to taps and the inspector ([02e10f9])
- **arduino:** ReplyBase64 answers a server request from a source, without holding it in memory ([aa8dd54])

### Bug Fixes

- **transport-http:** A client that leaves during authenticate no longer leaves a session behind ([d8298c9])
- **server:** Only the client that was asked can answer a server request ([314b57a])
- **transports:** A bad request, frame or socket reset can no longer crash the process ([5e673f8])
- **server:** A malformed client frame can no longer crash the process ([d96f5cf])
- **control-center:** Rebuild the Queues page on the shared table and report true job states ([4600a17])

### Build

- **control-center:** Typecheck against the package's own React types ([871254a])

### Documentation

- Add the 4401 refusal, Arduino server requests and the missing examples ([562de35])
- Refresh stale plugin, transport and client inventories ([dee5139])
- Correct behaviour claims and broken anchors ([1258982])
- Fix the remaining examples that don't compile ([4239101])
- Fix examples that don't compile or mislead ([bf6f09a])
- **changelog:** Root aggregate for core 0.24.1, server 0.26.0 ([11ed162])

## 2026-12-13

### Documentation

- A connection picks its encoding from the server's serializers ([05561b0])
- **changelog:** Root aggregate for unity 0.4.3 ([8198eb5])

## 2026-12-13

### Features

- **examples:** The Control sketches write their reading straight to the collection ([b965143])
- **arduino:** Row writes and the full query ([0a4d526])
- **examples:** Arduino-control gets a scene designer that puts its picture on the e-paper board ([fdcd145])
- **arduino:** A JWT credential, the connection's env, requests from the server, and whereIn ([a86238d])
- **examples:** Arduino-control, a deployable server and demo page for Arduino boards ([ea4d721])
- **arduino:** MessagePack, and frames parsed straight from the socket ([ef1b8a6])
- **examples:** Playground gets an encoding dial (JSON or MessagePack) ([b51b7d1])
- **server:** A connection picks its serializer by name at the handshake ([eafd126])
- **arduino:** SuperLine client library for Arduino boards ([cc0da97])

### Bug Fixes

- **unity:** A native client connects at once where IPv6 does not answer ([a8d6661])

### Performance

- **arduino:** ControlEPaper quick draws use an 8-frame waveform ([992df14])
- **arduino:** ControlEPaper draws only the changed box and keeps the panel on between draws ([e8fd76b])

### Documentation

- **changelog:** Root aggregate for collections-cloudflare 0.3.3 ([f650c3f])

## 2026-12-10

### Bug Fixes

- **collections-cloudflare:** SyncedSql leaves out Litestream's control tables ([eff159f])

## 2026-12-08

### Bug Fixes

- **unity:** The own entity is drawn at an even pace in com.superline.client 0.4.2 ([84f7578])

### Documentation

- **changelog:** Root aggregate for unity 0.4.1 ([353456f])

## 2026-12-07

### Features

- **unity:** StateNode is public so a game can test its state converters in com.superline.client 0.4.1 ([f34cf0e])

### Documentation

- **changelog:** Root aggregate for unity 0.4.0 ([6136e2c])

## 2026-12-07

### Features

- **unity:** A patch frame shares the state it left alone in com.superline.client 0.4.0 ([8a7bdf7])

### Documentation

- **changelog:** Root aggregate for multiplayer-cloudflare 0.1.1 ([9e409e8])

## 2026-12-07

### Bug Fixes

- **multiplayer-cloudflare:** Cap a link's maxBytes at 64 KiB, the SFU's real limit ([527c60d])

### Documentation

- **changelog:** Root aggregate for unity 0.3.2 ([98bd6d1])

## 2026-12-07

### Bug Fixes

- **unity:** Keep SuperLine.Unity through code stripping in com.superline.client 0.3.2 ([0942b04])

### Documentation

- **changelog:** Root aggregate for unity 0.3.1 ([85fdce7])

## 2026-12-07

### Bug Fixes

- **unity:** A string that looks like a date stays a string in com.superline.client 0.3.1 ([da0e807])

### Documentation

- **changelog:** Root aggregate for unity 0.3.0 ([c38eab6])

## 2026-12-07

### Features

- **unity:** Row collections, a chat client, the close reason and request headers in com.superline.client 0.3.0 ([f4ab99c])

### Documentation

- **changelog:** Root aggregate for the 2026-12-07 release ([410292b])

## 2026-12-07

### Features

- **unity:** Kart lobby asking for the player's name, server address from the page ([e1cff9d])
- **examples:** Game-kart in a Cloudflare Container, serving the Unity Web build ([aad84fe])
- **unity:** The kart game end to end in a Web player ([10f4ba9])
- **unity:** Jolt for Unity Web in the kart project ([ed20dad])
- **unity:** Unity Web support in com.superline.client ([2b83a07])
- **unity:** Kart prediction with Jolt through a joltc binding ([0856a2a])
- **unity:** Kart project drawing the game-kart world from frames ([ca320ab])
- **examples:** Game-kart, a kart racer with Jolt physics on the server ([6cfbef9])
- **plugin-multiplayer:** A fast frame carries only the receiving seat's ack ([f4b8eb0])

### Documentation

- **unity:** Install com.superline.client 0.2.0 ([ed3083d])
- Game-kart plan and ADR-0034 amendment for Unity Web ([38ab544])

## 2026-12-06

### Features

- **unity:** Arena sample for examples/game-arena-fast ([d006fd6])
- **unity:** SuperLine.Unity with the Cloudflare SFU fast path and PlayerPrefs storage ([7b1e458])
- **unity:** C# multiplayer client, cross-tested against plugin-multiplayer ([fb844f3])
- **unity:** C# auth client, cross-tested against plugin-auth ([a4a92a1])
- **unity:** C# client core, cross-tested against the TS server ([c23644b])
- **examples:** Game-arena-fast, the arena on a Node server with the fast path ([f5ea564])
- **multiplayer-cloudflare:** Fast-path provider over Cloudflare Realtime SFU ([2e24b13])
- **plugin-multiplayer:** Optional lossy fast path per seat ([ad650c5])
- **examples:** In-game chat in game-arena-better-auth ([5a357e4])

### Testing

- **unity:** Fast path cross-tested through a C# lossy provider ([5c2eb4c])

### Chores

- **unity:** Fast-path spike on com.unity.webrtc against the real SFU ([8c557cf])

### Documentation

- **unity:** How-to page, skill sections and Tickflare notices for com.superline.client ([fd3fb01])
- ADR-0034 Unity as a native C# client of the same wire ([ebd7b74])
- Multiplayer fast path guide, ADR-0033 and agent guide ([f9a1d54])
- **changelog:** Regenerate the root aggregate ([6f9232f])

## 2026-12-01

### Features

- **examples:** Show plugin-multiplayer 0.2.0 in both arena examples ([fbafdb9])

### Bug Fixes

- **plugin-multiplayer:** Stop the own player stepping back when a key is released ([3a623bb])

### Documentation

- **changelog:** Regenerate the root aggregate ([71cda59])

## 2026-11-30

### Features

- **transport-websocket:** PerMessageDeflate option ([61e7d5d])
- **plugin-multiplayer:** Patch frames, world seeding, worlds.run and removeSeat ([c790a00])
- **examples:** Game-arena-better-auth, the arena on Better Auth + D1 ([cd1bc60])

### Documentation

- **plugin-multiplayer:** ADR-0032, patch frames, seeding, server control and compression ([45eb62e])
- **home:** Code first on phones, one plugin grid, live demo up front ([f6cb311])
- One tagline and one first-code path ([70466d6])
- How-to index matches the sidebar, history lines removed ([6188f2c])
- One How-to sidebar and a six-item nav ([f092867])
- Add a Start here page and point Get started at it ([f788d0e])

## 2026-11-29

### Features

- **plugin-multiplayer:** Publishable manifest, license, README corrections ([3091b97])
- **examples:** Game-arena profiling card, simulated delay and bot runner ([3d3eb3f])
- **plugin-multiplayer:** Client and server stats, lazy correction ([60e4384])
- **plugin-multiplayer:** Server-run game worlds ([739d7da])

### Testing

- **plugin-multiplayer:** Sleep and wake on a Durable Object ([89e95a7])

### Chores

- PlayCanvas agent skills ([b0c71ce])

### Documentation

- **plugin-multiplayer:** Guides, tutorial, concept page and the agent skill ([c330e99])
- **plan:** Multiplayer-plugin wayfinder map ([d9edc8a])
- **plugin-multiplayer:** Benchmarking as built, CLAUDE.md ([fae0ad2])
- **plugin-multiplayer:** Plan, ADR-0031, glossary and CLAUDE.md ([63f2a82])
- **examples:** Game-arena, a PlayCanvas arena on plugin-multiplayer and plugin-auth ([1fa3a4f])
- **examples:** Deploy peer-controller as a Cloudflare Worker ([bfe03ad])
- **changelog:** Regenerate the root aggregate ([bd69e50])

## 2026-11-25

### Features

- **plugin-peer:** Rooms survive reconnects with automatic re-join ([1ce9d0f])
- **plugin-peer:** Client half with full-mesh rooms over WebRTC data channels ([d8b5f68])
- **plugin-peer:** Contract and stateless server half for client-to-client rooms ([bf2d8a5])

### Bug Fixes

- **plugin-peer:** A refused re-claim closes the room ([4615a75])
- **plugin-peer:** Keep the room key out of the default error log ([9b7457f])
- **plugin-peer:** Only the impolite side makes a link's first offer ([e98d07f])
- **plugin-peer:** Links connect and close cleanly on a real WebRTC stack ([e866ef5])

### Documentation

- **plugin-peer:** Guide, ADR-0030 and the agent skill for client-to-client rooms ([d4facb2])
- **examples:** Make the peer-controller heading readable from across a room ([8c9e5b3])
- **examples:** Peer-controller, phones driving a game on a desktop screen ([556e0eb])
- **changelog:** Regenerate the root aggregate ([8134829])

## 2026-10-24

### Bug Fixes

- **client:** Row-set events follow the limit window ([25ccb61])

### Documentation

- **changelog:** Regenerate the root aggregate ([cdbd9b3])

## 2026-10-24

### Bug Fixes

- **control-center:** The built app loads from any path prefix ([8d9fd34])

### Documentation

- Serve the Control Center's dist/ under a path prefix ([d415ba9])
- **changelog:** Regenerate the root aggregate ([61b5bbf])

## 2026-10-23

### Bug Fixes

- **collections-sqlite:** A new nullable JSON field backfills old rows with null ([9210f96])

### Documentation

- **changelog:** Regenerate the root aggregate ([ddf9c5a])

## 2026-10-23

### Bug Fixes

- **control-center:** A live collection view with offset keeps its page ([783efca])

### Documentation

- **changelog:** Regenerate the root aggregate ([1d1ba2c])

## 2026-10-22

### Bug Fixes

- **collections-sqlite:** A dot path through an array no longer drops matching rows ([344e41b])

### Chores

- **changelog:** Collections-cloudflare's changelog includes the SQL layer it bundles ([3ce361e])

### Documentation

- **changelog:** Regenerate the root aggregate ([3c056de])

## 2026-10-22

### Bug Fixes

- **client:** A subscription with offset keeps its page ([0825531])

### Documentation

- **changelog:** Regenerate the root aggregate ([9bc1d80])

## 2026-10-22

### Features

- **server:** Srv.collection(n).countBy(field, filter?, { order?, limit? }) ([3b58892])
- **collections-cloudflare:** CountBy runs as one GROUP BY in the object's SQLite ([ec7b2b9])
- **collections-sqlite:** CountBy runs as one GROUP BY ([4942b28])
- **core:** CountValues, orderValueCounts and an optional countBy on the store seam ([245c7a4])
- **server:** Srv.collection(n).count(filter?) ([d2d8c1a])
- **collections-cloudflare:** Count, and text order, like and has run in the object's SQLite ([73dd870])
- **collections-sqlite:** Text order, text ranges, like, ilike and has run in SQL; count ([e96cbc7])
- **core:** An optional count on the collection store seam ([aa47c2f])
- **core:** Has() matches an array element, and strings order by code point ([8a454e2])
- **collections-cloudflare:** A remote rows snapshot may span every table of a store ([f26cc95])

### Testing

- **core:** Every backend answers the query IR exactly as the evaluator does ([d213029])

### Documentation

- Has(), count and countBy, and what runs in SQL ([285c439])
- **changelog:** Regenerate the root aggregate ([e82cece])

## 2026-10-20

### Features

- **examples:** Cloudflare-remote-rows showcase ([c8ad03e])
- **collections-cloudflare:** A foreign object's SQLite as a live collection ([a9579af])
- **server:** ComposeCollections and fixed-field scoped routing ([8ace559])
- **core:** FixedFields on the collection seam and excludesOn ([dac4412])

### Bug Fixes

- **transport-cloudflare:** RouteToNode accepts a typed namespace ([57e74ec])
- **collections-cloudflare:** ReadOnly catches writes in every statement ([e391e8e])

### Documentation

- Remote rows resume(), snapshot limit and typed split ([b2fb591])
- Remote rows guide, ADR-0029, skill and plan ([2f5520f])
- **changelog:** Regenerate the root aggregate ([f4a1da9])

## 2026-10-20

### Features

- **playground:** Collections queried and joined with TanStack DB ([a6030fc])
- **playground:** A single-node Cloudflare variant ([1b20a6f])
- **playground:** Every headline feature on one two-node stack ([3c6b055])

### Bug Fixes

- **server:** A row that leaves a filter on pglite reaches its subscribers ([8e3cb17])

### Documentation

- **changelog:** Regenerate the root aggregate ([8e33ebb])

## 2026-10-18

### Features

- A refused credential closes 4401, and the client stops retrying it ([35c6e25])

### Documentation

- **changelog:** Regenerate the root aggregate ([595cab6])

## 2026-10-18

### Features

- **server:** Srv.batch and srv.conditionalBatch for hosts that aren't plugins ([094eb10])

### Bug Fixes

- **server:** An update that changes nothing sends no change ([8396c9c])
- **server:** A hibernation wake reads no rows and rewrites no unchanged snapshot ([24f8f83])

### Documentation

- **changelog:** Regenerate the root aggregate ([9dc4714])

## 2026-10-18

### Bug Fixes

- **core:** Plan typed columns for a schema with a root .meta({ id }) ([457ecba])

### Documentation

- **concepts:** Hibernation and resumption ([87647bb])
- **changelog:** Regenerate the root aggregate ([3136218])

## 2026-10-15

### Bug Fixes

- **client:** A second open of an open document waits for its own seed ([df908fa])

### Documentation

- **plan:** The cloudflare-workers map is complete — released ([4cbd550])
- **changelog:** Regenerate the root aggregate ([f2bd4c5])

## 2026-10-15

### Features

- **plugin-chat:** PresenceTimeoutMs accepts Infinity ([bcdb55b])
- **server:** Ready waits for the connections a transport resumes ([dc6989f])
- **examples:** Cloudflare example, a super-line node in a Durable Object ([c399848])
- **collections-crdt-cloudflare:** CRDT documents on Durable Object SQLite ([7515910])
- **collections-cloudflare:** Row collections on Durable Object SQLite ([6b1f3eb])
- **transport-cloudflare:** A Durable Object is a super-line node ([fc912e8])
- Resume a connection on a fresh server instance from its snapshot ([e37187c])
- **plugin-workflows:** Permanent-error short-circuit + LogTape engine bridge ([6f1774b])
- **plugin-workflows:** Harden the lifecycle projection ([aab7bd5])
- **plugin-workflows:** Scaffold the duroxide-backed workflow kit ([c1d75bf])

### Bug Fixes

- **plugin-auth:** Sessions and presence survive a hibernation wake ([1e75f64])
- **plugin-inspector:** Run the watcher keepalive only while watched ([86c77ad])
- **test:** Bind test servers to 127.0.0.1, the address their clients dial ([6727757])
- **test:** Vitest 4 renamed GlobalSetupContext to TestProject ([2d25402])

### Refactor

- **collections-sqlite:** Extract the engine-free SQL layer to src/sql.ts ([e13ddbe])

### Testing

- Add the workers lane on @cloudflare/vitest-plugin ([3d84e7b])
- **plugin-workflows:** Spawn the crash worker as a node process so SIGKILL reaches it ([9e65419])
- **plugin-workflows:** Postgres heavy-lane suite with real-process crash-resume ([61db09f])

### Chores

- **deps:** Vitest 4 ([10fdf03])

### CI

- **docs:** Build collections-crdt-memory before the docs site — the CRDT tutorial demo imports it ([5877bed])

### Documentation

- Teach hosting a node on Cloudflare Durable Objects ([a893f83])
- **plan:** Lock PLAN-cloudflare (ADR-0027/0028) ([ba15ec6])
- **plan:** Chart the cloudflare-workers wayfinder map ([ce22ae5])
- **plan:** Resolve tests-lane ticket — the pg_durable impl map is COMPLETE ([ff2464f])
- **plan:** Resolve finish-surface ticket on the pg_durable impl map ([1c8714b])
- **plan:** Resolve projection-hardening + retry-parity tickets on the pg_durable impl map ([bf49a2b])
- **plan:** Resolve package-identity + scaffold tickets on the pg_durable impl map ([3a171c4])
- **plan:** Pg_durable integration wayfinder maps + report, chartr tracker doc ([cd98527])
- **how-to:** Run pg_durable beside super-line — coexistence + Electric shape recipe ([53a4375])
- **tutorials:** Rebuild the learning path — 7 steps, each opening with a live in-page demo ([de116d3])
- **changelog:** Regenerate the root aggregate ([092ae46])

## 2026-07-30

### Features

- **react,plugin-auth:** StrictMode is supported — useSuperLineClient + committed-effect auth provider ([d56c759])
- **plugin-chat:** Module-level react binding + auto-building ChatProvider ([52c9736])
- **plugin-auth:** React half feeds the shared binding — Register and re-exports removed ([d598faa])
- **client:** One-shot CollectionHandle.query() — snapshot without a lasting subscription ([9ec3171])
- **react:** Hook upgrades — useLiveQuery, lazy useDoc ids, readiness/error/handles, unified useRequest ([d618e52])
- **react:** Registered module-level binding — Register, SuperLineProvider, module-level hooks ([1d2ee85])

### Refactor

- **examples:** App-scale examples on the registered binding — workarounds deleted, live bug fixed ([7a6e290])
- **examples:** Factory examples on the upgraded hooks — StrictMode on everywhere ([8002148])

### Documentation

- The teaching surface teaches one registered React binding ([45187f4])
- **plans:** Lock PLAN-react-dx and record ADR-0026 (one registered React binding) ([d32ec24])
- **changelog:** Regenerate the root aggregate ([b8dd54f])

## 2026-07-30

### Features

- **server:** Tell callers when a declared interest is live ([87e9d7e])

### Refactor

- **react-chat-transports:** Open the document through useDoc ([b2f268b])

### Testing

- **server:** Wait for BOTH nodes before asserting a gossiped presence view ([e03e746])
- One polling wait with backoff, and teardown that cannot hang ([e86664a])

### Documentation

- Document readiness, and what the flakiness investigation actually found ([36c809e])
- **collections:** Compare the backends so one can actually be chosen ([12b7c73])
- **changelog:** Regenerate the root aggregate ([6eb8e2e])

## 2026-07-29

### Features

- **react-chat-transports:** A collaborative document beside every channel ([f24a2f3])
- **server:** Pass a validator only when the collection wants one ([c92f454])
- **react:** Expose the native document handle from useDoc ([c70408c])
- **client:** Expose the engine's native document handle ([33f77b5])
- **collections-crdt-memory:** Push local changes and hand out the Yjs document ([2bb38e1])
- **core:** Let a collection opt out of ingress validation, and expose the engine's document ([c07b72b])

### Performance

- **collections-crdt-pglite:** Skip the fold when there is nothing to validate ([628eb75])

### Chores

- Add the tiptap and chrome-extensions agent skills ([6d201de])

### Documentation

- Record native roots and the per-collection validation toggle (ADR-0025) ([4e6de55])
- **changelog:** Regenerate the root aggregate ([83a4b8a])

## 2026-07-29

### Features

- **traffic-lab:** The adapter × inspector matrix (phases 4-5) ([fd1a2bb])
- **traffic-lab:** Classify, report, and diff against a baseline (phase 3) ([15318ac])
- **traffic-lab:** The phased traffic zoo (phase 2) ([b3f3e3a])
- **traffic-lab:** Tap all four planes (phase 1) ([6e0763a])
- **traffic-lab:** Scaffold the multi-container lab (phase 0) ([a4fb22d])

### Bug Fixes

- **plugin-inspector:** Publish the feed only while something is watching ([29bf66f])
- **transport-websocket:** Announce a close when the socket only reports an error ([42a9273])

### Performance

- **server:** Deliver a targeted send locally instead of across the cluster ([74f8acb])

### Testing

- **transport-websocket:** Type the scripted socket against the option type ([d26d734])

### Documentation

- **plans:** Record what the traffic lab measured ([2426a8f])
- **plans:** Design the traffic lab and name what it measures ([24e5075])
- **changelog:** Regenerate the root aggregate ([6dfaf9f])

## 2026-07-29

### Bug Fixes

- **plugin-auth:** Write presence once per session change, not twice ([37ff0bb])

### Documentation

- **changelog:** Regenerate the root aggregate ([6ada378])

## 2026-07-29

### Bug Fixes

- **devtools-extension:** Say "1 row", in the one place that spells it ([42affa9])
- **control-center:** Render the Queues nav entry once ([ad3ea2d])

### CI

- **devtools-extension:** Stop re-running the suite in the release job ([140ee9c])

### Documentation

- Show the DevTools panel instead of describing it ([f58585f])

## 2026-07-28

### Features

- **devtools-extension:** Ship the panel as a downloadable release zip ([90d2a84])

### Documentation

- Lead with the release download for the DevTools panel ([8be34a2])
- **context:** Record the client-side tap and the release-commit rules ([c763eee])
- **changelog:** Refresh the root aggregate for the DevTools release ([496270c])

## 2026-07-28

### Features

- **example:** Opt react-chat-transports into the devtools plugin ([5777f07])
- **devtools-extension:** A Chrome DevTools panel for one tab's client ([3d40578])
- **plugin-devtools:** Buffer a client's own frames for the DevTools panel ([ad190fa])
- **client:** Instrument the client-side tap and give plugins a setup hook ([27beebb])
- **core:** Give the client its own tap vocabulary and share safeSnapshot ([16ebdb8])

### Refactor

- **plugin-inspector:** Take safeSnapshot from core ([16d6d38])

### Documentation

- Say how to get the DevTools panel ([e3f76b2])
- Record ADR-0024 and document the client DevTools panel ([a346b7b])
- **changelog:** Refresh the root aggregate for the plugin-queue 0.2.0 release ([1417c5d])

## 2026-07-28

### Features

- **plugin-queue:** Bind a queue's worker after construction ([2fcb4ce])

### Documentation

- Record ADR-0023 and describe binding a worker where it lives ([ae7aff6])
- **changelog:** Refresh the root aggregate for the inspector-auth release ([9bfcb10])

## 2026-07-28

### Features

- **control-center:** Credentials, and a terminal unauthorized state ([6faf64d])
- **plugin-inspector:** Lock the Control Center channel behind a credential ([761f1e0])
- A plugin connection class authorizes its own admission ([9e15eb4])

### Documentation

- Record ADR-0022 and stop calling the inspector channel safe-by-omission ([caf10ca])
- **changelog:** Refresh the root aggregate for the 0.17 release ([fa9c4ed])

## 2026-07-28

### Features

- **control-center:** A Queues view over a live collection subscription ([19cf094])
- Add queues explorer to control-center ([05ab6b6])
- Add clustered queue plugin and dashboard example ([e00dc23])

### Bug Fixes

- Fix docs build script ([f6f18fc])
- **collections-pglite:** Refuse a self store that can never emit a change ([460588f])
- **docs:** Extract the plugin-queue API reference ([ef0dc28])

### Chores

- Fix couple of lint errors ([6ce6478])
- Add logtape skill ([7fa84d7])

### Documentation

- Index the design plans and record the citation rule ([7648ee5])
- Stop citing internal design docs from published material ([4f7f7d7])
- Move design plans out of the repo root ([9e2d9d1])
- Land the queue plugin on the pages that enumerate the system ([e44cbf7])
- Document queue plugin ([51b45ba])
- **changelog:** Refresh the root aggregate for the 0.16 release ([31a13b5])

## 2026-07-27

### Bug Fixes

- **core:** Derive column layout from Standard JSON Schema, not bundled zod classes ([02d182f])
- **docs:** Build @super-line/react before plugin-auth in docs:packages ([db3dac6])

### Refactor

- Use zod 4's namespace import form everywhere ([faebe1c])

### Documentation

- Add the plugin-auth 0.8 React migration guide ([4512854])

## 2026-07-25

### Features

- **plugin-auth,react:** Auth owns the client — reauthenticate() + one merged React binding ([de2b59d])

### Refactor

- **examples:** Migrate the three auth examples onto SuperLineAuthProvider ([62c73cd])

### Testing

- **server:** Raise broker-integration waitFor budgets from 5s to 10s ([0cf6438])

### Documentation

- **skills:** Update the published agent guide for the merged auth binding ([8a05b07])
- Record ADR-0020 and rewrite the auth guides onto the merged binding ([29e14ee])

## 2026-07-25

### Features

- **control-center:** Critique fixes — failure visibility, empty state, keyboard/a11y, one-accent color ([8fd628a])
- **control-center:** Topology graph polish + node interactivity ([87b4881])

### Bug Fixes

- **control-center:** De-strobe disconnect, pull cyan back to one accent, un-trap detail panel ([1448708])

### Documentation

- **adr:** Consolidated snapshot + retroactive ADR-0019 + cross-link repairs ([8870043])
- **claude-md:** De-stale the repo guide against the chat/auth/logging work ([1be3fa0])
- **skill:** Refresh the distributed agent guide for the auth/logging release ([744be4d])
- **changelog:** Refresh the root aggregate for the auth + LogTape release ([66d40fe])

## 2026-07-24

### Features

- **plugin-auth:** ResolveToken + AuthState.error ([3f8a129])
- **plugin-auth:** TokenParam + rejectUnauthenticated ([28b9798])
- **plugin-auth:** Retire client-side token minting ([ae2f7d2])
- **adapter-libp2p:** LogTape diagnostics for the gossipsub mesh ([38f7f14])
- **logging:** Surface swallowed auth throws + clarify the nodeKey requirement ([0120e54])
- **logging:** Adopt LogTape for structured internal diagnostics (ADR-0018) ([6e4b841])
- **plugin-auth:** Server-side hooks around authenticate + the imperative kit ([4763c80])

### Bug Fixes

- **docs:** Boot the landing chat demo — declare the userPresence collection ([235c228])

### Refactor

- **example/transports:** Drive JwtSession through resolveToken ([3d1af7b])

### Documentation

- **auth:** Make plugin-auth a first-class Authentication section ([3d9c1a7])
- **auth:** Add sealed-token tutorial and lifecycle explanation ([abb0897])
- **changelog:** Refresh the root aggregate for collections-pglite 0.3.1 ([8c89d2f])

## 2026-07-23

### Bug Fixes

- **collections-pglite:** Alias camelCase primary key in the live.changes feed ([2348bd0])

### Documentation

- **changelog:** Refresh the root aggregate for the peer-dependency release ([2ea57ef])

## 2026-07-23

### Bug Fixes

- **deps:** Internal packages peer on their siblings instead of depending on them ([00375f6])

### Chores

- Add VS Code debug configs for tsx examples ([0293788])

### Documentation

- **changelog:** Refresh the root aggregate and the per-package backlog ([1b17da1])

## 2026-07-23

### Features

- **control-center:** Join plugin-auth identity onto connections ([5e1621e])
- **control-center:** Surface plugins as a first-class dimension ([dc7fe3a])
- **core:** Report plugin provenance on getContract (ADR-0016) ([fd6270e])
- **auth:** Split bearer assertions into signed and sealed ([785a839])
- **example:** Demonstrate JWT auth and getToken ([73ba14b])

### Refactor

- **example:** Port react-chat-transports to plugin-auth + plugin-chat ([afea616])

### Documentation

- Cover plugin provenance and the Control Center identity lens ([3cf1cb5])

## 2026-07-22

### Features

- **auth:** Add connection sessions and member presence ([1dcad5f])

### Bug Fixes

- **example:** Resolve websocket transport source ([2a15093])

### Documentation

- Plan auth connection sessions and presence ([2ccaaeb])

## 2026-07-21

### Features

- **plugin-chat:** Publish the resource access resolvers on chatKit ([466812e])

## 2026-07-20

### Features

- **adapter-libp2p:** Add Kubernetes DNS discovery ([4ea1b83])
- **release:** Generate per-package changelogs from the commit history ([82a2232])

## 2026-07-20

### Bug Fixes

- **react:** Read collections/docs through useSyncExternalStore, guard stale responses ([fb68c72])
- **plugin-chat,control-center:** Reset history during render + keyboard-reachable rows ([4a02fae])
- **react,control-center,examples:** Render-purity + explicit button types ([a07e688])

## 2026-07-19

### Features

- **examples,plugin-chat:** Showcase 0.6.0 features in chat examples ([d8fe270])
- **plugin-chat:** 0.6.0 — the OMMA-findings train ([57238b6])

### Documentation

- **plugin-chat:** Add 0.5 migration guide ([8dc01bf])

## 2026-07-19

### Features

- **plugin-chat:** Adopt durable generic stream architecture ([dce8ec1])

### Documentation

- **plugin-chat:** Thin-glue tail — PLAN amendment + skill memory recipe ([a23227a])

## 2026-07-18

### Features

- **examples:** Chat-supervisor terminal cockpit — OpenTUI TUI + headless shell ([d6541b1])

### Refactor

- **plugin-chat:** MastraEngine is thin glue — drop maxSteps mirrors, memory via Agent defaultOptions ([33827ca])

### Chores

- **examples:** Retire store-sync-json — superseded by the CRDT-collections examples ([0148d3f])

### Documentation

- Repo-wide refresh — counts, ctx policies, env propagation, front door, positioning ([13dd524])
- **examples:** Chat-supervisor TUI demo recording — vhs tape + GIF hero ([4fa1c01])

## 2026-07-18

### Bug Fixes

- **collections-pglite:** Quote the Electric shape table param — camelCase collections 400'd at boot ([22a646f])

## 2026-07-18

### Features

- **examples:** Chat-supervisor — human + agent collaborate on channel resources ([8ea086b])

### Bug Fixes

- **deps:** Core (and client) become peerDependencies in plugin-inspector, plugin-auth, tanstack-db ([f2a5cd5])
- **docs:** Two broken links that failed the Deploy docs workflow ([d1fda1e])

### Chores

- Ignore .env at repo root ([1a00bb5])

### Documentation

- Brighten channel resources — Tutorial 6, examples catalog, skill/reference, reframed example ([2a6493f])

## 2026-07-17

### Features

- **plugin-chat:** Channel resources — kind registry, owned/linked lifecycle, acked writes, /ai tools, presence ([0f979e4])
- **core,server,client:** CRDT seams for channel resources — plugin CRDT policies + per-open origin ([b1a7445])

### Documentation

- **chat-resources:** PLAN + how-to guide + runnable example + README/skill tail ([c81b57e])

## 2026-07-17

### Features

- **collections-pglite:** Typed per-collection tables over N Electric shapes (Phase 2b) ([a2431d9])
- **collections-sqlite:** Typed per-collection tables (col_<name>) replace the generic row table ([eea2111])
- **core:** PlanColumns — Zod→column introspection for typed per-collection tables ([c042278])
- **examples:** Stream agent reasoning — extended thinking via Agent defaultOptions ([47a9d2d])
- **env:** Server-vended, client-visible per-connection state (ADR-0012) ([1e43152])
- **plugin-chat:** OnChatMessage bot loop + provisionChatBot (PLAN-chat-mastra Phase B) ([3e82f04])
- **plugin-chat:** /mastra subpath — mastraEngine wires plain Mastra Agents to streamed messages ([05373d3])
- **examples/chat-supervisor:** Channels sidebar — every channel a conversation ([87ca71a])
- **examples:** Chat-supervisor — Mastra supervisor/subagent on plugin-chat, no harness ([030cd7b])
- **examples/collections-chat:** Mobile-friendly layout ([b3e1cf2])
- **plugin-chat:** Streaming Phase 3 — pipeUIMessageStream + a live streaming agent ([f90400a])
- **plugin-chat:** Streaming Phase 2 — client writer + one assembled feed ([8bf554f])
- **plugin-chat:** Streaming messages Phase 1 — parts-as-rows server core ([7191ce8])
- **plugin-chat:** AI SDK agent toolset — /ai subpath (PLAN decision 17) ([89ca8f6])
- **plugin-chat:** Client/react halves + collections-chat rewrite with a live LLM agent (Phase 2) ([39beca1])
- **plugin-chat:** Chat backbone plugin — Phase 1 core (contract fragment + hookable server kit) ([52836b9])
- **plugin-auth:** Imperative users/apiKeys management + soft-delete (plugin-chat Phase 0) ([373130c])

### Bug Fixes

- **plugin-chat:** Review fixes — bot-name hijack, self-delegation, chain teardown ([611925d])
- **collections:** Close two subscribe-time delivery holes (deaf-UI race) ([8ce298b])
- **docs:** Also build plugin-auth before the docs build ([fb4ea2c])
- **docs:** Build collections-memory + plugin-chat before the docs build ([967b364])

### Refactor

- **examples:** Both bots onto the plugin-chat helpers; docs for /mastra + the bot loop ([3b8e3cf])

### Testing

- **collections-pglite:** Real-Electric integration harness for LWW rows (Phase 2a) ([d209f62])
- Move the in-process PGlite suite to the serial lane ([03cef1f])
- Two-lane suite — shared Docker brokers + fast/integration split ([8a76c39])

### Chores

- Server to 0.0.0.0 ([3e04cb3])
- Add LICENSE files to plugin-auth + plugin-chat for publish ([150a9ce])
- Ignore .agents folder ([198382e])

### Documentation

- Typed-table factory signatures across docs, skills, READMEs, CLAUDE.md ([5df22b4])
- **plugin-chat:** Split into core/streaming/bots guides + Tutorial 5 ([ce19886])
- **plan:** PLAN-chat-mastra status → BUILT ([3178bad])
- **home:** Make the chat showcase a real interactive in-browser instance ([1c1d4d4])
- **home:** Showcase the chat plugin with a live human + AI-agent demo ([a98db17])
- **plugins:** Document full authKit + chatKit method surfaces ([201a4be])
- **plugins:** Add plugin-auth README, expand plugin-chat README ([b48371a])
- **plugin-chat:** Document the /ai agent toolset ([baacde5])
- **plugin-chat:** Tutorial 4, close doc gaps, fix imperative-kit snippet ([f23ac20])

## 2026-07-16

### Bug Fixes

- **client:** Surface a settled subscription's re-subscribe failure ([2f19702])

### Refactor

- **core:** Discriminate CollectionStore on clustering (ADR-0009) ([bfda9f4])
- **server:** Lift the Collection runtime behind an interface ([729c2b6])
- **server:** Give node identity on the wire one home (Cluster) ([335cccc])

### Testing

- **crdt:** Pin removeAtPath's merge behaviour — and retract a false finding ([43770ea])
- **collections:** Specify the CollectionStore seam in tests, not prose ([c1cb594])
- **server:** Unit-test the Collection runtime through its seam ([2e20ca7])
- **server:** Characterize cross-node collection relay ([0c10ff6])

### Documentation

- **context:** Name Cluster, local delivery, and the relay-sync invariant ([d28ce56])

## 2026-07-13

### Security

- Surface collection/CRDT live-feed events; de-stale ai-canvas & CC READMEs ([203ea74])

### Features

- **control-center:** Filter collections by created/updated timestamps ([03aeaa9])
- **control-center:** Filter and sort the Collections view ([708c066])
- **control-center:** Show per-row created/updated in Collections view ([a982431])

## 2026-07-13

### Features

- **inspector:** Surface collection & CRDT frames in the Control Center live feed ([72a4767])

### Bug Fixes

- **docs:** Unify landing install commands ([9409c93])
- **docs:** Repair landing page funnel ([aa1dc6a])

### CI

- **docs:** Check links in built site ([18f663f])

### Documentation

- Add plugin catalog ([5d557a2])
- **diataxis:** Restructure guide into quadrants + flagship Collections ([036b4f7])

## 2026-07-09

### Features

- **collections:** CRDT self-clustering tier — collections-crdt-pglite (Phase 2) ([2f32b8c])
- **collections:** Reject→resync for CRDT documents (Phase 1.5) ([1695584])
- **collections:** CRDT documents as typed, validated collections (ADR-0007) ([a9c2eb6])

### Bug Fixes

- **examples:** Ai-canvas-pglite — tolerant CRDT schema fixes the sync-wedge ([a299d3f])
- **collections:** Reject→resync rebuilds the CRDT replica from authoritative state ([630ca22])
- **collections:** Guard the pglite op-log feed against partial-column re-sync rows ([d0acf92])

### Refactor

- **core:** Retire the store(n) API + delete the store packages (ADR-0007 Phase 3b) ([1693697])
- **examples:** Ai-canvas-pglite uses the libp2p adapter's mDNS discovery ([2f97f8b])
- **examples:** Delete the 4 LWW-store examples (superseded by collections) ([4705058])
- **examples:** Migrate CRDT-store examples to CRDT document collections ([a0c72ac])

### Documentation

- **skill:** Retire store, promote collections + add auth/plugins/composition ([26c2121])
- **adr:** ADR-0008 (validate the write, not the document) + compaction-safety rule ([ae85fbc])
- **skill:** CRDT document collections + purge deleted store-sync-libsql ([4efe219])
- Purge deleted store-sync-libsql from live docs ([136cea3])

## 2026-07-06

### Security

- **plugin-auth:** Guide + sidebar + CLAUDE.md architecture note ([a12db88])
- **examples:** Collections-chat — a Slack-like app on Collections ([ebecffd])
- **examples:** Collections — messages⊕users join over the TanStack DB adapter ([9f585c5])

### Features

- **examples:** Collections-chat — real auth via @super-line/plugin-auth ([96fa319])
- **plugin-auth:** React binding (/react) + displayName in the identity ([2f93561])
- **plugin-auth:** API keys, JWT, revoke-and-kick, password reset ([422ca01])
- **plugin-auth:** First-party authentication as a paired plugin ([2fe2df2])
- **core,server:** Contract-fragment plugins + plugin-contributed policies ([df7e72d])
- **collections:** Self-clustering pglite backend + prev-less delete routing ([e252c3b])
- **control-center:** Collections view — schema panel + row browser ([acd0203])
- **collections:** Inspector introspection surface (schema graph + row browsing) ([9651940])
- **collections:** Opt-in advisory foreign-key checks ([0624e77])
- **collections:** Durable SQLite backend with IR→SQL snapshot pushdown ([1c29230])
- **collections:** TanStack DB adapter + react useCollection ([c43c1ee])
- **collections:** Typed row collections — core IR, memory backend, server routing + policies, client primitive ([d6ac949])

### Bug Fixes

- **tanstack-db:** Guard the sync engine against cancellation before ready ([670c47b])

### Chores

- **collections:** Deprecate the LWW store-* family in favor of collections-* ([b137122])

### Documentation

- **collections:** Guide, skill, and positioning for typed collections ([d8cf0b5])
- **collections:** PLAN + ADR-0006 for typed row collections ([43b1740])

## 2026-07-04

### Features

- **examples:** Chat-moderation — authoring a paired plugin ([40b274f])

### Bug Fixes

- **server:** Distribute HandledKeys over the plugin tuple ([082e38b])

### Testing

- **core:** Add searchPrincipals to the InspectorContract surface assertion ([5fa7cbf])

## 2026-07-04

### Features

- **control-center:** Filter/sort/paginate the store view ([7687bda])
- **stores:** Filtered list(opts) + searchPrincipals across the 5 remaining backends ([e1ef160])
- **store-memory:** Filtered list(opts) + searchPrincipals + ACL index ([fce182e])
- **plugin-inspector:** Serve filtered listResources + searchPrincipals ([498a229])
- **core:** Reshape InspectorContract for filtered listResources + searchPrincipals ([517fe16])
- **server:** Forward list(opts)/searchPrincipals through ServerStoreHandle ([86da901])
- **core:** Reshape ServerStore.list(opts) + required searchPrincipals ([f87e55a])
- **server:** Expose room() on PluginContext ([873f4ba])
- **plugins:** Plugin system + inspector-as-plugin (ADR-0005) ([4d89b89])
- **adapter-libp2p:** One `discovery` knob + createRelayNode ([70ebdae])
- **control-center:** Brand lockup with status-EKG pulse mark ([5a10426])
- **control-center:** Export the live feed as JSON / JSONL / CSV ([b6fc329])
- **core:** DefineSurface + mergeSurfaces — contract composition over namespaces (ADR-0004) ([0af6f5d])
- **server:** Optional origin on ServerStoreHandle.write() ([5649ea7])

### Bug Fixes

- **store-pglite:** Swallow 42710 in the create-table-if-not-exists race ([540644a])

### Testing

- **store-sync-pglite:** E2e co-writer convergence over real Electric ([26bcbb1])

### Chores

- **store-pglite:** Release 0.1.1 ([c161fdb])
- **control-center:** Release 0.8.0 ([0604e8d])
- **core:** Release 0.9.0 ([94a5af2])
- **server:** Release 0.9.0 ([e7e845e])
- Impeccable skill update (v3.8.x detector + reference tweaks) ([12c9229])

### Documentation

- Document server-side store filtering + the Control Center Stores view ([2405edc])
- **plugins:** Building-plugins guide + inspector migration note ([528cabf])
- **plugins:** Guide, Control Center migration, inspector-as-plugin ([c34c0a3])
- Add plugin system plan ([3cdf9b8])
- **guide:** Composition — embedding a super-line library ([6494695])
- Critique-driven fixes — reference front door, brand cohesion, unpublish ADRs ([ecbdc45])
- **theme:** Adopt Ioskeley Mono as the code face ([2acb777])
- **guide:** Add dedicated store-sync-pglite guide page ([ac4714c])
- Adopt realtime-data-bus positioning; document stores, transports & deletion fan-out ([9d8f5d0])

## 2026-06-29

### Features

- **store-sync-pglite:** CRDT store over Postgres + Electric op-log ([ef0c922])
- **store-pglite:** Self-clustering store over Postgres + Electric ([8600432])
- **store:** @super-line/store-sync-libsql — durable CRDT store on libsql/Turso ([5b185a0])
- **store:** Cluster-wide deletion fan-out (sdel) across relay stores ([2c8a46f])
- **example:** Libp2p-nat — STUN for cross-NAT WebRTC + wss relay build option ([dc59b02])
- **example:** Libp2p-nat — chat servers behind NAT, browsers over WebRTC via a relay ([7930574])

### Refactor

- **example:** Store-pglite peers via mDNS, no hardcoded cluster size ([d48ff63])

### Documentation

- **plan:** Store-sync-libsql durable CRDT store + deletion fan-out ([c145fcc])

## 2026-06-26

### Features

- **example:** Launch the Control Center against advanced-chat-app ([955304c])
- **inspector:** Live-feed filters + size/latency magnitude bars ([b4211db])
- **inspector:** Live-feed columns via InspectorEnvelope ([5113c4a])
- **docs:** Live cross-node pub/sub showcase on the landing page ([174b22d])
- **control-center:** Inspect Store values + ai-canvas docker stack ([ad60902])
- **examples:** Ai-canvas — server-side LLM agent as a Store co-writer ([b40dbc6])
- **store:** Server-side reactive co-writer (ServerStore.open) + client delete(path) ([bda00a5])
- **store-sqlite:** Durable SQLite Store + advanced-chat-app example ([df8757a])
- **store-sync:** Document-mode passthrough via resolveOptions ([bad8f97])
- **examples:** Store-sync-json — collaborative JSON editor via visual-json ([3035786])
- **store-sync:** CRDT Store pair backed by super-store (slice 8) ([3dc4741])
- **react:** UseResource hook (slice 7) ([d2f0f12])
- **inspector,control-center:** Store.* events + Store live-feed filter (slice 6) ([3667353])
- **server:** Cross-node store relay + self passthrough (slice 5) ([5007dcf])
- **client:** Store wiring — stores option, client.store(name), reactive handle, reconnect (slice 4) ([213a131])
- **server:** Store wiring — stores option, srv.store(name), ACL, fan-out (slice 3) ([af2e178])
- **store-memory:** In-memory LWW Store pair (slice 2) ([e1dd5b6])
- **core,server:** Store seam interfaces + principal fallback (slice 1) ([7cba426])
- **docs:** Per-page markdown + llms.txt for AI agents ([81e13ff])
- **examples:** Add CRDT synced-state playgrounds (yjs + automerge) ([16dbae2])
- **control-center:** Attribute live-feed rows to their wire (Phase 3) ([2f8cb07])
- **control-center:** Surface transport as a first-class dimension (Phase 2) ([d2d17d1])
- **server:** Thread the client↔server transport onto ConnDescriptor (Phase 1) ([eaf6071])
- **examples:** Add react-chat-transports — a live transport dial (WS/HTTP/libp2p) ([d4d63e1])
- **transport-libp2p:** Add libp2p protocol-stream transport ([8a5bb47])
- **transport-http:** Add SSE + long-poll HTTP transport ([7e4e8f6])
- **transport:** Extract WebSocket behind a pluggable client↔server transport seam ([0111f06])
- **examples:** Add hono single-port HTTP + WebSocket demo ([be736d4])

### Bug Fixes

- **inspector:** Address review — stable feed keys, pause-gated sort ([8fd4cba])
- **docs:** Build workspace packages before the vitepress bundle ([df83db6])
- **server:** Make createSuperLineServer runnable in-browser ([ce2b3fc])
- **docs:** Serve from the super-line.dogar.biz custom domain ([130bd9a])
- **store-sync:** Server co-write MERGES top-level keys (not full replace) ([1d713e9])
- **examples:** Migrate the hono demo to the pluggable-transport API ([3f9581c])

### Chores

- Summer cleaning ([8b31ea7])
- Bump versions for store-value inspection ([01b2d6c])
- Release store-sync v0.5.1 ([0d2236e])
- Bump all packages to 0.5.0 for release ([7b9d027])
- Release v0.4.0 ([e80b6d0])
- Update impeccable skills ([0295e19])
- Ignore impeccable folders ([247e778])
- Add impeccable skill ([eca1822])

### CI

- **docs:** Trigger the deploy on root manifest changes ([8c25e15])

### Documentation

- **store:** Document the server-side reactive co-writer + client delete(path) ([80eb9bb])
- Teach store-sync as a first-class CRDT Store; improve the store section ([0e062c9])
- **store:** Record as-built deviations (store(name) method, store-sync package) ([af2b47b])
- **store:** Guide, permissioned-doc example, README + sidebar (slice 9) ([7c47ac1])
- **store:** Design — CONTEXT glossary, ADR-0002/0003, PLAN-store.md ([2744b20])
- **guide:** Make getting-started a complete, runnable quickstart ([e4a4ae8])
- **context:** Promote Store/Resource as the persisted-state primitive ([2bd04a7])
- Document the CRDT synced-state pattern + examples ([5d1f9f4])
- Split adapters into their own guide section, mirroring transports ([60626a7])
- Showcase pluggable transports on the landing page ([1330a06])
- Make transports a top-level pillar + add the 'any wire' showcase example ([9f00387])
- Migrate guides, READMEs, and skills to the pluggable-transport API ([1777e73])

## 2026-06-22

### Features

- **adapter-rabbitmq:** Gossip-replicated presence directory (slice 4) ([273afb2])
- **adapter-rabbitmq:** Broker-routed fan-out skeleton + reviewed plan (slice 1) ([5c5e8f0])
- **examples,docs:** Scaling-zeromq + react-chat-cluster-zeromq + docs (slice 6) ([f118277])
- **adapter-zeromq:** Gossip presence directory (slice 3) ([8c19407])
- **adapter-zeromq:** Proxy mode, forwarder + bin, BYO sockets (slice 2) ([47705d8])
- **adapter-zeromq:** Brokerless mesh adapter core (slice 1) ([dd22ce0])
- **adapter-libp2p:** Node ownership, identity & transport config (slice 5) ([1b8fc36])
- **adapter-libp2p:** Gossip-replicated presence directory (slice 3) ([a8d2ab1])
- **adapter-libp2p:** Core gossipsub fan-out on one shared topic (slice 1) ([1280d2a])
- **docs:** Redesign home — cyan brand theme + data-bus positioning ([9c58f20])
- **control-center:** Filter + pause controls on the live feed (T3.4) ([ea7751b])
- **control-center:** Render message traffic in the live feed (T3.3) ([09fc087])
- **inspector:** Tap message traffic to the inspector (T3.1, T3.2) ([2708bc6])
- **control-center:** Resources page linking docs/landing/repo (T5) ([4c8a42f])
- **control-center:** Move the connection into a Settings page (T4) ([6900cc2])
- **control-center:** Copy button on JSON blocks (T1.5) ([a234803])
- **control-center:** Humanize timestamps in the table + conn drawer (T1.4) ([75ea696])
- **control-center:** Resolve connection names in the live feed (T1.3) ([61fad70])
- **control-center:** Label nodes by friendly name (T1.2) ([e427125])
- **inspector:** Friendly nodeName option surfaced through topology (T1.1) ([d2a6805])
- **control-center:** Bin redirects bare root to the --url endpoint ([c337a80])
- **examples:** Add react-chat-cluster — chat across two servers ([e494585])
- **server:** Remove serverToServer — the cluster bus subsumes it ([c9772c7])
- **server:** Cluster event bus — server.publish/subscribe with local echo ([3eb6a0d])
- **control-center:** Npx bin + docs + publish prep (control-center slice 9) ([0e4115c])
- **control-center:** Connections table + ctx drawer, contract explorer, live feed (control-center slice 8) ([0c82317])
- **control-center:** Topology graph — React Flow hub-and-spoke (control-center slice 7) ([bc69172])
- **control-center:** SPA scaffold + typed inspector client (control-center slice 6) ([268df6b])
- **server:** Inspector live events topic — cross-node fan-out (control-center slice 5) ([b00c251])
- **server:** Inspector getConn — safe node-local ctx/data snapshot + redact (control-center slice 4) ([48c5f8a])
- **server:** Inspector getContract — structure + best-effort JSON Schema (control-center slice 3) ([9258e55])
- **server:** Inspector WS channel — auth short-circuit + read-only introspection (control-center slice 2) ([da6cf30])
- **core:** InspectorContract + contract classifier (control-center slice 1) ([ab9a787])

### Bug Fixes

- Reconcile the inspector with serverToServer removal ([f92b456])

### Refactor

- Apply SuperLine rename to the rabbitmq adapter ([f51b122])
- Apply SuperLine rename to the zeromq adapter ([1fa271e])
- Rename Socket* API to SuperLine* brand language ([a2da0ad])

### Testing

- **adapter-rabbitmq:** Cluster-wide inspector events (slice 5) ([cceda5e])
- **adapter-rabbitmq:** Targeted send + cluster event bus cross-process (slice 3) ([69b4304])
- **adapter-rabbitmq:** Reconnect resilience — bindings replay after broker restart (slice 2) ([b49fac4])
- **adapter-zeromq:** Reconnect/self-heal + proxy integration + stable suite (slice 5) ([60597af])
- **server:** Zeromq cross-node parity suite through the full server (slice 4) ([847e539])
- **adapter-libp2p:** Presence liveness, queries + clearNode through the server (slice 4) ([d02285d])
- **adapter-libp2p:** All channel types cross-node over memory transport (slice 2) ([6f1593e])
- **inspector:** Cross-node message events over Redis + docs (T3.5) ([e68a5b7])
- **server:** Redis cross-node coverage for the cluster bus ([01170aa])

### Chores

- Remove plan.md ([9d12180])
- Drop throwaway cc-seed.mts that slipped into T3.1 ([d7b57ea])

### Documentation

- Add root CLAUDE.md with commands, layout, and gotchas ([d6c646c])
- **adapter-rabbitmq:** Examples + scaling guide + typedoc (slice 6) ([9d81e5c])
- **control-center:** Screenshot-driven guide walkthrough ([1c4a82e])
- **examples:** React-chat-cluster-libp2p — Redis-free React cluster over the libp2p adapter ([33a1aae])
- **adapter-libp2p:** Scaling-libp2p example, README, typedoc + guide (slice 6) ([df262ae])
- **examples:** Showcase the Control Center in react-chat-cluster ([866b63e])
- **examples:** Catalog react-chat-cluster ([3215231])
- Document the cluster event bus; remove serverToServer references ([78bf3bf])
- **examples:** Add event-bus (single process) + bus-cluster (Docker) demos ([d635d84])
- **examples:** Make scaling a real multi-node cluster (Docker Compose) ([017caa2])

## 2026-06-15

### Features

- Typed conn.data per-connection state (slice 8) ([f424b4e])
- **server:** Backpressure safeguard against slow consumers (slice 7) ([dccc5cc])
- Server→client request/response, cross-node (slice 6) ([926e753])
- **server:** Targeted cross-node send — toConn/toUser emit + kick (slice 5) ([79228bd])
- **adapter-redis:** Redis presence store with alive-TTL + graceful cleanup (slice 4) ([1041c1c])
- Presence registry + cluster introspection surface (slice 3) ([fa74a7d])
- **server:** Heartbeat with lastPong/lastPing liveness + opt-in reaping (slice 2) ([f6db155])
- **server:** Conn id/connectedAt + local introspection surface (slice 1) ([64815ec])

### Testing

- **server:** Redis coverage for targeted send + server→client req/res (slices 5/6) ([6d2a61d])

### Documentation

- **skill:** Codify best practices learned building the new features ([be24e05])
- **examples:** Presence + targeted send + server→client request demo ([d28d522])
- Introspection, presence & server→client req/res (slice 9) ([e64eb32])
- **guide:** Fix single-file install (degit can't fetch one file -> curl) ([88e6100])
- **readme:** Point "Use with your AI agent" at the install guide (slice 3) ([8f85c97])
- **guide:** "Use with your AI agent" install guide (slice 2) ([6d99d40])
- **skill:** Add generic AGENTS.md for non-Claude agents (slice 1) ([db1b4e1])
- **release:** Per-package READMEs + LICENSE files (slice 2) ([6db73c4])

## 2026-06-15

### Features

- **examples:** Port examples to the role + direction model (slice 8) ([1c3c5e5])
- **react:** Thread role through hooks (slice 7) ([aeaebef])
- **server:** ServerToServer inter-node messaging (slice 6) ([92fdcf9])
- **server,client:** Role-scoped contracts end-to-end (slices 2-5) ([a971e9b])
- **core:** Role + direction contract model ([cf20b3a])
- **brand:** Pulse-line logo (SVG) + cyan retheme ([914f140])
- @super-line/react hooks + runnable chat example ([0381267])
- Redis pub/sub adapter + cross-process testcontainers tests ([8e281d4])
- Client opt-in inbound validation (drift detection) ([ad69f2f])
- Flat middleware chain + onError hook ([5848144])
- Client auto-reconnect, re-subscribe, in-flight reject, queue flush ([7eec1cf])
- Adapter seam + cross-node fan-out; unify rooms/topics on channels ([c35829b])
- Topics pub/sub (server-only publish, authorize-on-subscribe) ([a281a02])
- Rooms + server-pushed events ([05072c9])
- Auth reject at upgrade + test harness; fix client thenable footgun ([ffc549c])

### Chores

- Add repository/homepage/bugs metadata (origin known) ([fef6c22])
- Scaffold pnpm workspace + req/res vertical slice ([3513dc8])

### CI

- **docs:** GitHub Pages deploy workflow (slice 7) ([150b653])

### Documentation

- Cross-link the agent skill to the docs site (slice 8) ([ae4c82b])
- **readme:** Slim to a landing page that links into the site (slice 6) ([3da7890])
- **site:** Examples pages + home polish (slice 5) ([445de07])
- **guide:** Write the guide pages (slice 4) ([4607414])
- **tsdoc:** Document the public API for the generated reference (slice 3) ([36536a8])
- **site:** Generate API reference from source via TypeDoc (slice 2) ([f5683ee])
- **site:** Scaffold VitePress docs site (slice 1) ([2927a47])
- **readme:** Role + direction model (slice 10) ([f5bf889])
- **skill:** Rewrite agent skill for the role + direction model (slice 9) ([b7284c1])
- **skill:** Add super-line agent skill (usage + best practices + testing) ([f4a4cd9])
- README overhaul (hero, TOC, guides, comparison) + MIT LICENSE + package metadata ([d3bb349])
- **assets:** Chat/join/annotated screenshots (cyan mockups, headless-Chrome rendered) ([0ee243e])
- **examples:** Add scaling (multi-node + Redis) and auth (token) examples ([0f7aebb])
- React chat example app + README quickstart ([0d1a70d])


