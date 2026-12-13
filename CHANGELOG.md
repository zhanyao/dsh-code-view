# Changelog

All notable changes to dsh-code-view. Versions follow the package version in
`package.json`; a release is cut only when the maintainer bumps it and pushes a
tag (`.github/workflows/publish.yml`).

## 1.7.1 - 2026-12-13

### DSH 0.3 compatibility

- `engines.dsh` now accepts the 0.3 line (`>=0.2.2-rc.5 <0.4.0`), so DSH 0.3 stable is not refused while 0.2.2 remains supported.
- Theme tokens use the DSH 0.3 equivalents (`bg-base`, `border-l2`, `brand-primary`, `label-secondary`) with 0.2 fallbacks.
- Verified on DSH 0.3.0-rc.1: host row active, Code view active, settings section active, `code_*` tools and the native-tool guard working.

### Index footprint

- Content FTS is contentless: chunk text is no longer duplicated in the FTS content table.
- Documentation tokens use a contentless FTS index; `docs` no longer stores the token string.
- Identifier FTS is external content over `file_terms`; the identifier list is stored once.
- Annotation names and owner types are dictionary IDs (`annotation_names`, `owners`).
- Call member/name strings are dictionary IDs (`call_strings`).
- FTS `optimize` + `VACUUM` run for a full pass and automatically after 15 builds or 7 days; **More actions → Compact index** / `POST /code-view/index/compact` forces it now.
- Stale `.broken-*` index backups are pruned; WAL is checkpointed and capped after builds/reclaim.
- Schema 31; older layouts self-heal and force one full reparse. Sample backend: **280.8 MB → 101.3 MB** (~16 s from scratch).

## 1.7.0 - 2026-12-12

### Report

- Header chart button opens an **Agent report** popup: all agent tool calls (`pwsh`/`read`/`grep` included), success rate, duration, output tokens, `code_*` share, tool breakdown, project profile, recent calls, 7/30/90/all ranges, CSV export and clear.
- Token savings are estimated only for `code_*` calls; records live in `$DSH_HOME/code-view/report.db` (180-day retention), page-run panels are excluded.

### Visibility and packaging

- Code view registers before Trace (order 5) and declares the conversation/settings slot dependencies, so the tab survives narrow headers and restarts.
- Local package name aligns with the DSH loader id; the npm artifact keeps the scoped name via a rename + rebuild in the publish workflow.
- Client caches are recoverable; a bundled client id must equal the package name the module graph uses.

### Enforcement and write tools

- New `code_edit` / `code_write` tools write one indexed file, check mtime, and refresh the index.
- `enforceCodeFirst` (default on) blocks native `read` / `grep` / shell reads and indexed-file `edit` / `write` with a concrete replacement; shell for mvn/git/logs/binaries/non-indexed files stays allowed.
- The nudge is embedded in the tool result (shell discovery included) instead of a separate user message.

## 1.6.0 - 2026-12-11

### Reading and navigation

- Receiver inference for chained calls (`repo.find().bar()`), `var` initializers,
  explicit lambda parameters and generic collection lambdas.
- `new Foo(...)` jumps to constructors; `Foo::bar` / `this::bar` jumps to the
  method and is recorded as a `method-ref` call edge.
- Lazy `▸` expansion in the call hierarchy and type hierarchy panels.
- Outline filter box and sticky breadcrumbs.
- Preview tabs no longer replace an editing/dirty preview tab.

### Search

- Content index covers Java, Mapper XML, application config, Markdown and SQL.
- Middle substrings (e.g. `ectById`) use the plain `file_terms` LIKE candidates
  (~100 ms) instead of a full scan; no build-time trigram penalty.
- Results are ranked by file name/matches, paginate with **Load more**, and
  `code_search kind:"text"` accepts `offset` and returns `next`.
- `code_search` supports `symbolKind` filtering.

### Index and semantics

- Cross-file MyBatis `<include refid>` (same namespace or fully qualified).
- `Environment.getProperty("key")` readers are indexed as `getProperty`.
- Chunks for deleted config/Markdown/SQL files are pruned on the next build.
- `PRAGMA optimize` after a build; schema 26.
- Fresh build ~20 s for 8,109 files; index ~166 MB.

### Product polish

- UI tokens follow the DSH theme (`--dsw-alias-*`) with fallbacks; text glyphs
  replaced by SVG icons for search/settings.
- Native DSH Settings section **Code index settings** (same `settings.json` as
  the in-page gear panel).
- `code_verify` / `code_test` / `code_review` results render as tables/cards
  with clickable file:line rows; raw text is still one click away.
- About dialog with version/build and project links; Esc closes dialogs;
  dialogs expose `role="dialog"` / `aria-modal`.

### Tooling

- `npm run test:lint` (`node --check` for every source file).
- CI runs on ubuntu, windows and macOS with the lint gate.
- Security boundary documented in `docs/SECURITY.md`.

## 1.5.0

- Content search index, search history/filter/scope, config and Markdown
  indexing, preview tabs/peek/folding, constructor and method-reference
  navigation, test/source switch, call hierarchy, index compaction, npm and
  GitHub Packages publishing.