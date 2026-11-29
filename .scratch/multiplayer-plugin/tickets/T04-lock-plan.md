---
id: T04
title: Lock PLAN-plugin-multiplayer and the decision record
labels: [wayfinder:grilling]
status: closed
assignee: opus subagent 2026-11-28 (T04 draft)
closed: 2026-11-29
blocked-by: [T02,T03]
---

## Question

Turn the charting decisions, the approved API sketch and the netcode findings into `docs/plans/PLAN-plugin-multiplayer.md` and `docs/adr/0031-*.md`, and close whatever is still loose:

- the wire surface: request and event names, payloads, error codes for full / denied / not seated / rejected;
- the frame the server sends each send interval (state, tick, which commands it includes, clock stamp);
- seat lifecycle as a state table (seated · away · gone) including the wake case, where every surviving connection arrives through `onConnection` again;
- the saved row's shape and what is rebuilt from it on start;
- how one node hosts many worlds on Node while each Durable Object hosts one;
- what the plugin does when the host has no collections backend configured;
- the test list for each build ticket.

The decision record states the trade-off this effort made: games run as server-ticked worlds, kept awake by client traffic, with whole-state sends — and what was rejected (client-reported positions, adopting Tickflare, alarms).

HITL (`grilling` + `domain-modeling`). Update `CONTEXT.md` for any new term.

## Done when

The plan and the decision record are written and the user has confirmed them.

## Resolution

**Locked 2026-11-29**, confirmed by the user. `docs/plans/PLAN-plugin-multiplayer.md` (with a test list per build ticket) and `docs/adr/0031-games-run-as-server-ticked-worlds-owned-by-one-node.md` (Accepted, indexed). Glossary gained World definition, Command, Tick (and send rate).

All eleven open points took the recommendation ([list](../assets/plan-open-points.md)): ping every 5 s only while seated in a ticking world; Tickflare's clock and interpolator are ported with its MIT notice; no collections backend → refuse to start; a replaced connection loses its seat and stays open; a save over 2 MB fails loudly; one clock per world; seat grace is a per-definition setting (default 30 s, 0 allowed); state frames are validated on the client only under `validate: 'inbound'`; a saved state that no longer fits the schema refuses to load (`STATE_INVALID`); a world with no tick saves after every applied command; no server-side rate limiting. The plan's frame and ping fields follow the netcode research, not the sketch.
