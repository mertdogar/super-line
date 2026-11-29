---
id: T13
title: Close out: README, CLAUDE.md, full checks
labels: [wayfinder:task]
status: closed
closed: 2026-11-29
assignee: opus subagent 2026-11-29 (T13)
blocked-by: [T12]
---

## Question

Write the package README (what it is, wiring, the game definition, limits and what is not in the first version — citing no plan or decision record), add the package and the example to CLAUDE.md's layout and architecture notes, bring the plan's "As built" section up to date, and run everything: `pnpm typecheck`, `pnpm lint`, `pnpm test` (all three lanes), `pnpm build`. Write down what the example showed about the API that should change before graduation.

Then ask the user whether to commit.

## Done when

All checks are green, the README matches the code, and the graduation notes are in the map's fog.

## Resolution

**Closed 2026-11-29.** All checks green on Node 24.18.0 from the root: `pnpm typecheck` exit 0; `pnpm lint` 0 warnings,
0 errors (596 files); `pnpm build` exit 0 (includes the docs site build, 34 typedoc warnings, 0 errors); `pnpm test:fast`
106 files / 1133 tests; `pnpm test:workers` 10 / 108; `pnpm test:integration` 34 files / 172 passed, 6 skipped (Docker
up); `node scripts/check-manifest.mjs` clean (29 published manifests); `examples/game-arena` `pnpm typecheck` exit 0.

Written: `packages/plugin-multiplayer/README.md` (every snippet compiled against the real exports in a throwaway
harness, then removed; cites no internal doc); CLAUDE.md Layout entries, the multiplayer architecture paragraph and a
Node 24 gotcha (`better-sqlite3` is built for ABI 137; Node 26 fails to load it — verified); the plan's status line,
"As built → T12" and a closing summary. Review fix: the example README no longer states as fact that a ticking world
stays in memory on Cloudflare (only observed under `wrangler dev`).

Formatter: no oxfmt config in the repo (only `.reference/tiptap/.oxfmtrc.json`, a vendored reference), no `format`
script, oxfmt is not a dependency; `npx oxfmt@0.80.0 --list-different` flags every source file of core (17/17), server
(10/10), plugin-peer (3/3), plugin-queue (1/1) and plugin-multiplayer (7/7). CLAUDE.md says only "Lint/format is
oxlint/oxfmt". Nothing reformatted; the user decides.

Flagged, not changed: `docs/adr/README.md` §2 and ADR-0031 say a ticking world is kept from eviction by the clock ping,
which T11 found unsettled; `skills-lock.json` (v1→v2, 16 PlayCanvas skills added, chrome-extensions/tiptap re-hashed)
came from installing the PlayCanvas skills for this map; `.claude/skills/pg-durable-sql/` is not from this effort;
`.impeccable` directories under `.scratch/multiplayer-plugin/` (root, `tickets/`, `assets/proto-api/`) are not ours.
Graduation notes are in the final report to the lead (MAP.md not edited).
