// Contract tests: the app's agent-facing surface vs what hermes-tools reads.
// Counts and schema only — no URLs, titles or rows are printed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const APP_DIR = path.join(os.homedir(), 'AppData', 'Roaming', 'com.slaur.chromium-history-timeline');
const DB = path.join(APP_DIR, 'history_timeline.sqlite3');
const MANIFEST = path.join(APP_DIR, 'agent-status.json');
const READER = path.join(os.homedir(), 'hermes-tools', 'timeline.mjs');

let failures = 0;
const test = (name, fn) => {
  try { const d = fn(); console.log(`  PASS  ${name}${d ? ` — ${d}` : ''}`); }
  catch (e) { failures++; console.log(`  FAIL  ${name} — ${String(e.message).slice(0, 240)}`); }
};
const assert = (c, m) => { if (!c) throw new Error(m); };

function withDb(fn) {
  const copy = path.join(os.tmpdir(), `contract-${process.pid}-${Math.random().toString(36).slice(2, 7)}.sqlite3`);
  fs.copyFileSync(DB, copy);
  const extra = [];
  for (const s of ['-wal', '-shm']) {
    try { if (fs.statSync(DB + s).size > 0) { fs.copyFileSync(DB + s, copy + s); extra.push(copy + s); } } catch {}
  }
  const db = new DatabaseSync(copy);
  try { return fn(db); } finally {
    try { db.close(); } catch {}
    for (const f of [copy, ...extra]) { try { fs.rmSync(f, { force: true }); } catch {} }
  }
}

const reader = (...args) =>
  JSON.parse(execFileSync('node', [READER, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));

console.log('\n== Manifest ==');
const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));

test('manifest exists and is small enough to read cheaply', () => {
  const size = fs.statSync(MANIFEST).size;
  assert(size > 0 && size < 64 * 1024, `${size} bytes`);
  return `${size} bytes vs ${(fs.statSync(DB).size / 1048576).toFixed(0)} MB database`;
});

test('manifest declares its type and versions', () => {
  assert(manifest.type === 'chromium-history-timeline-agent-status', `type ${manifest.type}`);
  assert(Number.isInteger(manifest.schema_version), 'no schema_version');
  assert(Number.isInteger(manifest.read_contract_version), 'no read_contract_version');
  return `schema v${manifest.schema_version}, contract v${manifest.read_contract_version}`;
});

test('manifest reports staleness as at-write, not as a live number', () => {
  assert('stale_days_at_write' in manifest, 'missing stale_days_at_write');
  assert(!('stale_days' in manifest), 'exposes a stale_days that would age silently on disk');
  assert(manifest.last_import_at, 'no last_import_at to recompute from');
  return 'recomputable';
});

console.log('\n== Manifest vs the reader ==');
const status = reader('status');

test('the two visit counts are ordered and reconcile', () => {
  assert(manifest.visits <= manifest.visits_including_excluded,
    `active ${manifest.visits} exceeds total ${manifest.visits_including_excluded}`);
  if (manifest.excluded_sources === 0) {
    assert(manifest.visits === manifest.visits_including_excluded,
      'no source is excluded yet the counts differ');
  }
  return `${manifest.visits} active / ${manifest.visits_including_excluded} total, ${manifest.excluded_sources} excluded`;
});

test("reader status.visits reconciles with the manifest's raw count", () => {
  // timeline.mjs readMeta() counts `FROM visits` with no join to sources, so it
  // reports the RAW total — while its own summary/top filter excluded sources.
  // The manifest publishes both so this is reconcilable rather than a surprise.
  assert(status.visits === manifest.visits_including_excluded,
    `reader ${status.visits} vs manifest raw ${manifest.visits_including_excluded}`);
  return `${status.visits}`;
});

test('reader aggregates use the ACTIVE count, not the raw one', () => {
  const full = reader('summary', '--from', manifest.covers_from.slice(0, 10), '--to', manifest.covers_to.slice(0, 10));
  // visits + redacted + dropped should reconcile to rows_considered, and
  // rows_considered can never exceed the active total.
  assert(full.rows_considered <= manifest.visits,
    `aggregate considered ${full.rows_considered} rows, more than the ${manifest.visits} active visits`);
  return `${full.rows_considered} rows considered <= ${manifest.visits} active`;
});
test('reader and manifest agree on pages', () => {
  assert(status.pages === manifest.pages, `reader ${status.pages} vs manifest ${manifest.pages}`);
  return `${status.pages}`;
});
test('reader and manifest agree on the covered window', () => {
  assert(status.covers_from === manifest.covers_from, `from: ${status.covers_from} vs ${manifest.covers_from}`);
  assert(status.covers_to === manifest.covers_to, `to: ${status.covers_to} vs ${manifest.covers_to}`);
  return `${manifest.covers_from} -> ${manifest.covers_to}`;
});
test('reader and manifest agree on the curated layer', () => {
  const a = status.curated, b = manifest.curated;
  assert(a.pinned === b.pinned && a.tagged === b.tagged && a.noted === b.noted,
    `${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
  return `pinned ${b.pinned}, tagged ${b.tagged}, noted ${b.noted}`;
});
test('reader and manifest agree on sources', () => {
  assert(status.sources.length === manifest.sources.length, 'different source counts');
  for (const s of status.sources) {
    const m = manifest.sources.find((x) => x.browser === s.browser && x.profile === s.profile);
    assert(m, `manifest is missing ${s.browser}/${s.profile}`);
    assert(!!m.excluded === !!s.excluded, `${s.browser}: excluded differs`);
    assert(m.last_import_at === s.last_import_at, `${s.browser}: last_import_at differs`);
  }
  return status.sources.map((s) => `${s.browser}/${s.profile}`).join(', ');
});

console.log('\n== Views ==');
const EXPECTED = {
  agent_visits: ['visit_id', 'visit_time_ms', 'transition_code', 'page_id', 'source_id', 'url', 'domain', 'browser'],
  agent_pages: ['page_id', 'url', 'title', 'domain', 'first_visit_ms', 'last_visit_ms', 'visit_count', 'pinned', 'tags_json', 'note'],
  agent_sources: ['source_id', 'browser', 'profile_name', 'excluded', 'last_import_at'],
};

withDb((db) => {
  for (const [view, cols] of Object.entries(EXPECTED)) {
    test(`${view} exists with its declared columns`, () => {
      const actual = db.prepare(`SELECT * FROM ${view} LIMIT 0`).columns().map((c) => c.name);
      assert(JSON.stringify(actual) === JSON.stringify(cols),
        `columns drifted:\n  expected ${cols.join(',')}\n  actual   ${actual.join(',')}`);
      return `${cols.length} columns`;
    });
  }

  test('app_meta versions match the manifest', () => {
    const rows = Object.fromEntries(db.prepare('SELECT key, value FROM app_meta').all().map((r) => [r.key, r.value]));
    assert(Number(rows.schema_version) === manifest.schema_version, 'schema_version differs from manifest');
    assert(Number(rows.read_contract_version) === manifest.read_contract_version, 'read_contract_version differs');
    return `schema ${rows.schema_version}, contract ${rows.read_contract_version}, app ${rows.app_version}`;
  });

  test('agent_visits matches a hand-written excluded-source join', () => {
    const view = db.prepare('SELECT COUNT(*) AS n FROM agent_visits').get().n;
    const raw = db.prepare(`SELECT COUNT(*) AS n FROM visits v
      JOIN pages p ON p.id = v.page_id JOIN sources s ON s.id = v.source_id
      WHERE s.excluded = 0`).get().n;
    assert(view === raw, `view ${view} vs manual join ${raw}`);
    return `${view} visits`;
  });

  test('agent_visits count equals the manifest visit count', () => {
    const view = db.prepare('SELECT COUNT(*) AS n FROM agent_visits').get().n;
    assert(view === manifest.visits, `view ${view} vs manifest ${manifest.visits}`);
    return `${view}`;
  });

  test('agent_pages exposes the curated columns the reader needs', () => {
    const r = db.prepare(`SELECT
        SUM(pinned = 1) AS pinned,
        SUM(tags_json NOT IN ('', '[]')) AS tagged,
        SUM(note <> '') AS noted FROM agent_pages`).get();
    assert(Number(r.pinned) === manifest.curated.pinned, 'pinned differs from manifest');
    return `pinned ${r.pinned}, tagged ${r.tagged}, noted ${r.noted}`;
  });
});

console.log('\n== On-disk cost ==');
test('the write-ahead log is checkpointed, not left at high water', () => {
  const wal = fs.existsSync(DB + '-wal') ? fs.statSync(DB + '-wal').size : 0;
  const db = fs.statSync(DB).size;
  assert(wal < db * 0.10, `WAL is ${(wal / 1048576).toFixed(1)} MB beside a ${(db / 1048576).toFixed(0)} MB database`);
  return `${(wal / 1048576).toFixed(1)} MB WAL / ${(db / 1048576).toFixed(0)} MB database`;
});

console.log('\n== Reader commands still work end to end ==');
for (const [name, args] of [
  ['summary --days 30', ['summary', '--days', '30']],
  ['top --group domain', ['top', '--group', 'domain', '--limit', '5']],
  ['top --group project', ['top', '--group', 'project', '--limit', '5']],
  ['top --group month', ['top', '--group', 'month', '--limit', '12']],
  ['search', ['search', 'localhost', '--limit', '3']],
]) {
  test(`timeline.mjs ${name}`, () => {
    const out = reader(...args);
    assert(out.ok === true, `ok was ${out.ok}: ${out.reason || ''}`);
    assert(out.covers_to, 'output does not carry covers_to');
    const n = out.top?.length ?? out.results?.length ?? out.by_domain?.length ?? 0;
    assert(n > 0, 'returned nothing');
    return `${n} rows, window ends ${out.covers_to}`;
  });
}

test('aggregate output never leaks a URL', () => {
  const out = reader('summary', '--days', '30');
  const blob = JSON.stringify(out);
  assert(!/https?:\/\//.test(blob), 'a URL appeared in an aggregate');
  assert(!out.by_domain.some((d) => d.domain.includes('/')), 'a path appeared in by_domain');
  return `${out.by_domain.length} domains, no URLs`;
});

console.log(`\n===== contract: ${failures ? `${failures} FAILED` : 'all passed'} =====`);
process.exit(failures ? 1 : 0);
