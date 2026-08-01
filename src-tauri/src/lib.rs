use chrono::{DateTime, Datelike, Duration, Local, TimeZone, Timelike, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap},
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;
use url::Url;

const CHROME_EPOCH_TO_UNIX_MS: i64 = 11_644_473_600_000;
const SESSION_GAP_MS: i64 = 30 * 60 * 1000;

struct AppState {
    db: Mutex<Connection>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProfileCandidate {
    browser: String,
    profile_name: String,
    path: String,
    history_path: String,
    excluded: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SourceInfo {
    id: i64,
    browser: String,
    profile_name: String,
    profile_path: String,
    last_import_at: Option<String>,
    visit_count: i64,
    excluded: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportReport {
    source: SourceInfo,
    copied_from: String,
    total_seen: usize,
    inserted_visits: usize,
    skipped_duplicates: usize,
    checkpoint: Option<String>,
    manifest_path: Option<String>,
    /// True when only visits at or after the source's watermark were read.
    incremental: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct RefreshReport {
    sources_refreshed: usize,
    inserted_visits: usize,
    failures: Vec<String>,
    reports: Vec<ImportReport>,
    manifest_path: Option<String>,
}

/// What an out-of-process agent can and cannot see, read from the same switch
/// files the Hermes browsing layer uses.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentAccessInfo {
    manifest_path: String,
    manifest_written_at: Option<String>,
    db_path: String,
    db_bytes: u64,
    wal_bytes: u64,
    schema_version: i64,
    read_contract_version: i64,
    views: Vec<String>,
    exclude_file: String,
    exclude_file_exists: bool,
    excluded_domains: Vec<String>,
    matched_domains: i64,
    matched_visits: i64,
    optout: bool,
    paused: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct VisitItem {
    visit_id: i64,
    page_id: i64,
    source_id: i64,
    browser: String,
    profile_name: String,
    title: String,
    url: String,
    domain: String,
    visit_time_ms: i64,
    visit_time: String,
    day: String,
    session_key: String,
    pinned: bool,
    tags: Vec<String>,
    note: String,
    favicon: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct TimelineResponse {
    visits: Vec<VisitItem>,
    total: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PageDetail {
    page_id: i64,
    title: String,
    url: String,
    domain: String,
    visit_count: i64,
    first_visit_ms: Option<i64>,
    first_visit: Option<String>,
    last_visit_ms: Option<i64>,
    last_visit: Option<String>,
    source_count: i64,
    pinned: bool,
    tags: Vec<String>,
    note: String,
    nearby: Vec<VisitItem>,
    related: Vec<VisitItem>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SavedItem {
    page_id: i64,
    title: String,
    url: String,
    domain: String,
    pinned: bool,
    tags: Vec<String>,
    note: String,
    first_visit: Option<String>,
    last_visit: Option<String>,
    visit_count: i64,
    favicon: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SiteItem {
    domain: String,
    parent_domain: String,
    page_count: i64,
    visit_count: i64,
    first_visit_ms: Option<i64>,
    first_visit: Option<String>,
    last_visit_ms: Option<i64>,
    last_visit: Option<String>,
    saved_count: i64,
    source_count: i64,
    /// Distinct local calendar days this domain was visited on, inside the window.
    active_days: i64,
    browsers: Vec<String>,
    favicon: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct SitesInput {
    date_from: Option<String>,
    date_to: Option<String>,
}

/// Everything the Sites tab needs to state, in words, which slice of time its
/// numbers describe: the full extent of the database and the extent actually
/// covered by the requested window.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SitesCoverage {
    date_from: Option<String>,
    date_to: Option<String>,
    data_first_ms: Option<i64>,
    data_last_ms: Option<i64>,
    data_first: Option<String>,
    data_last: Option<String>,
    data_visits: i64,
    window_first_ms: Option<i64>,
    window_last_ms: Option<i64>,
    window_first: Option<String>,
    window_last: Option<String>,
    window_visits: i64,
    window_pages: i64,
    window_domains: i64,
    window_active_days: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SitesResponse {
    sites: Vec<SiteItem>,
    coverage: SitesCoverage,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SearchInput {
    query: Option<String>,
    date_from: Option<String>,
    date_to: Option<String>,
    saved_only: Option<bool>,
    limit: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PageMetaInput {
    page_id: i64,
    pinned: bool,
    tags: Vec<String>,
    note: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AppSummary {
    db_path: String,
    sources: Vec<SourceInfo>,
    importable_sources: usize,
    total_visits: i64,
    total_pages: i64,
    saved_count: i64,
    last_import_at: Option<String>,
    /// Days since the newest import. External readers must caveat every number
    /// out of this database by it, so the app shows it rather than hiding it.
    stale_days: Option<i64>,
    manifest_path: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AgentRequestInput {
    title: String,
    mode: String,
    purpose: String,
    suggested_paths: Vec<String>,
    access: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentRequest {
    id: i64,
    title: String,
    mode: String,
    purpose: String,
    suggested_paths: Vec<String>,
    access: String,
    status: String,
    selected_paths: Vec<String>,
    created_at: String,
    resolved_at: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LocalInterfaceInfo {
    db_path: String,
    export_dir: String,
    read_only_queries: Vec<String>,
    note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LlmDefaults {
    default_range_days: i64,
    max_matches: i64,
    saved_context_limit: i64,
    top_domains_limit: i64,
    peak_sensitivity: i64,
    detail_level: String,
    include_matches_by_default: bool,
    include_saved_context: bool,
    include_activity_patterns: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LlmDefaultsInput {
    default_range_days: Option<i64>,
    max_matches: Option<i64>,
    saved_context_limit: Option<i64>,
    top_domains_limit: Option<i64>,
    peak_sensitivity: Option<i64>,
    detail_level: Option<String>,
    include_matches_by_default: Option<bool>,
    include_saved_context: Option<bool>,
    include_activity_patterns: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LlmContextInput {
    query: Option<String>,
    date_from: Option<String>,
    date_to: Option<String>,
    limit: Option<i64>,
    include_matches: Option<bool>,
    detail_level: Option<String>,
}

fn db_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|error| format!("Failed to resolve app data directory: {error}"))?
        .join("history_timeline.sqlite3"))
}

fn export_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|error| format!("Failed to resolve app data directory: {error}"))?
        .join("exports"))
}

fn open_app_db(app: &AppHandle) -> Result<Connection, String> {
    let path = db_path(app)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("Failed to create app data directory: {error}"))?;
    }
    let conn = Connection::open(path).map_err(|error| format!("Failed to open database: {error}"))?;
    init_db(&conn)?;
    Ok(conn)
}

fn init_db(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        r#"
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;

        CREATE TABLE IF NOT EXISTS sources (
            id INTEGER PRIMARY KEY,
            browser TEXT NOT NULL,
            profile_name TEXT NOT NULL,
            profile_path TEXT NOT NULL UNIQUE,
            history_path TEXT NOT NULL,
            last_import_at TEXT,
            excluded INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS pages (
            id INTEGER PRIMARY KEY,
            url TEXT NOT NULL UNIQUE,
            normalized_url TEXT NOT NULL,
            title TEXT NOT NULL DEFAULT '',
            domain TEXT NOT NULL DEFAULT '',
            first_visit_ms INTEGER,
            last_visit_ms INTEGER,
            visit_count INTEGER NOT NULL DEFAULT 0,
            pinned INTEGER NOT NULL DEFAULT 0,
            tags_json TEXT NOT NULL DEFAULT '[]',
            note TEXT NOT NULL DEFAULT ''
        );

        CREATE TABLE IF NOT EXISTS visits (
            id INTEGER PRIMARY KEY,
            source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
            page_id INTEGER NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
            browser_visit_id INTEGER NOT NULL,
            visit_time_ms INTEGER NOT NULL,
            transition_code INTEGER,
            imported_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(source_id, browser_visit_id)
        );

        CREATE TABLE IF NOT EXISTS excluded_profiles (
            profile_path TEXT PRIMARY KEY,
            reason TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS agent_requests (
            id INTEGER PRIMARY KEY,
            title TEXT NOT NULL,
            mode TEXT NOT NULL,
            purpose TEXT NOT NULL,
            suggested_paths_json TEXT NOT NULL DEFAULT '[]',
            access TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'pending',
            selected_paths_json TEXT NOT NULL DEFAULT '[]',
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            resolved_at TEXT
        );

        CREATE TABLE IF NOT EXISTS favicons (
            domain TEXT PRIMARY KEY,
            page_url TEXT NOT NULL DEFAULT '',
            icon_url TEXT NOT NULL DEFAULT '',
            data_url TEXT NOT NULL,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS llm_interface_settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS app_meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_pages_search ON pages(title, url, domain);
        CREATE INDEX IF NOT EXISTS idx_pages_domain ON pages(domain);
        CREATE INDEX IF NOT EXISTS idx_visits_time ON visits(visit_time_ms DESC);
        CREATE INDEX IF NOT EXISTS idx_visits_page_time ON visits(page_id, visit_time_ms DESC);
        "#,
    )
    .map_err(|error| format!("Failed to initialize database: {error}"))?;
    init_agent_contract(conn)?;
    Ok(())
}

/// The version of the `agent_*` view shape below. Bump it only when a view's
/// COLUMNS change; adding a view is backward compatible and does not.
const READ_CONTRACT_VERSION: i64 = 1;
const SCHEMA_VERSION: i64 = 1;

/// A frozen read surface for out-of-process readers.
///
/// `hermes-tools/timeline.mjs` opens this database directly and joins the raw
/// `visits` / `pages` / `sources` tables. It lives in another tree with no
/// compile-time link to this one, so a column rename here breaks it silently and
/// nothing in this repo would fail to build. These views are the seam: readers
/// target them, this file is free to refactor the tables underneath, and only a
/// deliberate change to a view's columns is a breaking change.
///
/// Dropped and recreated on every start on purpose — `CREATE VIEW IF NOT EXISTS`
/// would leave an old definition in place after an upgrade, which is exactly the
/// silent drift this is meant to prevent.
fn init_agent_contract(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        r#"
        DROP VIEW IF EXISTS agent_sources;
        DROP VIEW IF EXISTS agent_pages;
        DROP VIEW IF EXISTS agent_visits;

        CREATE VIEW agent_sources AS
        SELECT s.id            AS source_id,
               s.browser       AS browser,
               s.profile_name  AS profile_name,
               s.excluded      AS excluded,
               s.last_import_at AS last_import_at
        FROM sources s;

        CREATE VIEW agent_pages AS
        SELECT p.id             AS page_id,
               p.url            AS url,
               p.title          AS title,
               p.domain         AS domain,
               p.first_visit_ms AS first_visit_ms,
               p.last_visit_ms  AS last_visit_ms,
               p.visit_count    AS visit_count,
               p.pinned         AS pinned,
               p.tags_json      AS tags_json,
               p.note           AS note
        FROM pages p;

        -- Excluded sources are filtered out here, so a reader cannot forget to.
        CREATE VIEW agent_visits AS
        SELECT v.id              AS visit_id,
               v.visit_time_ms   AS visit_time_ms,
               v.transition_code AS transition_code,
               v.page_id         AS page_id,
               v.source_id       AS source_id,
               p.url             AS url,
               p.domain          AS domain,
               s.browser         AS browser
        FROM visits v
        JOIN pages p ON p.id = v.page_id
        JOIN sources s ON s.id = v.source_id
        WHERE s.excluded = 0;
        "#,
    )
    .map_err(|error| format!("Failed to create agent read views: {error}"))?;

    for (key, value) in [
        ("schema_version", SCHEMA_VERSION.to_string()),
        ("read_contract_version", READ_CONTRACT_VERSION.to_string()),
        ("app_version", env!("CARGO_PKG_VERSION").to_string()),
    ] {
        conn.execute(
            "INSERT INTO app_meta (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )
        .map_err(|error| format!("Failed to record {key}: {error}"))?;
    }
    Ok(())
}

/// Fold the write-ahead log back into the database and truncate it to zero.
///
/// Measured 2026-08-01: a 75 MB database sitting beside a 67 MB `-wal`, because
/// this app holds one connection open for its whole lifetime and a passive
/// autocheckpoint leaves the WAL file at its high-water mark for reuse. Every
/// out-of-process reader has to copy BOTH files (the WAL carries commits the main
/// file does not yet have), so the untruncated log doubles the cost of every
/// single read and creates the trap where copying the database alone silently
/// returns a months-old version of every table.
///
/// Best-effort: a checkpoint cannot complete while another connection is reading,
/// and a busy database is not an error worth surfacing to the user.
fn checkpoint_wal(conn: &Connection) -> Option<String> {
    match conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, i64>(1)?,
            row.get::<_, i64>(2)?,
        ))
    }) {
        Ok((busy, log_pages, checkpointed)) if busy == 0 => {
            Some(format!("checkpointed {checkpointed}/{log_pages} WAL pages"))
        }
        Ok(_) => Some("WAL checkpoint skipped: database busy".into()),
        Err(error) => Some(format!("WAL checkpoint failed: {error}")),
    }
}

fn now_rfc3339() -> String {
    Utc::now().to_rfc3339()
}

/// The UTC shape `timeline.mjs` prints for `covers_from` / `covers_to`, so the
/// manifest below is a drop-in substitute for the query it runs.
fn iso_utc_seconds(ms: i64) -> Option<String> {
    Utc.timestamp_millis_opt(ms)
        .single()
        .map(|dt| dt.format("%Y-%m-%dT%H:%M:%S").to_string())
}

/// The Hermes switch files and the exclusion list all hang off the user profile.
fn home_dir() -> PathBuf {
    std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map(PathBuf::from)
        .unwrap_or_default()
}

const AGENT_MANIFEST_FILE: &str = "agent-status.json";

fn agent_manifest_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(db_path(app)?
        .parent()
        .ok_or("Database has no parent directory")?
        .join(AGENT_MANIFEST_FILE))
}

/// Build the coverage manifest an external reader needs.
///
/// This is the same set of facts `timeline.mjs status` computes, and it costs
/// that reader a 142 MB copy of the database and its WAL to obtain. Writing it
/// out on every import turns that into a 1 KB file read, and — more importantly —
/// makes the SNAPSHOT/staleness edge legible without opening anything at all.
fn build_agent_manifest(app: &AppHandle, conn: &Connection) -> Result<serde_json::Value, String> {
    let db = db_path(app)?;
    let (covers_from_ms, covers_to_ms, visits): (Option<i64>, Option<i64>, i64) = conn
        .query_row(
            r#"
            SELECT MIN(v.visit_time_ms), MAX(v.visit_time_ms), COUNT(v.id)
            FROM visits v JOIN sources s ON s.id = v.source_id
            WHERE s.excluded = 0
            "#,
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(|error| format!("Failed to read coverage: {error}"))?;

    // Deliberately a SECOND number. `visits` above counts only active sources,
    // matching what every aggregate in this app and in timeline.mjs's
    // `loadVisits` actually sums. But timeline.mjs's own `readMeta` counts
    // `FROM visits` with no join, so its `status.visits` INCLUDES excluded
    // sources and disagrees with its own `summary`. Measured 2026-08-01 with one
    // source excluded: 94017 active vs 94098 total. Publishing both means a
    // reader can reconcile the two instead of discovering the gap by surprise.
    let visits_including_excluded: i64 = conn
        .query_row("SELECT COUNT(*) FROM visits", [], |row| row.get(0))
        .unwrap_or(0);

    let sources = list_sources_inner(conn)?;
    let last_import = sources
        .iter()
        .filter_map(|source| source.last_import_at.clone())
        .max();
    let stale_days = last_import
        .as_deref()
        .and_then(|stamp| DateTime::parse_from_rfc3339(stamp).ok())
        .map(|dt| (Utc::now() - dt.with_timezone(&Utc)).num_days());

    let counted = |sql: &str| -> i64 { conn.query_row(sql, [], |row| row.get(0)).unwrap_or(0) };
    let file_len = |path: &PathBuf| fs::metadata(path).map(|meta| meta.len()).unwrap_or(0);
    let wal = PathBuf::from(format!("{}-wal", db.to_string_lossy()));

    Ok(serde_json::json!({
        "type": "chromium-history-timeline-agent-status",
        "generated_at": now_rfc3339(),
        "schema_version": SCHEMA_VERSION,
        "read_contract_version": READ_CONTRACT_VERSION,
        "app_version": env!("CARGO_PKG_VERSION"),
        "db_path": db.to_string_lossy(),
        "db_bytes": file_len(&db),
        "wal_bytes": file_len(&wal),
        "visits": visits,
        "visits_including_excluded": visits_including_excluded,
        "excluded_sources": sources.iter().filter(|source| source.excluded).count(),
        "pages": counted("SELECT COUNT(*) FROM pages"),
        "covers_from": covers_from_ms.and_then(iso_utc_seconds),
        "covers_to": covers_to_ms.and_then(iso_utc_seconds),
        "covers_from_ms": covers_from_ms,
        "covers_to_ms": covers_to_ms,
        "last_import_at": last_import,
        // As of `generated_at`. A reader that wants this exact should recompute
        // it from `last_import_at`, which does not go stale sitting on disk.
        "stale_days_at_write": stale_days,
        "sources": sources.iter().map(|source| serde_json::json!({
            "browser": source.browser,
            "profile": source.profile_name,
            "excluded": source.excluded,
            "last_import_at": source.last_import_at,
            "visits": source.visit_count,
        })).collect::<Vec<_>>(),
        "curated": {
            "pinned": counted("SELECT COUNT(*) FROM pages WHERE pinned = 1"),
            "tagged": counted("SELECT COUNT(*) FROM pages WHERE tags_json NOT IN ('', '[]')"),
            "noted": counted("SELECT COUNT(*) FROM pages WHERE note <> ''"),
        },
        "views": {
            "visits": "agent_visits",
            "pages": "agent_pages",
            "sources": "agent_sources",
        },
        "notes": [
            "SNAPSHOT, NOT A FEED: this database only changes when the user opens the app and imports. Anything after covers_to is absent here, which is not the same as no browsing.",
            "Read through the agent_* views, not the raw tables. The views are a versioned contract; the tables underneath are free to change.",
            "agent_visits already excludes sources marked excluded.",
            "`visits` counts ACTIVE sources only, matching every aggregate. `visits_including_excluded` is the raw table count. They differ only when excluded_sources > 0 — note that timeline.mjs's own `status` reports the raw count while its `summary` and `top` report the active one.",
            "This file is rewritten on every import and on app start. If it is much older than last_import_at, the app has not run since.",
        ],
    }))
}

/// Write the manifest beside the database. Never fails a caller: a read-only
/// data directory should not break an import.
fn write_agent_manifest(app: &AppHandle, conn: &Connection) -> Option<String> {
    let path = agent_manifest_path(app).ok()?;
    let manifest = build_agent_manifest(app, conn).ok()?;
    let body = serde_json::to_string_pretty(&manifest).ok()?;
    match fs::write(&path, body) {
        Ok(()) => Some(path.to_string_lossy().to_string()),
        Err(_) => None,
    }
}

fn format_ms(ms: i64) -> String {
    Utc.timestamp_millis_opt(ms)
        .single()
        .map(|dt| dt.with_timezone(&Local).format("%Y-%m-%d %H:%M").to_string())
        .unwrap_or_else(|| "Unknown".into())
}

/// Turn a pair of `YYYY-MM-DD` strings into millisecond bounds in the LOCAL
/// zone, so a window reads the same way it is displayed. An unparseable or
/// absent bound means "open on that side".
fn local_day_bounds(date_from: Option<&str>, date_to: Option<&str>) -> (i64, i64) {
    let start = date_from
        .and_then(|date| chrono::NaiveDate::parse_from_str(date.trim(), "%Y-%m-%d").ok())
        .and_then(|day| day.and_hms_opt(0, 0, 0))
        .and_then(|naive| Local.from_local_datetime(&naive).single())
        .map(|dt| dt.timestamp_millis())
        .unwrap_or(i64::MIN);
    let end = date_to
        .and_then(|date| chrono::NaiveDate::parse_from_str(date.trim(), "%Y-%m-%d").ok())
        .and_then(|day| day.and_hms_milli_opt(23, 59, 59, 999))
        .and_then(|naive| Local.from_local_datetime(&naive).single())
        .map(|dt| dt.timestamp_millis())
        .unwrap_or(i64::MAX);
    (start, end)
}

fn day_key(ms: i64) -> String {
    Utc.timestamp_millis_opt(ms)
        .single()
        .map(|dt| dt.with_timezone(&Local).format("%Y-%m-%d").to_string())
        .unwrap_or_else(|| "unknown".into())
}

fn chrome_time_to_unix_ms(chrome_us: i64) -> i64 {
    chrome_us.div_euclid(1000) - CHROME_EPOCH_TO_UNIX_MS
}

/// The inverse, for pushing an import watermark back down into a Chromium query.
fn unix_ms_to_chrome_time(unix_ms: i64) -> i64 {
    (unix_ms + CHROME_EPOCH_TO_UNIX_MS) * 1000
}

fn normalize_url(value: &str) -> String {
    value.trim().to_string()
}

fn domain_for(value: &str) -> String {
    Url::parse(value)
        .ok()
        .and_then(|url| url.host_str().map(|host| host.trim_start_matches("www.").to_string()))
        .unwrap_or_default()
}

fn parent_domain_for(domain: &str) -> String {
    let parts: Vec<&str> = domain.split('.').filter(|part| !part.is_empty()).collect();
    if parts.len() <= 2 {
        domain.to_string()
    } else {
        parts[parts.len() - 2..].join(".")
    }
}

fn base64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut output = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0];
        let b1 = *chunk.get(1).unwrap_or(&0);
        let b2 = *chunk.get(2).unwrap_or(&0);
        output.push(TABLE[(b0 >> 2) as usize] as char);
        output.push(TABLE[(((b0 & 0b0000_0011) << 4) | (b1 >> 4)) as usize] as char);
        if chunk.len() > 1 {
            output.push(TABLE[(((b1 & 0b0000_1111) << 2) | (b2 >> 6)) as usize] as char);
        } else {
            output.push('=');
        }
        if chunk.len() > 2 {
            output.push(TABLE[(b2 & 0b0011_1111) as usize] as char);
        } else {
            output.push('=');
        }
    }
    output
}

fn import_favicons(tx: &rusqlite::Transaction<'_>, profile: &Path, temp_dir: &Path, source_id: i64, suffix: u128) -> Result<usize, String> {
    let favicons = profile.join("Favicons");
    if !favicons.is_file() {
        return Ok(0);
    }

    let copy_path = temp_dir.join(format!("favicons-import-{source_id}-{suffix}.sqlite"));
    fs::copy(&favicons, &copy_path)
        .map_err(|error| format!("Failed to copy browser Favicons safely: {error}"))?;

    let result = (|| {
        let browser_conn = Connection::open_with_flags(&copy_path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|error| format!("Failed to open copied Favicons database: {error}"))?;
        let mut stmt = browser_conn
            .prepare(
                r#"
                SELECT im.page_url, COALESCE(f.url, ''), fb.image_data
                FROM icon_mapping im
                JOIN favicons f ON f.id = im.icon_id
                JOIN favicon_bitmaps fb ON fb.icon_id = im.icon_id
                WHERE im.page_url <> '' AND length(fb.image_data) > 0
                ORDER BY fb.width DESC, fb.height DESC
                "#,
            )
            .map_err(|error| format!("Failed to read Chromium favicon schema: {error}"))?;
        let mut rows = stmt
            .query([])
            .map_err(|error| format!("Failed to query copied Favicons: {error}"))?;
        let mut imported = 0usize;
        let mut seen = std::collections::HashSet::new();

        while let Some(row) = rows.next().map_err(|error| error.to_string())? {
            let page_url: String = row.get(0).map_err(|error| error.to_string())?;
            let domain = domain_for(&page_url);
            if domain.is_empty() || !seen.insert(domain.clone()) {
                continue;
            }
            let icon_url: String = row.get(1).map_err(|error| error.to_string())?;
            let image_data: Vec<u8> = row.get(2).map_err(|error| error.to_string())?;
            let data_url = format!("data:image/png;base64,{}", base64_encode(&image_data));
            tx.execute(
                r#"
                INSERT INTO favicons (domain, page_url, icon_url, data_url, updated_at)
                VALUES (?1, ?2, ?3, ?4, ?5)
                ON CONFLICT(domain) DO UPDATE SET
                    page_url = excluded.page_url,
                    icon_url = excluded.icon_url,
                    data_url = excluded.data_url,
                    updated_at = excluded.updated_at
                "#,
                params![domain, page_url, icon_url, data_url, now_rfc3339()],
            )
            .map_err(|error| format!("Failed to cache favicon: {error}"))?;
            imported += 1;
        }
        Ok(imported)
    })();

    let _ = fs::remove_file(&copy_path);
    result
}

fn refresh_favicons_from_sources(app: &AppHandle, conn: &mut Connection) -> Result<usize, String> {
    let sources = {
        let mut stmt = conn
            .prepare("SELECT id, profile_path FROM sources WHERE excluded = 0")
            .map_err(|error| format!("Failed to prepare favicon source query: {error}"))?;
        let rows = stmt.query_map([], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)))
            .map_err(|error| format!("Failed to read favicon sources: {error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("Failed to map favicon sources: {error}"))?;
        rows
    };
    if sources.is_empty() {
        return Ok(0);
    }

    let temp_dir = app
        .path()
        .app_cache_dir()
        .map_err(|error| format!("Failed to resolve cache directory: {error}"))?;
    fs::create_dir_all(&temp_dir).map_err(|error| format!("Failed to create cache directory: {error}"))?;
    let suffix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_millis())
        .unwrap_or(0);
    let tx = conn.transaction().map_err(|error| error.to_string())?;
    let mut imported = 0usize;
    for (source_id, profile_path) in sources {
        imported += import_favicons(&tx, Path::new(&profile_path), &temp_dir, source_id, suffix)?;
    }
    tx.commit().map_err(|error| format!("Failed to commit favicon refresh: {error}"))?;
    Ok(imported)
}

fn tags_from_json(value: String) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(&value).unwrap_or_default()
}

fn json_from_tags(tags: &[String]) -> Result<String, String> {
    let clean: Vec<String> = tags
        .iter()
        .map(|tag| tag.trim().to_lowercase())
        .filter(|tag| !tag.is_empty())
        .take(24)
        .collect();
    serde_json::to_string(&clean).map_err(|error| format!("Failed to serialize tags: {error}"))
}

fn profile_name(path: &Path) -> String {
    path.file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("Profile")
        .to_string()
}

fn browser_from_path(path: &Path) -> String {
    let lower = path.to_string_lossy().to_lowercase();
    if lower.contains("vivaldi") {
        "Vivaldi".into()
    } else if lower.contains("chrome") {
        "Chrome".into()
    } else {
        "Chromium".into()
    }
}

fn source_info(conn: &Connection, source_id: i64) -> Result<SourceInfo, String> {
    conn.query_row(
        r#"
        SELECT s.id, s.browser, s.profile_name, s.profile_path, s.last_import_at,
               COUNT(v.id) AS visit_count, s.excluded
        FROM sources s
        LEFT JOIN visits v ON v.source_id = s.id
        WHERE s.id = ?1
        GROUP BY s.id
        "#,
        [source_id],
        |row| {
            Ok(SourceInfo {
                id: row.get(0)?,
                browser: row.get(1)?,
                profile_name: row.get(2)?,
                profile_path: row.get(3)?,
                last_import_at: row.get(4)?,
                visit_count: row.get(5)?,
                excluded: row.get::<_, i64>(6)? != 0,
            })
        },
    )
    .map_err(|error| format!("Failed to read source: {error}"))
}

fn list_sources_inner(conn: &Connection) -> Result<Vec<SourceInfo>, String> {
    let mut stmt = conn
        .prepare(
            r#"
            SELECT s.id, s.browser, s.profile_name, s.profile_path, s.last_import_at,
                   COUNT(v.id) AS visit_count, s.excluded
            FROM sources s
            LEFT JOIN visits v ON v.source_id = s.id
            GROUP BY s.id
            ORDER BY s.browser, s.profile_name
            "#,
        )
        .map_err(|error| format!("Failed to prepare source query: {error}"))?;
    let rows = stmt
        .query_map([], |row| {
            Ok(SourceInfo {
                id: row.get(0)?,
                browser: row.get(1)?,
                profile_name: row.get(2)?,
                profile_path: row.get(3)?,
                last_import_at: row.get(4)?,
                visit_count: row.get(5)?,
                excluded: row.get::<_, i64>(6)? != 0,
            })
        })
        .map_err(|error| format!("Failed to read sources: {error}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("Failed to map sources: {error}"))
}

fn candidate_roots() -> Vec<(String, PathBuf)> {
    let mut roots = Vec::new();
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        roots.push(("Chrome".into(), PathBuf::from(&local).join("Google\\Chrome\\User Data")));
        roots.push(("Vivaldi".into(), PathBuf::from(local).join("Vivaldi\\User Data")));
    }
    roots
}

fn detect_profiles_inner(conn: &Connection) -> Vec<ProfileCandidate> {
    let excluded: HashMap<String, bool> = conn
        .prepare("SELECT profile_path FROM excluded_profiles")
        .ok()
        .and_then(|mut stmt| {
            stmt.query_map([], |row| row.get::<_, String>(0))
                .ok()
                .map(|rows| {
                    rows.filter_map(Result::ok)
                        .map(|path| (path, true))
                        .collect::<HashMap<_, _>>()
                })
        })
        .unwrap_or_default();

    let mut candidates = Vec::new();
    for (browser, root) in candidate_roots() {
        let Ok(entries) = fs::read_dir(root) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let history = path.join("History");
            if history.is_file() {
                let path_string = path.to_string_lossy().to_string();
                candidates.push(ProfileCandidate {
                    browser: browser.clone(),
                    profile_name: profile_name(&path),
                    path: path_string.clone(),
                    history_path: history.to_string_lossy().to_string(),
                    excluded: excluded.contains_key(&path_string),
                });
            }
        }
    }
    candidates.sort_by(|a, b| a.browser.cmp(&b.browser).then(a.profile_name.cmp(&b.profile_name)));
    candidates
}

fn session_keys(visits: &mut [VisitItem]) {
    let mut last_by_day: BTreeMap<String, (i64, usize)> = BTreeMap::new();
    let mut counters: BTreeMap<String, usize> = BTreeMap::new();

    for visit in visits.iter_mut().rev() {
        let day = day_key(visit.visit_time_ms);
        let session_index = match last_by_day.get(&day) {
            Some((last_ms, index)) if visit.visit_time_ms - last_ms <= SESSION_GAP_MS => *index,
            _ => {
                let next = counters.entry(day.clone()).or_insert(0);
                *next += 1;
                *next
            }
        };
        last_by_day.insert(day.clone(), (visit.visit_time_ms, session_index));
        visit.session_key = format!("{day}-s{session_index}");
    }
}

fn visit_query(conn: &Connection, input: SearchInput) -> Result<TimelineResponse, String> {
    let query = input.query.unwrap_or_default().trim().to_string();
    let like = format!("%{}%", query.to_lowercase());
    let limit = input.limit.unwrap_or(500).clamp(25, 5000);
    let saved_only = input.saved_only.unwrap_or(false);
    let date_from = input
        .date_from
        .as_deref()
        .and_then(|date| DateTime::parse_from_rfc3339(&format!("{date}T00:00:00+00:00")).ok())
        .map(|dt| dt.timestamp_millis())
        .unwrap_or(i64::MIN);
    let date_to = input
        .date_to
        .as_deref()
        .and_then(|date| DateTime::parse_from_rfc3339(&format!("{date}T23:59:59+00:00")).ok())
        .map(|dt| dt.timestamp_millis())
        .unwrap_or(i64::MAX);

    let where_saved = if saved_only {
        "AND (p.pinned = 1 OR p.note <> '' OR p.tags_json <> '[]')"
    } else {
        ""
    };
    let where_query = if query.is_empty() {
        ""
    } else {
        "AND (lower(p.title) LIKE ?4 OR lower(p.url) LIKE ?4 OR lower(p.domain) LIKE ?4)"
    };
    let sql = format!(
        r#"
        SELECT v.id, p.id, s.id, s.browser, s.profile_name, p.title, p.url, p.domain,
               v.visit_time_ms, p.pinned, p.tags_json, p.note, f.data_url
        FROM visits v
        JOIN pages p ON p.id = v.page_id
        JOIN sources s ON s.id = v.source_id
        LEFT JOIN favicons f ON f.domain = p.domain
        WHERE s.excluded = 0 AND v.visit_time_ms BETWEEN ?1 AND ?2
        {where_saved}
        {where_query}
        ORDER BY v.visit_time_ms DESC
        LIMIT ?3
        "#
    );

    let mut stmt = conn
        .prepare(&sql)
        .map_err(|error| format!("Failed to prepare history query: {error}"))?;
    let mut rows = if query.is_empty() {
        stmt.query(params![date_from, date_to, limit])
    } else {
        stmt.query(params![date_from, date_to, limit, like])
    }
    .map_err(|error| format!("Failed to query history: {error}"))?;

    let mut visits = Vec::new();
    while let Some(row) = rows
        .next()
        .map_err(|error| format!("Failed to read history row: {error}"))?
    {
        let visit_time_ms: i64 = row.get(8).map_err(|error| error.to_string())?;
        visits.push(VisitItem {
            visit_id: row.get(0).map_err(|error| error.to_string())?,
            page_id: row.get(1).map_err(|error| error.to_string())?,
            source_id: row.get(2).map_err(|error| error.to_string())?,
            browser: row.get(3).map_err(|error| error.to_string())?,
            profile_name: row.get(4).map_err(|error| error.to_string())?,
            title: row.get(5).map_err(|error| error.to_string())?,
            url: row.get(6).map_err(|error| error.to_string())?,
            domain: row.get(7).map_err(|error| error.to_string())?,
            visit_time_ms,
            visit_time: format_ms(visit_time_ms),
            day: day_key(visit_time_ms),
            session_key: String::new(),
            pinned: row.get::<_, i64>(9).map_err(|error| error.to_string())? != 0,
            tags: tags_from_json(row.get(10).map_err(|error| error.to_string())?),
            note: row.get(11).map_err(|error| error.to_string())?,
            favicon: row.get(12).map_err(|error| error.to_string())?,
        });
    }
    let total = visits.len() as i64;
    session_keys(&mut visits);
    Ok(TimelineResponse { visits, total })
}

fn page_visits(conn: &Connection, page_id: i64, center_ms: Option<i64>) -> Result<Vec<VisitItem>, String> {
    let (sql, value) = if let Some(ms) = center_ms {
        (
            r#"
            SELECT v.id, p.id, s.id, s.browser, s.profile_name, p.title, p.url, p.domain,
                   v.visit_time_ms, p.pinned, p.tags_json, p.note, f.data_url
            FROM visits v
            JOIN pages p ON p.id = v.page_id
            JOIN sources s ON s.id = v.source_id
            LEFT JOIN favicons f ON f.domain = p.domain
            WHERE s.excluded = 0 AND v.visit_time_ms BETWEEN ?2 AND ?3
            ORDER BY ABS(v.visit_time_ms - ?1), v.visit_time_ms DESC
            LIMIT 36
            "#,
            ms,
        )
    } else {
        (
            r#"
            SELECT v.id, p.id, s.id, s.browser, s.profile_name, p.title, p.url, p.domain,
                   v.visit_time_ms, p.pinned, p.tags_json, p.note, f.data_url
            FROM visits v
            JOIN pages p ON p.id = v.page_id
            JOIN sources s ON s.id = v.source_id
            LEFT JOIN favicons f ON f.domain = p.domain
            WHERE s.excluded = 0 AND p.id = ?1
            ORDER BY v.visit_time_ms DESC
            LIMIT 36
            "#,
            0,
        )
    };
    let mut stmt = conn.prepare(sql).map_err(|error| error.to_string())?;
    let mut rows = if let Some(ms) = center_ms {
        stmt.query(params![value, ms - 45 * 60 * 1000, ms + 45 * 60 * 1000])
    } else {
        stmt.query(params![page_id])
    }
    .map_err(|error| error.to_string())?;

    let mut visits = Vec::new();
    while let Some(row) = rows.next().map_err(|error| error.to_string())? {
        let visit_time_ms: i64 = row.get(8).map_err(|error| error.to_string())?;
        visits.push(VisitItem {
            visit_id: row.get(0).map_err(|error| error.to_string())?,
            page_id: row.get(1).map_err(|error| error.to_string())?,
            source_id: row.get(2).map_err(|error| error.to_string())?,
            browser: row.get(3).map_err(|error| error.to_string())?,
            profile_name: row.get(4).map_err(|error| error.to_string())?,
            title: row.get(5).map_err(|error| error.to_string())?,
            url: row.get(6).map_err(|error| error.to_string())?,
            domain: row.get(7).map_err(|error| error.to_string())?,
            visit_time_ms,
            visit_time: format_ms(visit_time_ms),
            day: day_key(visit_time_ms),
            session_key: String::new(),
            pinned: row.get::<_, i64>(9).map_err(|error| error.to_string())? != 0,
            tags: tags_from_json(row.get(10).map_err(|error| error.to_string())?),
            note: row.get(11).map_err(|error| error.to_string())?,
            favicon: row.get(12).map_err(|error| error.to_string())?,
        });
    }
    session_keys(&mut visits);
    Ok(visits)
}

#[tauri::command]
fn init_app(app: AppHandle, state: tauri::State<'_, AppState>) -> Result<AppSummary, String> {
    let mut conn = state.db.lock().map_err(|error| error.to_string())?;
    let favicon_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM favicons", [], |row| row.get(0))
        .unwrap_or(0);
    if favicon_count == 0 {
        let _ = refresh_favicons_from_sources(&app, &mut conn);
    }
    // Start of run: collapse whatever the last session left in the WAL and
    // republish the manifest, so a reader arriving before the user imports
    // anything still gets a cheap, current answer.
    let _ = checkpoint_wal(&conn);
    let manifest_path = write_agent_manifest(&app, &conn);

    let sources = list_sources_inner(&conn)?;
    let last_import_at = sources
        .iter()
        .filter_map(|source| source.last_import_at.clone())
        .max();
    let stale_days = last_import_at
        .as_deref()
        .and_then(|stamp| DateTime::parse_from_rfc3339(stamp).ok())
        .map(|dt| (Utc::now() - dt.with_timezone(&Utc)).num_days());

    Ok(AppSummary {
        db_path: db_path(&app)?.to_string_lossy().to_string(),
        importable_sources: sources.iter().filter(|source| !source.excluded).count(),
        sources,
        total_visits: conn
            .query_row("SELECT COUNT(*) FROM visits", [], |row| row.get(0))
            .unwrap_or(0),
        total_pages: conn
            .query_row("SELECT COUNT(*) FROM pages", [], |row| row.get(0))
            .unwrap_or(0),
        saved_count: conn
            .query_row(
                "SELECT COUNT(*) FROM pages WHERE pinned = 1 OR note <> '' OR tags_json <> '[]'",
                [],
                |row| row.get(0),
            )
            .unwrap_or(0),
        last_import_at,
        stale_days,
        manifest_path,
    })
}

#[tauri::command]
fn detect_profiles(state: tauri::State<'_, AppState>) -> Result<Vec<ProfileCandidate>, String> {
    let conn = state.db.lock().map_err(|error| error.to_string())?;
    Ok(detect_profiles_inner(&conn))
}

#[tauri::command]
fn pick_profile_folder(app: AppHandle) -> Result<Option<String>, String> {
    let selected = app
        .dialog()
        .file()
        .set_title("Select a Chrome or Vivaldi profile folder")
        .blocking_pick_folder();
    selected
        .map(|folder| {
            folder
                .into_path()
                .map(|path| path.to_string_lossy().to_string())
                .map_err(|error| format!("Failed to resolve selected folder: {error}"))
        })
        .transpose()
}

#[tauri::command]
fn import_profile(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    profile_path: String,
    browser: Option<String>,
) -> Result<ImportReport, String> {
    // The explicit per-profile Import stays exhaustive: it is the one that has to
    // be able to pick up rows a browser backfilled behind the watermark.
    import_profile_inner(&app, &state, profile_path, browser, false)
}

/// Re-import every registered, non-excluded source in one go.
///
/// The whole "SNAPSHOT, NOT A FEED" caveat that external readers have to attach
/// to every number out of this database exists because refreshing it was a
/// four-step manual chore per profile. One call makes it a button, so the
/// snapshot can be current whenever the app is opened.
#[tauri::command]
fn refresh_all_sources(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<RefreshReport, String> {
    // Collect first and release the lock: the import path takes it itself.
    let targets: Vec<(String, String)> = {
        let conn = state.db.lock().map_err(|error| error.to_string())?;
        let mut stmt = conn
            .prepare("SELECT profile_path, browser FROM sources WHERE excluded = 0 ORDER BY browser, profile_name")
            .map_err(|error| format!("Failed to list sources: {error}"))?;
        let rows = stmt
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(|error| format!("Failed to read sources: {error}"))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("Failed to map sources: {error}"))?
    };

    let mut imported = Vec::new();
    let mut failures = Vec::new();
    let mut inserted_visits = 0usize;
    for (profile_path, browser) in targets {
        // Incremental: read only visits at or after what this source already
        // holds. A full re-scan of every profile took ~3 minutes measured over
        // 94k visits, which is too slow to be the thing that keeps the snapshot
        // current — and being current is the entire point of this command.
        match import_profile_inner(&app, &state, profile_path.clone(), Some(browser), true) {
            Ok(report) => {
                inserted_visits += report.inserted_visits;
                imported.push(report);
            }
            // One locked or moved profile must not abort the others.
            Err(error) => failures.push(format!("{profile_path}: {error}")),
        }
    }

    let manifest_path = {
        let conn = state.db.lock().map_err(|error| error.to_string())?;
        write_agent_manifest(&app, &conn)
    };
    Ok(RefreshReport {
        sources_refreshed: imported.len(),
        inserted_visits,
        failures,
        reports: imported,
        manifest_path,
    })
}

fn import_profile_inner(
    app: &AppHandle,
    state: &tauri::State<'_, AppState>,
    profile_path: String,
    browser: Option<String>,
    incremental: bool,
) -> Result<ImportReport, String> {
    let profile = PathBuf::from(&profile_path);
    let history = profile.join("History");
    if !history.is_file() {
        return Err("Selected folder does not contain a Chromium History file.".into());
    }

    let mut conn = state.db.lock().map_err(|error| error.to_string())?;
    let excluded: Option<String> = conn
        .query_row(
            "SELECT profile_path FROM excluded_profiles WHERE profile_path = ?1",
            [&profile_path],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("Failed to check exclusions: {error}"))?;
    if excluded.is_some() {
        return Err("This profile is excluded. Remove the exclusion before importing it.".into());
    }

    let browser = browser.unwrap_or_else(|| browser_from_path(&profile));
    let profile_name = profile_name(&profile);
    conn.execute(
        r#"
        INSERT INTO sources (browser, profile_name, profile_path, history_path)
        VALUES (?1, ?2, ?3, ?4)
        ON CONFLICT(profile_path) DO UPDATE SET
            browser = excluded.browser,
            profile_name = excluded.profile_name,
            history_path = excluded.history_path
        "#,
        params![browser, profile_name, profile_path, history.to_string_lossy().to_string()],
    )
    .map_err(|error| format!("Failed to register source: {error}"))?;
    let source_id: i64 = conn
        .query_row(
            "SELECT id FROM sources WHERE profile_path = ?1",
            [&profile_path],
            |row| row.get(0),
        )
        .map_err(|error| format!("Failed to resolve source id: {error}"))?;

    let temp_dir = app
        .path()
        .app_cache_dir()
        .map_err(|error| format!("Failed to resolve cache directory: {error}"))?;
    fs::create_dir_all(&temp_dir).map_err(|error| format!("Failed to create cache directory: {error}"))?;
    let suffix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_millis())
        .unwrap_or(0);
    let copy_path = temp_dir.join(format!("history-import-{source_id}-{suffix}.sqlite"));
    fs::copy(&history, &copy_path)
        .map_err(|error| format!("Failed to copy browser History safely: {error}"))?;

    let browser_conn = Connection::open_with_flags(&copy_path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|error| format!("Failed to open copied History database: {error}"))?;

    // The floor for an incremental run: the newest visit this source already
    // holds, in Chromium's own epoch. Inclusive, because a visit landing exactly
    // on the watermark must not be skipped — UNIQUE(source_id, browser_visit_id)
    // makes re-reading it free.
    let since_chrome_us = if incremental {
        conn.query_row(
            "SELECT MAX(visit_time_ms) FROM visits WHERE source_id = ?1",
            [source_id],
            |row| row.get::<_, Option<i64>>(0),
        )
        .ok()
        .flatten()
        .map(unix_ms_to_chrome_time)
    } else {
        None
    };

    let sql = r#"
        SELECT visits.id, urls.url, COALESCE(urls.title, ''), visits.visit_time,
               COALESCE(visits.transition, 0)
        FROM visits
        JOIN urls ON urls.id = visits.url
        WHERE visits.visit_time > 0 AND urls.url <> ''
        "#;
    let sql = match since_chrome_us {
        Some(_) => format!("{sql} AND visits.visit_time >= ?1 ORDER BY visits.visit_time ASC"),
        None => format!("{sql} ORDER BY visits.visit_time ASC"),
    };
    let mut stmt = browser_conn
        .prepare(&sql)
        .map_err(|error| format!("Failed to read Chromium history schema: {error}"))?;

    let tx = conn.transaction().map_err(|error| error.to_string())?;
    let mut rows = match since_chrome_us {
        Some(floor) => stmt.query(params![floor]),
        None => stmt.query([]),
    }
    .map_err(|error| format!("Failed to query copied History: {error}"))?;
    let mut total_seen = 0usize;
    let mut inserted_visits = 0usize;
    let mut skipped_duplicates = 0usize;

    while let Some(row) = rows.next().map_err(|error| error.to_string())? {
        total_seen += 1;
        let browser_visit_id: i64 = row.get(0).map_err(|error| error.to_string())?;
        let url: String = row.get(1).map_err(|error| error.to_string())?;
        let title: String = row.get(2).map_err(|error| error.to_string())?;
        let visit_time_ms = chrome_time_to_unix_ms(row.get::<_, i64>(3).map_err(|error| error.to_string())?);
        let transition_code: i64 = row.get(4).map_err(|error| error.to_string())?;
        let domain = domain_for(&url);
        let normalized_url = normalize_url(&url);

        tx.execute(
            r#"
            INSERT INTO pages (url, normalized_url, title, domain, first_visit_ms, last_visit_ms, visit_count)
            VALUES (?1, ?2, ?3, ?4, ?5, ?5, 0)
            ON CONFLICT(url) DO UPDATE SET
                title = CASE WHEN excluded.title <> '' THEN excluded.title ELSE pages.title END,
                domain = CASE WHEN excluded.domain <> '' THEN excluded.domain ELSE pages.domain END,
                first_visit_ms = MIN(COALESCE(pages.first_visit_ms, excluded.first_visit_ms), excluded.first_visit_ms),
                last_visit_ms = MAX(COALESCE(pages.last_visit_ms, excluded.last_visit_ms), excluded.last_visit_ms)
            "#,
            params![url, normalized_url, title, domain, visit_time_ms],
        )
        .map_err(|error| format!("Failed to upsert page: {error}"))?;
        let page_id: i64 = tx
            .query_row("SELECT id FROM pages WHERE url = ?1", [&url], |row| row.get(0))
            .map_err(|error| format!("Failed to resolve page id: {error}"))?;

        let changed = tx
            .execute(
                r#"
                INSERT OR IGNORE INTO visits
                    (source_id, page_id, browser_visit_id, visit_time_ms, transition_code)
                VALUES (?1, ?2, ?3, ?4, ?5)
                "#,
                params![source_id, page_id, browser_visit_id, visit_time_ms, transition_code],
            )
            .map_err(|error| format!("Failed to insert visit: {error}"))?;
        if changed == 0 {
            skipped_duplicates += 1;
        } else {
            inserted_visits += 1;
        }
    }

    let _favicons_imported = import_favicons(&tx, &profile, &temp_dir, source_id, suffix)?;

    // Only recompute the pages this run could have changed. On a full import the
    // floor is 0 and this is every page of the source, as before; on an
    // incremental run it is the handful just touched, instead of all 57k.
    let aggregate_floor = since_chrome_us.map(chrome_time_to_unix_ms).unwrap_or(i64::MIN);
    tx.execute(
        r#"
        UPDATE pages SET
          visit_count = (SELECT COUNT(*) FROM visits WHERE visits.page_id = pages.id),
          first_visit_ms = (SELECT MIN(visit_time_ms) FROM visits WHERE visits.page_id = pages.id),
          last_visit_ms = (SELECT MAX(visit_time_ms) FROM visits WHERE visits.page_id = pages.id)
        WHERE id IN (
            SELECT DISTINCT page_id FROM visits
            WHERE source_id = ?1 AND visit_time_ms >= ?2
        )
        "#,
        params![source_id, aggregate_floor],
    )
    .map_err(|error| format!("Failed to refresh page aggregates: {error}"))?;
    tx.execute(
        "UPDATE sources SET last_import_at = ?1 WHERE id = ?2",
        params![now_rfc3339(), source_id],
    )
    .map_err(|error| format!("Failed to mark source imported: {error}"))?;
    tx.commit().map_err(|error| format!("Failed to commit import: {error}"))?;

    let _ = fs::remove_file(&copy_path);
    // An import is the one moment the WAL is guaranteed to have grown, and the
    // one moment the manifest is guaranteed to be out of date. Do both here so
    // an external reader never has to pay for either.
    let checkpoint = checkpoint_wal(&conn);
    let manifest_path = write_agent_manifest(app, &conn);
    Ok(ImportReport {
        source: source_info(&conn, source_id)?,
        copied_from: history.to_string_lossy().to_string(),
        total_seen,
        inserted_visits,
        skipped_duplicates,
        checkpoint,
        manifest_path,
        incremental: since_chrome_us.is_some(),
    })
}

/// Parse `hermes-status/browse-exclude.txt` the way the reader does: strip `#`
/// comments, lowercase, drop a leading `*.`, ignore blanks.
fn read_browse_excludes(path: &PathBuf) -> Vec<String> {
    let Ok(text) = fs::read_to_string(path) else {
        return Vec::new();
    };
    text.lines()
        .map(|line| {
            let cleaned = line.split('#').next().unwrap_or("").trim().to_lowercase();
            // One leading `*.` only — matching the reader's `replace(/^\*\./, '')`
            // rather than trimming repeats, so both sides agree exactly.
            cleaned
                .strip_prefix("*.")
                .map(str::to_string)
                .unwrap_or(cleaned)
        })
        .filter(|line| !line.is_empty())
        .collect()
}

/// Report the agent-facing surface of this database, and how much of it the
/// user's own redaction list removes.
///
/// The exclusion file and the two opt-out switches live outside this app and
/// govern what any reader is allowed to surface. Showing them here means the
/// app that holds the data can answer "what would an agent actually see" without
/// the user having to go read a text file in another directory to find out.
#[tauri::command]
fn agent_access_info(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<AgentAccessInfo, String> {
    let conn = state.db.lock().map_err(|error| error.to_string())?;
    let home = home_dir();
    let exclude_file = home.join("hermes-status").join("browse-exclude.txt");
    let excluded_domains = read_browse_excludes(&exclude_file);

    // Count what the USER list removes. The reader also applies a built-in
    // sensitive-token list that lives in its own source, so this is a floor and
    // is labelled as such in the UI rather than presented as the whole picture.
    let (matched_domains, matched_visits) = if excluded_domains.is_empty() {
        (0, 0)
    } else {
        let clauses = excluded_domains
            .iter()
            .map(|_| "(p.domain = ? OR p.domain LIKE '%.' || ?)")
            .collect::<Vec<_>>()
            .join(" OR ");
        let mut binds: Vec<String> = Vec::new();
        for domain in &excluded_domains {
            binds.push(domain.clone());
            binds.push(domain.clone());
        }
        let sql = format!(
            r#"
            SELECT COUNT(DISTINCT p.domain), COUNT(v.id)
            FROM visits v
            JOIN pages p ON p.id = v.page_id
            JOIN sources s ON s.id = v.source_id
            WHERE s.excluded = 0 AND ({clauses})
            "#
        );
        conn.query_row(&sql, rusqlite::params_from_iter(binds.iter()), |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?))
        })
        .unwrap_or((0, 0))
    };

    let db = db_path(&app)?;
    let wal = PathBuf::from(format!("{}-wal", db.to_string_lossy()));
    let manifest = agent_manifest_path(&app)?;
    let manifest_written_at = fs::read_to_string(&manifest)
        .ok()
        .and_then(|body| serde_json::from_str::<serde_json::Value>(&body).ok())
        .and_then(|value| {
            value
                .get("generated_at")
                .and_then(|v| v.as_str())
                .map(str::to_string)
        });
    let meta_int = |key: &str| -> i64 {
        conn.query_row(
            "SELECT value FROM app_meta WHERE key = ?1",
            [key],
            |row| row.get::<_, String>(0),
        )
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(0)
    };

    Ok(AgentAccessInfo {
        manifest_path: manifest.to_string_lossy().to_string(),
        manifest_written_at,
        db_path: db.to_string_lossy().to_string(),
        db_bytes: fs::metadata(&db).map(|meta| meta.len()).unwrap_or(0),
        wal_bytes: fs::metadata(&wal).map(|meta| meta.len()).unwrap_or(0),
        schema_version: meta_int("schema_version"),
        read_contract_version: meta_int("read_contract_version"),
        views: vec![
            "agent_visits".into(),
            "agent_pages".into(),
            "agent_sources".into(),
        ],
        exclude_file: exclude_file.to_string_lossy().to_string(),
        exclude_file_exists: exclude_file.is_file(),
        excluded_domains,
        matched_domains,
        matched_visits,
        optout: home.join(".browse-optout").is_file(),
        paused: home.join(".activity-pause").is_file(),
    })
}

/// Fold the WAL back in and refresh the manifest without importing anything.
#[tauri::command]
fn compact_for_agents(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let conn = state.db.lock().map_err(|error| error.to_string())?;
    let db = db_path(&app)?;
    let wal = PathBuf::from(format!("{}-wal", db.to_string_lossy()));
    let before = fs::metadata(&wal).map(|meta| meta.len()).unwrap_or(0);
    let checkpoint = checkpoint_wal(&conn);
    let after = fs::metadata(&wal).map(|meta| meta.len()).unwrap_or(0);
    let manifest_path = write_agent_manifest(&app, &conn);
    Ok(serde_json::json!({
        "checkpoint": checkpoint,
        "walBytesBefore": before,
        "walBytesAfter": after,
        "manifestPath": manifest_path,
    }))
}

#[tauri::command]
fn list_sources(state: tauri::State<'_, AppState>) -> Result<Vec<SourceInfo>, String> {
    let conn = state.db.lock().map_err(|error| error.to_string())?;
    list_sources_inner(&conn)
}

#[tauri::command]
fn set_source_excluded(
    state: tauri::State<'_, AppState>,
    source_id: i64,
    excluded: bool,
) -> Result<bool, String> {
    let conn = state.db.lock().map_err(|error| error.to_string())?;
    conn.execute(
        "UPDATE sources SET excluded = ?1 WHERE id = ?2",
        params![if excluded { 1 } else { 0 }, source_id],
    )
    .map_err(|error| format!("Failed to update source: {error}"))?;
    Ok(true)
}

#[tauri::command]
fn delete_source(state: tauri::State<'_, AppState>, source_id: i64) -> Result<bool, String> {
    let conn = state.db.lock().map_err(|error| error.to_string())?;
    conn.execute("DELETE FROM sources WHERE id = ?1", [source_id])
        .map_err(|error| format!("Failed to delete source: {error}"))?;
    conn.execute(
        r#"
        DELETE FROM pages
        WHERE id NOT IN (SELECT DISTINCT page_id FROM visits)
          AND pinned = 0 AND note = '' AND tags_json = '[]'
        "#,
        [],
    )
    .map_err(|error| format!("Failed to prune orphan pages: {error}"))?;
    Ok(true)
}

#[tauri::command]
fn exclude_profile(
    state: tauri::State<'_, AppState>,
    profile_path: String,
    reason: Option<String>,
) -> Result<bool, String> {
    let conn = state.db.lock().map_err(|error| error.to_string())?;
    conn.execute(
        "INSERT OR REPLACE INTO excluded_profiles (profile_path, reason) VALUES (?1, ?2)",
        params![profile_path, reason.unwrap_or_default()],
    )
    .map_err(|error| format!("Failed to exclude profile: {error}"))?;
    Ok(true)
}

#[tauri::command]
fn remove_profile_exclusion(
    state: tauri::State<'_, AppState>,
    profile_path: String,
) -> Result<bool, String> {
    let conn = state.db.lock().map_err(|error| error.to_string())?;
    conn.execute("DELETE FROM excluded_profiles WHERE profile_path = ?1", [profile_path])
        .map_err(|error| format!("Failed to remove exclusion: {error}"))?;
    Ok(true)
}

#[tauri::command]
fn search_history(
    state: tauri::State<'_, AppState>,
    input: SearchInput,
) -> Result<TimelineResponse, String> {
    let conn = state.db.lock().map_err(|error| error.to_string())?;
    visit_query(&conn, input)
}

#[tauri::command]
fn get_page_detail(
    state: tauri::State<'_, AppState>,
    page_id: i64,
) -> Result<PageDetail, String> {
    let conn = state.db.lock().map_err(|error| error.to_string())?;
    let page = conn
        .query_row(
            r#"
            SELECT id, title, url, domain, visit_count, first_visit_ms, last_visit_ms,
                   pinned, tags_json, note,
                   (SELECT COUNT(DISTINCT source_id) FROM visits WHERE page_id = pages.id)
            FROM pages WHERE id = ?1
            "#,
            [page_id],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, i64>(4)?,
                    row.get::<_, Option<i64>>(5)?,
                    row.get::<_, Option<i64>>(6)?,
                    row.get::<_, i64>(7)? != 0,
                    tags_from_json(row.get::<_, String>(8)?),
                    row.get::<_, String>(9)?,
                    row.get::<_, i64>(10)?,
                ))
            },
        )
        .map_err(|error| format!("Failed to read page detail: {error}"))?;
    let center = page.6;
    let nearby = page_visits(&conn, page_id, center)?;
    let related = conn
        .query_row("SELECT domain FROM pages WHERE id = ?1", [page_id], |row| row.get::<_, String>(0))
        .ok()
        .map(|domain| {
            visit_query(
                &conn,
                SearchInput {
                    query: Some(domain),
                    date_from: None,
                    date_to: None,
                    saved_only: Some(false),
                    limit: Some(18),
                },
            )
            .map(|response| response.visits)
        })
        .transpose()?
        .unwrap_or_default();

    Ok(PageDetail {
        page_id: page.0,
        title: page.1,
        url: page.2,
        domain: page.3,
        visit_count: page.4,
        first_visit_ms: page.5,
        first_visit: page.5.map(format_ms),
        last_visit_ms: page.6,
        last_visit: page.6.map(format_ms),
        source_count: page.10,
        pinned: page.7,
        tags: page.8,
        note: page.9,
        nearby,
        related,
    })
}

#[tauri::command]
fn update_page_meta(
    state: tauri::State<'_, AppState>,
    input: PageMetaInput,
) -> Result<SavedItem, String> {
    let conn = state.db.lock().map_err(|error| error.to_string())?;
    let tags_json = json_from_tags(&input.tags)?;
    conn.execute(
        "UPDATE pages SET pinned = ?1, tags_json = ?2, note = ?3 WHERE id = ?4",
        params![if input.pinned { 1 } else { 0 }, tags_json, input.note.trim(), input.page_id],
    )
    .map_err(|error| format!("Failed to save page metadata: {error}"))?;
    saved_item(&conn, input.page_id)
}

fn saved_item(conn: &Connection, page_id: i64) -> Result<SavedItem, String> {
    conn.query_row(
        r#"
        SELECT p.id, p.title, p.url, p.domain, p.pinned, p.tags_json, p.note,
               p.first_visit_ms, p.last_visit_ms, p.visit_count, f.data_url
        FROM pages p
        LEFT JOIN favicons f ON f.domain = p.domain
        WHERE p.id = ?1
        "#,
        [page_id],
        |row| {
            let first: Option<i64> = row.get(7)?;
            let last: Option<i64> = row.get(8)?;
            Ok(SavedItem {
                page_id: row.get(0)?,
                title: row.get(1)?,
                url: row.get(2)?,
                domain: row.get(3)?,
                pinned: row.get::<_, i64>(4)? != 0,
                tags: tags_from_json(row.get(5)?),
                note: row.get(6)?,
                first_visit: first.map(format_ms),
                last_visit: last.map(format_ms),
                visit_count: row.get(9)?,
                favicon: row.get(10)?,
            })
        },
    )
    .map_err(|error| format!("Failed to read saved item: {error}"))
}

#[tauri::command]
fn get_saved_context(state: tauri::State<'_, AppState>) -> Result<Vec<SavedItem>, String> {
    let conn = state.db.lock().map_err(|error| error.to_string())?;
    let mut stmt = conn
        .prepare(
            r#"
            SELECT id FROM pages
            WHERE pinned = 1 OR note <> '' OR tags_json <> '[]'
            ORDER BY pinned DESC, last_visit_ms DESC
            "#,
        )
        .map_err(|error| error.to_string())?;
    let ids = stmt
        .query_map([], |row| row.get::<_, i64>(0))
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    ids.into_iter().map(|id| saved_item(&conn, id)).collect()
}

#[tauri::command]
fn list_sites(
    state: tauri::State<'_, AppState>,
    input: Option<SitesInput>,
) -> Result<SitesResponse, String> {
    let input = input.unwrap_or_default();
    let (window_start, window_end) =
        local_day_bounds(input.date_from.as_deref(), input.date_to.as_deref());
    let conn = state.db.lock().map_err(|error| error.to_string())?;

    let mut stmt = conn
        .prepare(
            r#"
            SELECT p.domain,
                   COUNT(DISTINCT p.id) AS page_count,
                   COUNT(v.id) AS visit_count,
                   MIN(v.visit_time_ms) AS first_visit_ms,
                   MAX(v.visit_time_ms) AS last_visit_ms,
                   COUNT(DISTINCT CASE WHEN p.pinned = 1 OR p.note <> '' OR p.tags_json <> '[]' THEN p.id END) AS saved_pages,
                   COUNT(DISTINCT v.source_id) AS source_count,
                   COUNT(DISTINCT date(v.visit_time_ms / 1000, 'unixepoch', 'localtime')) AS active_days,
                   group_concat(DISTINCT s.browser) AS browsers,
                   f.data_url
            FROM pages p
            JOIN visits v ON v.page_id = p.id
            JOIN sources s ON s.id = v.source_id
            LEFT JOIN favicons f ON f.domain = p.domain
            WHERE s.excluded = 0 AND p.domain <> ''
              AND v.visit_time_ms BETWEEN ?1 AND ?2
            GROUP BY p.domain
            ORDER BY visit_count DESC, p.domain ASC
            "#,
        )
        .map_err(|error| format!("Failed to prepare sites query: {error}"))?;
    let rows = stmt
        .query_map(params![window_start, window_end], |row| {
            let domain: String = row.get(0)?;
            let first: Option<i64> = row.get(3)?;
            let last: Option<i64> = row.get(4)?;
            let browsers: Option<String> = row.get(8)?;
            Ok(SiteItem {
                parent_domain: parent_domain_for(&domain),
                domain,
                page_count: row.get(1)?,
                visit_count: row.get(2)?,
                first_visit_ms: first,
                first_visit: first.map(format_ms),
                last_visit_ms: last,
                last_visit: last.map(format_ms),
                saved_count: row.get(5)?,
                source_count: row.get(6)?,
                active_days: row.get(7)?,
                browsers: browsers
                    .unwrap_or_default()
                    .split(',')
                    .map(|name| name.trim().to_string())
                    .filter(|name| !name.is_empty())
                    .collect(),
                favicon: row.get(9)?,
            })
        })
        .map_err(|error| format!("Failed to read sites: {error}"))?;
    let sites = rows
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("Failed to map sites: {error}"))?;

    let coverage = sites_coverage(
        &conn,
        input.date_from.clone(),
        input.date_to.clone(),
        window_start,
        window_end,
    )?;
    Ok(SitesResponse { sites, coverage })
}

fn sites_coverage(
    conn: &Connection,
    date_from: Option<String>,
    date_to: Option<String>,
    window_start: i64,
    window_end: i64,
) -> Result<SitesCoverage, String> {
    let (data_first, data_last, data_visits) = conn
        .query_row(
            r#"
            SELECT MIN(v.visit_time_ms), MAX(v.visit_time_ms), COUNT(v.id)
            FROM visits v
            JOIN sources s ON s.id = v.source_id
            WHERE s.excluded = 0
            "#,
            [],
            |row| {
                Ok((
                    row.get::<_, Option<i64>>(0)?,
                    row.get::<_, Option<i64>>(1)?,
                    row.get::<_, i64>(2)?,
                ))
            },
        )
        .map_err(|error| format!("Failed to read database coverage: {error}"))?;

    let (window_first, window_last, window_visits, window_pages, window_domains, window_active_days) =
        conn.query_row(
            r#"
            SELECT MIN(v.visit_time_ms),
                   MAX(v.visit_time_ms),
                   COUNT(v.id),
                   COUNT(DISTINCT p.id),
                   COUNT(DISTINCT p.domain),
                   COUNT(DISTINCT date(v.visit_time_ms / 1000, 'unixepoch', 'localtime'))
            FROM visits v
            JOIN pages p ON p.id = v.page_id
            JOIN sources s ON s.id = v.source_id
            WHERE s.excluded = 0 AND p.domain <> ''
              AND v.visit_time_ms BETWEEN ?1 AND ?2
            "#,
            params![window_start, window_end],
            |row| {
                Ok((
                    row.get::<_, Option<i64>>(0)?,
                    row.get::<_, Option<i64>>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, i64>(3)?,
                    row.get::<_, i64>(4)?,
                    row.get::<_, i64>(5)?,
                ))
            },
        )
        .map_err(|error| format!("Failed to read window coverage: {error}"))?;

    Ok(SitesCoverage {
        date_from,
        date_to,
        data_first_ms: data_first,
        data_last_ms: data_last,
        data_first: data_first.map(format_ms),
        data_last: data_last.map(format_ms),
        data_visits,
        window_first_ms: window_first,
        window_last_ms: window_last,
        window_first: window_first.map(format_ms),
        window_last: window_last.map(format_ms),
        window_visits,
        window_pages,
        window_domains,
        window_active_days,
    })
}

#[tauri::command]
fn context_packet(
    state: tauri::State<'_, AppState>,
    query: String,
    limit: Option<i64>,
) -> Result<serde_json::Value, String> {
    let conn = state.db.lock().map_err(|error| error.to_string())?;
    let results = visit_query(
        &conn,
        SearchInput {
            query: Some(query.clone()),
            date_from: None,
            date_to: None,
            saved_only: Some(false),
            limit: Some(limit.unwrap_or(20).clamp(5, 50)),
        },
    )?;
    let saved = get_saved_context_from_conn(&conn, 20)?;
    Ok(serde_json::json!({
        "type": "chromium-history-context-packet",
        "generatedAt": now_rfc3339(),
        "query": query,
        "policy": "Compact packet only. This is not a full history dump.",
        "matches": results.visits,
        "intentionalContext": saved
    }))
}

fn get_saved_context_from_conn(conn: &Connection, limit: i64) -> Result<Vec<SavedItem>, String> {
    let mut stmt = conn
        .prepare(
            r#"
            SELECT id FROM pages
            WHERE pinned = 1 OR note <> '' OR tags_json <> '[]'
            ORDER BY pinned DESC, last_visit_ms DESC
            LIMIT ?1
            "#,
        )
        .map_err(|error| error.to_string())?;
    let ids = stmt
        .query_map([limit], |row| row.get::<_, i64>(0))
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    ids.into_iter().map(|id| saved_item(conn, id)).collect()
}

fn default_llm_defaults() -> LlmDefaults {
    LlmDefaults {
        default_range_days: 30,
        max_matches: 40,
        saved_context_limit: 12,
        top_domains_limit: 12,
        peak_sensitivity: 62,
        detail_level: "domains".into(),
        include_matches_by_default: false,
        include_saved_context: true,
        include_activity_patterns: true,
    }
}

fn clamp_llm_defaults(input: LlmDefaults) -> LlmDefaults {
    let detail_level = match input.detail_level.as_str() {
        "summary" | "domains" | "titles" | "urls" | "full" => input.detail_level,
        _ => "domains".into(),
    };
    LlmDefaults {
        default_range_days: input.default_range_days.clamp(1, 3650),
        max_matches: input.max_matches.clamp(0, 500),
        saved_context_limit: input.saved_context_limit.clamp(0, 100),
        top_domains_limit: input.top_domains_limit.clamp(3, 50),
        peak_sensitivity: input.peak_sensitivity.clamp(30, 90),
        detail_level,
        include_matches_by_default: input.include_matches_by_default,
        include_saved_context: input.include_saved_context,
        include_activity_patterns: input.include_activity_patterns,
    }
}

fn read_llm_defaults(conn: &Connection) -> LlmDefaults {
    let default = default_llm_defaults();
    let Ok(value) = conn.query_row(
        "SELECT value FROM llm_interface_settings WHERE key = 'defaults'",
        [],
        |row| row.get::<_, String>(0),
    ) else {
        return default;
    };
    serde_json::from_str::<LlmDefaults>(&value)
        .map(clamp_llm_defaults)
        .unwrap_or(default)
}

fn write_llm_defaults(conn: &Connection, defaults: &LlmDefaults) -> Result<(), String> {
    let value = serde_json::to_string(defaults).map_err(|error| error.to_string())?;
    conn.execute(
        r#"
        INSERT INTO llm_interface_settings (key, value)
        VALUES ('defaults', ?1)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
        "#,
        [value],
    )
    .map_err(|error| format!("Failed to save LLM defaults: {error}"))?;
    Ok(())
}

fn merge_llm_defaults(current: LlmDefaults, input: LlmDefaultsInput) -> LlmDefaults {
    clamp_llm_defaults(LlmDefaults {
        default_range_days: input.default_range_days.unwrap_or(current.default_range_days),
        max_matches: input.max_matches.unwrap_or(current.max_matches),
        saved_context_limit: input.saved_context_limit.unwrap_or(current.saved_context_limit),
        top_domains_limit: input.top_domains_limit.unwrap_or(current.top_domains_limit),
        peak_sensitivity: input.peak_sensitivity.unwrap_or(current.peak_sensitivity),
        detail_level: input.detail_level.unwrap_or(current.detail_level),
        include_matches_by_default: input
            .include_matches_by_default
            .unwrap_or(current.include_matches_by_default),
        include_saved_context: input.include_saved_context.unwrap_or(current.include_saved_context),
        include_activity_patterns: input
            .include_activity_patterns
            .unwrap_or(current.include_activity_patterns),
    })
}

fn default_date_from(defaults: &LlmDefaults) -> String {
    let today = Local::now().date_naive();
    let first = today - Duration::days(defaults.default_range_days.saturating_sub(1));
    first.format("%Y-%m-%d").to_string()
}

fn llm_search_input(input: &LlmContextInput, defaults: &LlmDefaults, limit: i64) -> SearchInput {
    SearchInput {
        query: input.query.clone(),
        date_from: input.date_from.clone().or_else(|| Some(default_date_from(defaults))),
        date_to: input.date_to.clone(),
        saved_only: Some(false),
        limit: Some(limit),
    }
}

fn category_for_visit(visit: &VisitItem) -> &'static str {
    let value = format!("{} {} {}", visit.domain, visit.title, visit.url).to_lowercase();
    if visit.pinned || !visit.note.is_empty() || !visit.tags.is_empty() {
        "saved"
    } else if value.contains("github")
        || value.contains("gitlab")
        || value.contains("stackoverflow")
        || value.contains("localhost")
        || value.contains("developer")
        || value.contains("docs.")
        || value.contains("npmjs")
        || value.contains("crates.io")
        || value.contains("tauri")
    {
        "development"
    } else if value.contains("youtube")
        || value.contains("netflix")
        || value.contains("spotify")
        || value.contains("deezer")
        || value.contains("twitch")
        || value.contains("video")
    {
        "media"
    } else if value.contains("google")
        || value.contains("duckduckgo")
        || value.contains("bing")
        || value.contains("search")
        || value.contains("chatgpt")
        || value.contains("claude")
    {
        "search"
    } else if value.contains("amazon")
        || value.contains("ebay")
        || value.contains("shop")
        || value.contains("store")
        || value.contains("cart")
        || value.contains("bank")
        || value.contains("paypal")
    {
        "shopping_finance"
    } else {
        "other"
    }
}

fn compact_visit_json(visit: &VisitItem, detail_level: &str) -> serde_json::Value {
    match detail_level {
        "summary" => serde_json::json!({
            "visitTime": visit.visit_time,
            "day": visit.day,
            "domain": visit.domain,
            "category": category_for_visit(visit)
        }),
        "titles" => serde_json::json!({
            "visitTime": visit.visit_time,
            "day": visit.day,
            "domain": visit.domain,
            "title": visit.title,
            "category": category_for_visit(visit)
        }),
        "urls" | "full" => serde_json::json!({
            "visitTime": visit.visit_time,
            "day": visit.day,
            "domain": visit.domain,
            "title": visit.title,
            "url": visit.url,
            "browser": visit.browser,
            "profileName": visit.profile_name,
            "category": category_for_visit(visit),
            "pinned": visit.pinned,
            "tags": visit.tags,
            "note": if detail_level == "full" { visit.note.clone() } else { String::new() }
        }),
        _ => serde_json::json!({
            "visitTime": visit.visit_time,
            "day": visit.day,
            "domain": visit.domain,
            "browser": visit.browser,
            "category": category_for_visit(visit)
        }),
    }
}

fn hour_for_ms(ms: i64) -> usize {
    Utc.timestamp_millis_opt(ms)
        .single()
        .map(|dt| dt.with_timezone(&Local).hour() as usize)
        .unwrap_or(0)
}

fn weekday_for_ms(ms: i64) -> usize {
    Utc.timestamp_millis_opt(ms)
        .single()
        .map(|dt| dt.with_timezone(&Local).weekday().num_days_from_monday() as usize)
        .unwrap_or(0)
}

fn activity_patterns_json(visits: &[VisitItem], sensitivity: i64) -> serde_json::Value {
    let mut hourly = [0i64; 24];
    let mut weekdays = [0i64; 7];
    let mut day_counts: BTreeMap<String, i64> = BTreeMap::new();
    let mut sessions: BTreeMap<String, i64> = BTreeMap::new();
    for visit in visits {
        hourly[hour_for_ms(visit.visit_time_ms)] += 1;
        weekdays[weekday_for_ms(visit.visit_time_ms)] += 1;
        *day_counts.entry(visit.day.clone()).or_insert(0) += 1;
        *sessions.entry(visit.session_key.clone()).or_insert(0) += 1;
    }

    let smoothed: Vec<f64> = hourly
        .iter()
        .enumerate()
        .map(|(hour, count)| {
            *count as f64
                + hourly[(hour + 23) % 24] as f64 * 0.35
                + hourly[(hour + 1) % 24] as f64 * 0.35
        })
        .collect();
    let max_smoothed = smoothed.iter().copied().fold(1.0_f64, f64::max);
    let threshold = max_smoothed * (sensitivity.clamp(30, 90) as f64 / 100.0);
    let mut peak_windows: Vec<serde_json::Value> = Vec::new();
    let mut start: Option<usize> = None;
    let mut raw = 0i64;
    for hour in 0..24 {
        let is_peak = smoothed[hour] >= threshold && hourly[hour] > 0;
        if is_peak {
            if start.is_none() {
                start = Some(hour);
                raw = 0;
            }
            raw += hourly[hour];
        }
        if (!is_peak || hour == 23) && start.is_some() {
            let end = if is_peak && hour == 23 { hour } else { hour.saturating_sub(1) };
            let begin = start.take().unwrap_or(0);
            peak_windows.push(serde_json::json!({
                "startHour": begin,
                "endHour": end,
                "label": format!("{:02}:00-{:02}:00", begin, (end + 1) % 24),
                "visits": raw
            }));
        }
    }

    let active_days = day_counts.len() as i64;
    let average_daily_visits = if active_days > 0 {
        visits.len() as f64 / active_days as f64
    } else {
        0.0
    };
    let busiest_days: Vec<_> = day_counts
        .iter()
        .map(|(day, count)| serde_json::json!({ "day": day, "visits": count }))
        .rev()
        .take(10)
        .collect();

    serde_json::json!({
        "hourlyDistribution": hourly,
        "weekdayDistributionMondayFirst": weekdays,
        "peakWindows": peak_windows,
        "activeDays": active_days,
        "averageDailyVisits": (average_daily_visits * 10.0).round() / 10.0,
        "sessionCount": sessions.len(),
        "averageVisitsPerSession": if sessions.is_empty() { 0.0 } else { ((visits.len() as f64 / sessions.len() as f64) * 10.0).round() / 10.0 },
        "busiestDays": busiest_days,
        "activityLevel": if visits.len() > 1000 { "high" } else if visits.len() > 300 { "elevated" } else if visits.len() > 60 { "normal" } else { "low" }
    })
}

fn history_summary_json(visits: &[VisitItem], defaults: &LlmDefaults) -> serde_json::Value {
    let mut domains: HashMap<String, (i64, std::collections::HashSet<i64>)> = HashMap::new();
    let mut parents: HashMap<String, i64> = HashMap::new();
    let mut categories: HashMap<String, i64> = HashMap::new();
    let mut days = std::collections::HashSet::new();
    let mut pages = std::collections::HashSet::new();
    for visit in visits {
        days.insert(visit.day.clone());
        pages.insert(visit.page_id);
        let domain = if visit.domain.is_empty() { "unknown".into() } else { visit.domain.clone() };
        let item = domains.entry(domain.clone()).or_insert_with(|| (0, std::collections::HashSet::new()));
        item.0 += 1;
        item.1.insert(visit.page_id);
        *parents.entry(parent_domain_for(&domain)).or_insert(0) += 1;
        *categories.entry(category_for_visit(visit).into()).or_insert(0) += 1;
    }

    let mut domain_rows: Vec<_> = domains
        .into_iter()
        .map(|(domain, (visits, pages))| serde_json::json!({ "domain": domain, "visits": visits, "pages": pages.len() }))
        .collect();
    domain_rows.sort_by(|a, b| b["visits"].as_i64().cmp(&a["visits"].as_i64()));
    domain_rows.truncate(defaults.top_domains_limit as usize);

    let mut parent_rows: Vec<_> = parents
        .into_iter()
        .map(|(domain, visits)| serde_json::json!({ "domain": domain, "visits": visits }))
        .collect();
    parent_rows.sort_by(|a, b| b["visits"].as_i64().cmp(&a["visits"].as_i64()));
    parent_rows.truncate(defaults.top_domains_limit as usize);

    let mut category_rows: Vec<_> = categories
        .into_iter()
        .map(|(category, visits)| serde_json::json!({ "category": category, "visits": visits }))
        .collect();
    category_rows.sort_by(|a, b| b["visits"].as_i64().cmp(&a["visits"].as_i64()));

    serde_json::json!({
        "representedVisits": visits.len(),
        "activeDays": days.len(),
        "uniquePages": pages.len(),
        "topDomains": domain_rows,
        "topParentDomains": parent_rows,
        "categories": category_rows
    })
}

fn llm_packet_from_visits(
    conn: &Connection,
    input: LlmContextInput,
    defaults: LlmDefaults,
) -> Result<serde_json::Value, String> {
    let include_matches = input
        .include_matches
        .unwrap_or(defaults.include_matches_by_default);
    let detail_level = input
        .detail_level
        .clone()
        .unwrap_or_else(|| defaults.detail_level.clone());
    let limit = input.limit.unwrap_or(defaults.max_matches).clamp(0, defaults.max_matches.max(0));
    let summary_limit = 5000.max(limit);
    let summary_response = visit_query(conn, llm_search_input(&input, &defaults, summary_limit))?;
    let match_response = if include_matches && limit > 0 {
        Some(visit_query(conn, llm_search_input(&input, &defaults, limit))?)
    } else {
        None
    };
    let saved = if defaults.include_saved_context && defaults.saved_context_limit > 0 {
        get_saved_context_from_conn(conn, defaults.saved_context_limit)?
    } else {
        Vec::new()
    };
    let matches: Vec<_> = match_response
        .as_ref()
        .map(|response| {
            response
                .visits
                .iter()
                .map(|visit| compact_visit_json(visit, &detail_level))
                .collect()
        })
        .unwrap_or_default();

    Ok(serde_json::json!({
        "type": "chromium-history-llm-context-packet",
        "generatedAt": now_rfc3339(),
        "policy": {
            "summaryFirst": true,
            "fullHistoryDump": false,
            "detailLevel": detail_level,
            "matchesIncluded": include_matches,
            "maxMatches": defaults.max_matches
        },
        "query": {
            "text": input.query.unwrap_or_default(),
            "dateFrom": input.date_from.unwrap_or_else(|| default_date_from(&defaults)),
            "dateTo": input.date_to,
            "defaultRangeDays": defaults.default_range_days
        },
        "summary": history_summary_json(&summary_response.visits, &defaults),
        "activity": if defaults.include_activity_patterns {
            activity_patterns_json(&summary_response.visits, defaults.peak_sensitivity)
        } else {
            serde_json::Value::Null
        },
        "matches": matches,
        "intentionalContext": saved,
        "availableFollowups": [
            "llm_history_summary(input)",
            "llm_activity_patterns(input)",
            "llm_history_slice(input)",
            "llm_context_packet(input)"
        ]
    }))
}

#[tauri::command]
fn get_llm_defaults(state: tauri::State<'_, AppState>) -> Result<LlmDefaults, String> {
    let conn = state.db.lock().map_err(|error| error.to_string())?;
    Ok(read_llm_defaults(&conn))
}

#[tauri::command]
fn update_llm_defaults(
    state: tauri::State<'_, AppState>,
    input: LlmDefaultsInput,
) -> Result<LlmDefaults, String> {
    let conn = state.db.lock().map_err(|error| error.to_string())?;
    let defaults = merge_llm_defaults(read_llm_defaults(&conn), input);
    write_llm_defaults(&conn, &defaults)?;
    Ok(defaults)
}

#[tauri::command]
fn llm_context_packet(
    state: tauri::State<'_, AppState>,
    input: LlmContextInput,
) -> Result<serde_json::Value, String> {
    let conn = state.db.lock().map_err(|error| error.to_string())?;
    let defaults = read_llm_defaults(&conn);
    llm_packet_from_visits(&conn, input, defaults)
}

#[tauri::command]
fn llm_history_summary(
    state: tauri::State<'_, AppState>,
    input: LlmContextInput,
) -> Result<serde_json::Value, String> {
    let conn = state.db.lock().map_err(|error| error.to_string())?;
    let defaults = read_llm_defaults(&conn);
    let response = visit_query(&conn, llm_search_input(&input, &defaults, 5000))?;
    Ok(history_summary_json(&response.visits, &defaults))
}

#[tauri::command]
fn llm_activity_patterns(
    state: tauri::State<'_, AppState>,
    input: LlmContextInput,
) -> Result<serde_json::Value, String> {
    let conn = state.db.lock().map_err(|error| error.to_string())?;
    let defaults = read_llm_defaults(&conn);
    let response = visit_query(&conn, llm_search_input(&input, &defaults, 5000))?;
    Ok(activity_patterns_json(&response.visits, defaults.peak_sensitivity))
}

#[tauri::command]
fn llm_history_slice(
    state: tauri::State<'_, AppState>,
    input: LlmContextInput,
) -> Result<serde_json::Value, String> {
    let conn = state.db.lock().map_err(|error| error.to_string())?;
    let defaults = read_llm_defaults(&conn);
    let detail_level = input
        .detail_level
        .clone()
        .unwrap_or_else(|| defaults.detail_level.clone());
    let limit = input.limit.unwrap_or(defaults.max_matches).clamp(0, defaults.max_matches);
    if limit == 0 {
        return Ok(serde_json::json!({
            "type": "chromium-history-llm-slice",
            "generatedAt": now_rfc3339(),
            "detailLevel": detail_level,
            "summary": history_summary_json(&[], &defaults),
            "activity": activity_patterns_json(&[], defaults.peak_sensitivity),
            "visits": []
        }));
    }
    let response = visit_query(&conn, llm_search_input(&input, &defaults, limit))?;
    Ok(serde_json::json!({
        "type": "chromium-history-llm-slice",
        "generatedAt": now_rfc3339(),
        "detailLevel": detail_level,
        "summary": history_summary_json(&response.visits, &defaults),
        "activity": activity_patterns_json(&response.visits, defaults.peak_sensitivity),
        "visits": response.visits.iter().map(|visit| compact_visit_json(visit, &detail_level)).collect::<Vec<_>>()
    }))
}

#[tauri::command]
fn export_context_packet(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    query: String,
) -> Result<String, String> {
    let conn = state.db.lock().map_err(|error| error.to_string())?;
    let defaults = read_llm_defaults(&conn);
    let packet = llm_packet_from_visits(
        &conn,
        LlmContextInput {
            query: Some(query.clone()),
            date_from: None,
            date_to: None,
            limit: None,
            include_matches: None,
            detail_level: None,
        },
        defaults,
    )?;
    let dir = export_dir(&app)?;
    fs::create_dir_all(&dir).map_err(|error| format!("Failed to create export directory: {error}"))?;
    let safe_query: String = query
        .chars()
        .map(|ch| if ch.is_ascii_alphanumeric() { ch } else { '-' })
        .collect::<String>()
        .trim_matches('-')
        .chars()
        .take(36)
        .collect();
    let name = if safe_query.is_empty() { "context".into() } else { safe_query };
    let path = dir.join(format!("history-context-{name}-{}.json", Utc::now().format("%Y%m%d%H%M%S")));
    fs::write(
        &path,
        serde_json::to_string_pretty(&packet).map_err(|error| error.to_string())?,
    )
    .map_err(|error| format!("Failed to write export: {error}"))?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
fn local_interface_info(app: AppHandle) -> Result<LocalInterfaceInfo, String> {
    Ok(LocalInterfaceInfo {
        db_path: db_path(&app)?.to_string_lossy().to_string(),
        export_dir: export_dir(&app)?.to_string_lossy().to_string(),
        read_only_queries: vec![
            "search_history({ query, dateFrom, dateTo, savedOnly, limit })".into(),
            "get_page_detail(pageId)".into(),
            "get_saved_context()".into(),
            "get_llm_defaults()".into(),
            "update_llm_defaults(input)".into(),
            "llm_history_summary(input)".into(),
            "llm_activity_patterns(input)".into(),
            "llm_history_slice(input)".into(),
            "llm_context_packet(input)".into(),
            "context_packet(query, limit)".into(),
            "export_context_packet(query)".into(),
        ],
        note: "Use compact, query-scoped context packets. Do not send the full local history by default.".into(),
    })
}

#[tauri::command]
fn create_agent_request(
    state: tauri::State<'_, AppState>,
    input: AgentRequestInput,
) -> Result<AgentRequest, String> {
    let conn = state.db.lock().map_err(|error| error.to_string())?;
    let suggested = serde_json::to_string(&input.suggested_paths).map_err(|error| error.to_string())?;
    conn.execute(
        r#"
        INSERT INTO agent_requests (title, mode, purpose, suggested_paths_json, access)
        VALUES (?1, ?2, ?3, ?4, ?5)
        "#,
        params![input.title, input.mode, input.purpose, suggested, input.access],
    )
    .map_err(|error| format!("Failed to create agent request: {error}"))?;
    agent_request(&conn, conn.last_insert_rowid())
}

#[tauri::command]
fn list_agent_requests(state: tauri::State<'_, AppState>) -> Result<Vec<AgentRequest>, String> {
    let conn = state.db.lock().map_err(|error| error.to_string())?;
    let mut stmt = conn
        .prepare("SELECT id FROM agent_requests ORDER BY created_at DESC LIMIT 50")
        .map_err(|error| error.to_string())?;
    let ids = stmt
        .query_map([], |row| row.get::<_, i64>(0))
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    ids.into_iter().map(|id| agent_request(&conn, id)).collect()
}

#[tauri::command]
fn resolve_agent_request(
    state: tauri::State<'_, AppState>,
    request_id: i64,
    selected_paths: Vec<String>,
    approved: bool,
) -> Result<AgentRequest, String> {
    let conn = state.db.lock().map_err(|error| error.to_string())?;
    let selected = serde_json::to_string(&selected_paths).map_err(|error| error.to_string())?;
    let status = if approved { "approved" } else { "rejected" };
    conn.execute(
        r#"
        UPDATE agent_requests
        SET selected_paths_json = ?1, status = ?2, resolved_at = ?3
        WHERE id = ?4
        "#,
        params![selected, status, now_rfc3339(), request_id],
    )
    .map_err(|error| format!("Failed to resolve agent request: {error}"))?;
    agent_request(&conn, request_id)
}

fn agent_request(conn: &Connection, id: i64) -> Result<AgentRequest, String> {
    conn.query_row(
        r#"
        SELECT id, title, mode, purpose, suggested_paths_json, access, status,
               selected_paths_json, created_at, resolved_at
        FROM agent_requests WHERE id = ?1
        "#,
        [id],
        |row| {
            let suggested: String = row.get(4)?;
            let selected: String = row.get(7)?;
            Ok(AgentRequest {
                id: row.get(0)?,
                title: row.get(1)?,
                mode: row.get(2)?,
                purpose: row.get(3)?,
                suggested_paths: serde_json::from_str(&suggested).unwrap_or_default(),
                access: row.get(5)?,
                status: row.get(6)?,
                selected_paths: serde_json::from_str(&selected).unwrap_or_default(),
                created_at: row.get(8)?,
                resolved_at: row.get(9)?,
            })
        },
    )
    .map_err(|error| format!("Failed to read agent request: {error}"))
}

#[cfg(windows)]
fn apply_dark_titlebar(app: &tauri::App) {
    use windows::Win32::Foundation::{COLORREF, HWND};
    use windows::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_CAPTION_COLOR, DWMWA_TEXT_COLOR,
    };

    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let Ok(handle) = window.hwnd() else {
        return;
    };
    let hwnd = HWND(handle.0 as _);
    let caption = COLORREF(0x0014_1210);
    let text = COLORREF(0x00f1_f0_ec);

    unsafe {
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_CAPTION_COLOR,
            &caption as *const _ as *const _,
            std::mem::size_of::<COLORREF>() as u32,
        );
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_BORDER_COLOR,
            &caption as *const _ as *const _,
            std::mem::size_of::<COLORREF>() as u32,
        );
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_TEXT_COLOR,
            &text as *const _ as *const _,
            std::mem::size_of::<COLORREF>() as u32,
        );
    }
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            #[cfg(windows)]
            apply_dark_titlebar(app);
            let conn = open_app_db(app.handle())?;
            app.manage(AppState { db: Mutex::new(conn) });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            context_packet,
            create_agent_request,
            delete_source,
            detect_profiles,
            exclude_profile,
            export_context_packet,
            get_page_detail,
            get_saved_context,
            import_profile,
            init_app,
            list_agent_requests,
            list_sites,
            list_sources,
            refresh_all_sources,
            agent_access_info,
            compact_for_agents,
            local_interface_info,
            get_llm_defaults,
            llm_activity_patterns,
            llm_context_packet,
            llm_history_slice,
            llm_history_summary,
            pick_profile_folder,
            remove_profile_exclusion,
            resolve_agent_request,
            search_history,
            set_source_excluded,
            update_llm_defaults,
            update_page_meta
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    // ---------------------------------------------------- import watermark --
    //
    // The incremental refresh converts a stored unix-ms watermark back into
    // Chromium's microsecond epoch to use as a query floor. Microseconds are
    // lost on the way in, so the roundtrip can only be checked for DIRECTION:
    // a floor that lands EARLIER re-reads a few rows the UNIQUE constraint then
    // discards, but a floor that lands LATER silently skips real visits.

    #[test]
    fn chrome_time_roundtrip_never_moves_the_floor_forward() {
        // Includes microsecond remainders 0..999 around a realistic 2026 value.
        let base: i64 = 13_800_000_000_000_000;
        for offset in [0, 1, 499, 500, 999, 1000, 123_456, 999_999] {
            let original = base + offset;
            let unix_ms = chrome_time_to_unix_ms(original);
            let floor = unix_ms_to_chrome_time(unix_ms);
            assert!(
                floor <= original,
                "floor {floor} moved past original {original}; visits at the boundary would be skipped",
            );
            assert!(
                original - floor < 1000,
                "floor {floor} slipped more than a millisecond behind {original}",
            );
        }
    }

    #[test]
    fn chrome_time_converts_a_known_instant() {
        // 2026-01-01T00:00:00Z == 1767225600000 unix ms.
        let unix_ms = 1_767_225_600_000;
        assert_eq!(chrome_time_to_unix_ms(unix_ms_to_chrome_time(unix_ms)), unix_ms);
    }

    #[test]
    fn chrome_time_handles_the_epoch_and_negatives() {
        assert_eq!(chrome_time_to_unix_ms(0), -CHROME_EPOCH_TO_UNIX_MS);
        // div_euclid, not integer division: a pre-1970 value must round down,
        // never toward zero, or the floor would move forward again.
        assert_eq!(chrome_time_to_unix_ms(-1), -CHROME_EPOCH_TO_UNIX_MS - 1);
    }

    // ------------------------------------------------------- window bounds --

    #[test]
    fn local_day_bounds_are_open_on_a_missing_side() {
        let (lo, hi) = local_day_bounds(None, None);
        assert_eq!((lo, hi), (i64::MIN, i64::MAX));
        let (lo, _) = local_day_bounds(Some("2026-03-01"), None);
        assert!(lo > i64::MIN);
        let (_, hi) = local_day_bounds(None, Some("2026-03-01"));
        assert!(hi < i64::MAX);
    }

    #[test]
    fn local_day_bounds_cover_the_whole_end_day() {
        let (lo, hi) = local_day_bounds(Some("2026-03-01"), Some("2026-03-01"));
        assert!(hi > lo, "a single-day window must not be empty");
        // 24h minus the last millisecond.
        assert_eq!(hi - lo, 86_400_000 - 1);
    }

    #[test]
    fn local_day_bounds_ignore_unparseable_dates() {
        // A malformed date must open that side, never produce a garbage instant.
        assert_eq!(local_day_bounds(Some("not-a-date"), None).0, i64::MIN);
        assert_eq!(local_day_bounds(Some(""), None).0, i64::MIN);
        assert_eq!(local_day_bounds(None, Some("2026-13-45")).1, i64::MAX);
    }

    #[test]
    fn local_day_bounds_tolerate_a_reversed_range() {
        // The UI can produce from > to. It must yield an empty window, not panic.
        let (lo, hi) = local_day_bounds(Some("2026-06-01"), Some("2026-01-01"));
        assert!(lo > hi, "a reversed range should select nothing");
    }

    // -------------------------------------------------------------- domains --

    #[test]
    fn domain_for_strips_www_and_survives_junk() {
        assert_eq!(domain_for("https://www.example.com/a?b=c"), "example.com");
        assert_eq!(domain_for("http://sub.example.co.uk/"), "sub.example.co.uk");
        assert_eq!(domain_for("not a url"), "");
        assert_eq!(domain_for(""), "");
        // Non-web schemes have no host and must not become a fake domain.
        assert_eq!(domain_for("about:blank"), "");
        assert_eq!(domain_for("file:///C:/tmp/x.html"), "");
    }

    #[test]
    fn parent_domain_for_groups_ordinary_domains() {
        assert_eq!(parent_domain_for("example.com"), "example.com");
        assert_eq!(parent_domain_for("mail.google.com"), "google.com");
        assert_eq!(parent_domain_for("a.b.c.example.com"), "example.com");
        assert_eq!(parent_domain_for("localhost"), "localhost");
        assert_eq!(parent_domain_for(""), "");
    }

    #[test]
    fn parent_domain_for_is_wrong_on_multi_part_public_suffixes() {
        // KNOWN LIMITATION, asserted so it is a decision and not a surprise:
        // "last two labels" has no public-suffix list behind it, so every
        // *.co.uk site collapses into one bogus "co.uk" group on the Sites tab.
        assert_eq!(parent_domain_for("news.bbc.co.uk"), "co.uk");
        assert_eq!(parent_domain_for("shop.amazon.co.jp"), "co.jp");
        // Single-label suffixes, which is nearly all of this database, are fine.
        assert_eq!(parent_domain_for("posti.fi"), "posti.fi");
    }

    // ------------------------------------------------ hermes exclusion list --
    //
    // Must agree with readExcludes() in hermes-tools/lib/browsing.mjs, or the
    // app reports a different redaction picture than the reader applies.

    #[test]
    fn browse_excludes_match_the_reader_parser() {
        let dir = std::env::temp_dir().join(format!("cht-excludes-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("browse-exclude.txt");
        std::fs::write(
            &file,
            "# a comment\n\
             \n\
             Example.COM\n\
             *.bank.fi\n\
             trailing.fi   # inline comment\n\
             \t\n\
             *.*.weird.fi\n",
        )
        .unwrap();

        let parsed = read_browse_excludes(&file);
        assert_eq!(
            parsed,
            vec![
                "example.com".to_string(),   // lowercased
                "bank.fi".to_string(),       // one leading "*." removed
                "trailing.fi".to_string(),   // inline comment stripped
                "*.weird.fi".to_string(),    // only ONE "*." removed, as in JS
            ],
            "comments, blanks, case and the single *. strip must all match the reader",
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn browse_excludes_absent_file_is_empty_not_an_error() {
        assert!(read_browse_excludes(&PathBuf::from("nope-does-not-exist.txt")).is_empty());
    }

    // ----------------------------------------------------------- manifest --

    #[test]
    fn iso_utc_seconds_matches_the_readers_format() {
        // timeline.mjs prints new Date(ms).toISOString().slice(0, 19).
        assert_eq!(
            iso_utc_seconds(1_767_225_600_000).as_deref(),
            Some("2026-01-01T00:00:00"),
        );
        assert_eq!(iso_utc_seconds(0).as_deref(), Some("1970-01-01T00:00:00"));
    }

    #[test]
    fn normalize_url_only_trims() {
        assert_eq!(normalize_url("  https://x.test/a  "), "https://x.test/a");
    }

    #[test]
    fn base64_encode_matches_known_vectors() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
        assert_eq!(base64_encode(&[0x00, 0xff, 0x10]), "AP8Q");
    }
}
