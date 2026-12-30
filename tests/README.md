# Tests

Five suites. The Rust ones and `history.test.mjs` are self-contained; the three `.mjs` ones drive the **running
release build** over its CDP debug port and assert on what it actually renders, so they need
the app up and they read the real database.

## Run them

```bash
# 1. Pure logic — no app, no database.
cd src-tauri && cargo test
node --test tests/history.test.mjs     # from the project folder: dates, periods, paging

# 2. Start the app with a debug port, then find it.
td run chromium-history-timeline-tauri --no-focus-steal
#    the port is usually 9401; confirm with:
curl -s http://127.0.0.1:9401/json/list | grep title

# 3. The three live suites.
CDP_PORT=9401 node tests/ui-tests.mjs        # 36 behavioural assertions
CDP_PORT=9401 node tests/layout-tests.mjs    # 1120x680, 1280x800, 1440x900, 1920x1080
node tests/contract-tests.mjs                # app <-> hermes-tools/timeline.mjs
```

## What each covers

**`cargo test`** (22) — the pure functions where a silent error costs data. The important one
is `chrome_time_roundtrip_never_moves_the_floor_forward`: the incremental import converts a
stored unix-ms watermark back into Chromium microseconds to use as a query floor, and
microseconds are lost on the way in. A floor landing *earlier* re-reads a few rows the UNIQUE
constraint discards; a floor landing *later* silently skips real visits. Also asserts the
known `parent_domain_for` limitation (no public-suffix list, so `*.co.uk` collapses into one
bogus `co.uk` group) so it stays a decision rather than a surprise, and that
`read_browse_excludes` parses byte-identically to `readExcludes()` in
`hermes-tools/lib/browsing.mjs`.

**`ui-tests.mjs`** (36) — Sites filtering/sorting/grouping/limits, the window presets,
degenerate ranges (reversed, year 2099), that All, Year, Month, Week and Day each add up to every visit in the
database, that 2D and List page through every day whole, that no line of the All view runs through an item, that All goes into a month, a week and a day and stays while the other tabs keep their dates, span bars staying inside their tracks, 2D labels not
escaping the lane field at all three densities, every timeline mode, every tab, and a full
**curated-layer round trip**: pin + tag + note a page, confirm it reaches the Saved tab, the
Sites saved-only filter and the agent manifest, then undo it and confirm the layer is back to
0/0/0. That last one writes to the database and cleans up after itself.

**`layout-tests.mjs`** — every tab at the configured minimum window size (1120x680) and above,
asserting no page-level horizontal scroll and no element bleeding past the viewport, plus that
no `<select>` label in the dense Sites controls grid is truncated.

**`contract-tests.mjs`** — the agent-facing surface against the real reader: manifest vs
`timeline.mjs status` field by field, the three `agent_*` views' exact column lists (drift here
is what breaks a reader in another tree), `agent_visits` filtering excluded sources, the WAL
staying checkpointed, all five reader commands, and that no aggregate output leaks a URL.

**To exercise the exclusion path** — which is otherwise vacuous, because normally no source is
excluded — exclude one in the Sources tab, hit *Compact now* on the Agent tab, run the contract
suite, then re-include it. Verified 2026-08-01: `agent_visits` correctly drops to 94017 of
94098.

## Known gap

`timeline.mjs status` counts `FROM visits` with no join to `sources`, so its `visits` includes
excluded sources while its own `summary`/`top` exclude them. The manifest publishes both
(`visits`, `visits_including_excluded`, `excluded_sources`) so the two reconcile; the reader
itself is unchanged. See `hermes-kb/history-timeline.md`.
