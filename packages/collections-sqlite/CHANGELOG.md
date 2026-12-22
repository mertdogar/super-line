# Changelog

Generated from conventional commits by [git-cliff](https://git-cliff.org) —
run `pnpm changelog` rather than editing by hand.

## [collections-sqlite-v0.5.4] — 2026-12-22

### Bug Fixes

- **collections-sqlite,collections-cloudflare:** Find rows by key in a collection stored as one JSON column ([a63ec4b])

## [collections-sqlite-v0.5.3] — 2026-12-22

### Bug Fixes

- **collections-sqlite,collections-cloudflare:** Keep a long list of strings in SQL on a Durable Object ([5d5e2cc])

## [collections-sqlite-v0.5.2] — 2026-10-23

### Bug Fixes

- **collections-sqlite:** A new nullable JSON field backfills old rows with null ([9210f96])

## [collections-sqlite-v0.5.1] — 2026-10-22

### Bug Fixes

- **collections-sqlite:** A dot path through an array no longer drops matching rows ([344e41b])

## [collections-sqlite-v0.5.0] — 2026-10-22

### Features

- **collections-sqlite:** CountBy runs as one GROUP BY ([4942b28])
- **collections-sqlite:** Text order, text ranges, like, ilike and has run in SQL; count ([e96cbc7])

### Testing

- **core:** Every backend answers the query IR exactly as the evaluator does ([d213029])

### Documentation

- Has(), count and countBy, and what runs in SQL ([285c439])

## [collections-sqlite-v0.4.1] — 2026-10-15

### Refactor

- **collections-sqlite:** Extract the engine-free SQL layer to src/sql.ts ([e13ddbe])

## [collections-sqlite-v0.4.0] — 2026-07-28

### Features

- Add clustered queue plugin and dashboard example ([e00dc23])

### Bug Fixes

- **core:** Derive column layout from Standard JSON Schema, not bundled zod classes ([02d182f])

### Refactor

- Use zod 4's namespace import form everywhere ([faebe1c])

### Documentation

- Land the queue plugin on the pages that enumerate the system ([e44cbf7])

## [collections-sqlite-v0.3.0] — 2026-07-23

### Features

- **release:** Generate per-package changelogs from the commit history ([82a2232])

### Bug Fixes

- **deps:** Internal packages peer on their siblings instead of depending on them ([00375f6])

### Documentation

- **changelog:** Refresh the root aggregate and the per-package backlog ([1b17da1])
- Repo-wide refresh — counts, ctx policies, env propagation, front door, positioning ([13dd524])

## [collections-sqlite-v0.2.0] — 2026-07-17

### Features

- **collections-sqlite:** Typed per-collection tables (col_<name>) replace the generic row table ([eea2111])

## [collections-sqlite-v0.1.2] — 2026-07-16

### Refactor

- **core:** Discriminate CollectionStore on clustering (ADR-0009) ([bfda9f4])

### Testing

- **collections:** Specify the CollectionStore seam in tests, not prose ([c1cb594])

## [collections-sqlite-v0.1.1] — 2026-07-13

### Features

- **control-center:** Show per-row created/updated in Collections view ([a982431])
- **collections:** Durable SQLite backend with IR→SQL snapshot pushdown ([1c29230])


