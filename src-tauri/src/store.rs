//! Where the history comes from: the user's permanent store, and the browsers themselves.
//!
//! The store is `~/hermes-browsing/visits.db`, filled every hour from every browser the user
//! browses in and never thinned out (hermes-tools/lib/visitstore.mjs). It is read here through
//! its view `history`, which is the part of it that is promised to stay, and never written.
//! What is newer than its last hour is read from the browsers' own files.

use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Read,
    path::{Path, PathBuf},
};

/// The browsers of this account and where each keeps its profiles. ouroborOS is the user's own
/// Chromium build and lives in Chromium's folder.
pub fn browser_roots() -> Vec<(&'static str, PathBuf)> {
    let Some(local) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) else {
        return Vec::new();
    };
    [
        ("ouroborOS", "Chromium"),
        ("BrowserOS", "BrowserOS"),
        ("Vivaldi", "Vivaldi"),
        ("Chrome", "Google\\Chrome"),
        ("Edge", "Microsoft\\Edge"),
    ]
    .map(|(browser, folder)| (browser, local.join(folder).join("User Data")))
    .into()
}

pub fn store_file() -> Option<PathBuf> {
    let file = PathBuf::from(std::env::var_os("USERPROFILE")?).join("hermes-browsing").join("visits.db");
    file.is_file().then_some(file)
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreReport {
    pub inserted_visits: usize,
}

/// Save one visit. A visit is a page at a millisecond, whichever source it comes from: the
/// store and a browser's own file both have most of them, and ouroborOS's profile began as a
/// copy of BrowserOS's. False if it was here already.
pub fn add_visit(
    conn: &Connection,
    source_id: i64,
    browser_visit_id: i64,
    (url, title): (&str, &str),
    visit_time_ms: i64,
    transition_code: i64,
) -> rusqlite::Result<bool> {
    let page_id: i64 = conn
        .prepare_cached(
            "INSERT INTO pages (url, normalized_url, title, domain, first_visit_ms, last_visit_ms, visit_count)
             VALUES (?1, ?2, ?3, ?4, ?5, ?5, 0)
             ON CONFLICT(url) DO UPDATE SET
                title = CASE WHEN excluded.title <> '' THEN excluded.title ELSE pages.title END,
                domain = CASE WHEN excluded.domain <> '' THEN excluded.domain ELSE pages.domain END,
                first_visit_ms = MIN(COALESCE(pages.first_visit_ms, excluded.first_visit_ms), excluded.first_visit_ms),
                last_visit_ms = MAX(COALESCE(pages.last_visit_ms, excluded.last_visit_ms), excluded.last_visit_ms)
             RETURNING id",
        )?
        .query_row(
            params![url, crate::normalize_url(url), title, crate::domain_for(url), visit_time_ms],
            |row| row.get(0),
        )?;
    let changed = conn
        .prepare_cached(
            "INSERT OR IGNORE INTO visits (source_id, page_id, browser_visit_id, visit_time_ms, transition_code)
             SELECT ?1, ?2, ?3, ?4, ?5
             WHERE NOT EXISTS (SELECT 1 FROM visits WHERE page_id = ?2 AND visit_time_ms = ?4)",
        )?
        .execute(params![source_id, page_id, browser_visit_id, visit_time_ms, transition_code])?;
    Ok(changed > 0)
}

/// Take in every visit of the store that is not here yet. All of it is compared each time, not
/// only what is newer: the store also grows backwards, when an old backup is added to it.
pub fn import_store(conn: &mut Connection, file: &Path) -> Result<StoreReport, String> {
    let fail = |error: rusqlite::Error| format!("Failed to read the history store: {error}");
    let store = Connection::open_with_flags(file, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(fail)?;
    let tx = conn.transaction().map_err(fail)?;

    let mut pages: HashMap<String, i64> = HashMap::new();
    let mut here: HashSet<(i64, i64)> = HashSet::new();
    {
        let mut stmt = tx.prepare("SELECT url, id FROM pages").map_err(fail)?;
        for page in stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?))).map_err(fail)? {
            let (url, id) = page.map_err(fail)?;
            pages.insert(url, id);
        }
        let mut stmt = tx.prepare("SELECT page_id, visit_time_ms FROM visits").map_err(fail)?;
        for visit in stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?))).map_err(fail)? {
            here.insert(visit.map_err(fail)?);
        }
    }

    let mut report = StoreReport::default();
    let mut sources: HashMap<(String, String), Option<i64>> = HashMap::new();
    let mut touched: HashSet<String> = HashSet::new();
    // Browsers number their visits from 1 up. These have no number, so they count down from -1.
    let mut number: i64 = tx
        .query_row("SELECT MIN(0, COALESCE(MIN(browser_visit_id), 0)) FROM visits", [], |row| row.get(0))
        .map_err(fail)?;
    {
        let mut stmt = store
            .prepare("SELECT t_us, url, title, browser, profile, transition FROM history ORDER BY t_us")
            .map_err(fail)?;
        let mut rows = stmt.query([]).map_err(fail)?;
        while let Some(row) = rows.next().map_err(fail)? {
            let ms = row.get::<_, i64>(0).map_err(fail)?.div_euclid(1000);
            let url = row.get_ref(1).map_err(fail)?.as_str().unwrap_or_default();
            if pages.get(url).is_some_and(|page| here.contains(&(*page, ms))) {
                continue;
            }
            let key = (row.get(3).map_err(fail)?, row.get(4).map_err(fail)?);
            let source = match sources.get(&key) {
                Some(known) => *known,
                None => {
                    let source = source_for(&tx, &key.0, &key.1).map_err(fail)?;
                    sources.insert(key, source);
                    source
                }
            };
            let Some(source) = source else { continue };
            let title = row.get_ref(2).map_err(fail)?.as_str().unwrap_or_default();
            number -= 1;
            if add_visit(&tx, source, number, (url, title), ms, row.get(5).map_err(fail)?).map_err(fail)? {
                report.inserted_visits += 1;
                touched.insert(url.to_string());
            }
        }
    }
    for url in &touched {
        tx.prepare_cached("UPDATE pages SET visit_count = (SELECT COUNT(*) FROM visits WHERE page_id = pages.id) WHERE url = ?1")
            .and_then(|mut stmt| stmt.execute([url]))
            .map_err(fail)?;
    }
    for source in sources.values().flatten() {
        tx.execute("UPDATE sources SET last_import_at = ?1 WHERE id = ?2", params![crate::now_rfc3339(), source])
            .map_err(fail)?;
    }
    tx.commit().map_err(fail)?;
    Ok(report)
}

/// The source a browser's profile has here, made if need be. None if the user took it out.
fn source_for(conn: &Connection, browser: &str, profile: &str) -> rusqlite::Result<Option<i64>> {
    let folder = browser_roots()
        .into_iter()
        .find(|(name, _)| *name == browser)
        .map_or_else(|| PathBuf::from("hermes-browsing").join(browser), |(_, root)| root)
        .join(profile);
    let path = folder.to_string_lossy().to_string();
    let out = conn
        .query_row("SELECT 1 FROM excluded_profiles WHERE profile_path = ?1", [&path], |_| Ok(()))
        .optional()?;
    if out.is_some() {
        return Ok(None);
    }
    conn.execute(
        "INSERT INTO sources (browser, profile_name, profile_path, history_path) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(profile_path) DO NOTHING",
        params![browser, profile, path, folder.join("History").to_string_lossy()],
    )?;
    conn.query_row("SELECT id FROM sources WHERE profile_path = ?1", [&path], |row| row.get(0)).map(Some)
}

fn beside(file: &Path, ending: &str) -> PathBuf {
    PathBuf::from(format!("{}{ending}", file.to_string_lossy()))
}

/// Size and time of a browser's database with its side files: the same means nothing new.
pub fn file_mark(file: &Path) -> String {
    ["", "-wal", "-journal"]
        .map(|ending| {
            fs::metadata(beside(file, ending)).map_or("-".into(), |about| {
                let time = about.modified().ok().and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok());
                format!("{}:{}", about.len(), time.unwrap_or_default().as_millis())
            })
        })
        .join("|")
}

/// Copy a database its browser has open. ouroborOS and BrowserOS keep the newest visits in a
/// log beside the file until they fold it in; a fold while copying would pair an old file with
/// a new log, so the copy is taken again if the file or the start of the log has changed.
/// Open the copy for writing: SQLite may have to roll back what the browser had half done.
pub fn copy_live(file: &Path, copy: &Path) -> std::io::Result<()> {
    let state = || {
        let mut start = [0u8; 32];
        let _ = fs::File::open(beside(file, "-wal")).and_then(|mut log| log.read_exact(&mut start));
        (fs::metadata(file).and_then(|about| about.modified()).ok(), start)
    };
    for attempt in 1.. {
        let before = state();
        fs::copy(file, copy)?;
        for ending in ["-wal", "-journal"] {
            let _ = fs::remove_file(beside(copy, ending));
            if fs::metadata(beside(file, ending)).is_ok_and(|about| about.len() > 0) {
                let _ = fs::copy(beside(file, ending), beside(copy, ending));
            }
        }
        if state() == before {
            break;
        }
        if attempt == 3 {
            // The file alone is whole, only behind.
            let _ = fs::remove_file(beside(copy, "-wal"));
            break;
        }
    }
    Ok(())
}

pub fn remove_copy(copy: &Path) {
    for ending in ["", "-wal", "-shm", "-journal"] {
        let _ = fs::remove_file(beside(copy, ending));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("cht-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(&folder).unwrap();
        folder
    }

    fn app_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::init_db(&conn).unwrap();
        conn
    }

    /// A store as visitstore.mjs shows it: only the view's columns matter here.
    fn store(file: &Path, visits: &[(i64, &str, &str, &str)]) {
        let conn = Connection::open(file).unwrap();
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             CREATE TABLE IF NOT EXISTS history (t_us INTEGER, url TEXT, title TEXT, browser TEXT, profile TEXT, transition INTEGER);",
        )
        .unwrap();
        for (t_us, url, title, browser) in visits {
            conn.execute("INSERT INTO history VALUES (?1, ?2, ?3, ?4, 'Default', 0)", params![t_us, url, title, browser]).unwrap();
        }
    }

    fn count(conn: &Connection, sql: &str) -> i64 {
        conn.query_row(sql, [], |row| row.get(0)).unwrap()
    }

    #[test]
    fn the_store_adds_what_is_missing_and_nothing_twice() {
        let folder = folder("store");
        let file = folder.join("visits.db");
        let mut conn = app_db();
        // Imported from Vivaldi's own file before there was a store: whole milliseconds.
        let vivaldi = source_for(&conn, "Vivaldi", "Default").unwrap().unwrap();
        assert!(add_visit(&conn, vivaldi, 7, ("https://a.fi/", "A"), 1_000, 0).unwrap());
        store(&file, &[
            (1_000_400, "https://a.fi/", "A", "Vivaldi"),
            // Two pages of a redirect share a time.
            (2_000_000, "https://a.fi/", "", "BrowserOS"),
            (2_000_000, "https://b.fi/", "B", "BrowserOS"),
            (3_000_000, "https://b.fi/", "B now", "ouroborOS"),
        ]);
        assert_eq!(import_store(&mut conn, &file).unwrap().inserted_visits, 3);
        assert_eq!(import_store(&mut conn, &file).unwrap().inserted_visits, 0, "a second time adds nothing");
        // Grown at both ends.
        store(&file, &[(500_000, "https://old.fi/", "", "Vivaldi"), (4_000_000, "https://a.fi/", "", "ouroborOS")]);
        assert_eq!(import_store(&mut conn, &file).unwrap().inserted_visits, 2);
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM visits"), 6);
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM sources"), 3);
        assert_eq!(count(&conn, "SELECT visit_count FROM pages WHERE url = 'https://a.fi/'"), 3);
        let title: String = conn.query_row("SELECT title FROM pages WHERE url = 'https://b.fi/'", [], |row| row.get(0)).unwrap();
        assert_eq!(title, "B now");
        // The same visit out of ouroborOS's own file, with its own number.
        let own = source_for(&conn, "ouroborOS", "Default").unwrap().unwrap();
        assert!(!add_visit(&conn, own, 99, ("https://b.fi/", "B now"), 3_000, 0).unwrap());
        fs::remove_dir_all(folder).ok();
    }

    #[test]
    fn a_source_that_was_taken_out_stays_out() {
        let folder = folder("out");
        let file = folder.join("visits.db");
        let mut conn = app_db();
        store(&file, &[(1_000_000, "https://a.fi/", "A", "Edge"), (2_000_000, "https://a.fi/", "A", "Vivaldi")]);
        let edge = browser_roots().into_iter().find(|(name, _)| *name == "Edge").unwrap().1.join("Default");
        conn.execute("INSERT INTO excluded_profiles (profile_path) VALUES (?1)", [edge.to_string_lossy()]).unwrap();
        assert_eq!(import_store(&mut conn, &file).unwrap().inserted_visits, 1);
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM sources WHERE browser = 'Edge'"), 0);
        fs::remove_dir_all(folder).ok();
    }

    #[test]
    fn a_copy_has_what_is_still_in_the_log() {
        let folder = folder("log");
        let (file, copy) = (folder.join("History"), folder.join("copy.sqlite"));
        let browser = Connection::open(&file).unwrap();
        browser.execute_batch("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; CREATE TABLE visits (id INTEGER);").unwrap();
        let empty = file_mark(&file);
        browser.execute_batch("INSERT INTO visits VALUES (1), (2);").unwrap();
        assert_ne!(file_mark(&file), empty, "a visit that is only in the log is a change");
        copy_live(&file, &copy).unwrap();
        let read = Connection::open(&copy).unwrap();
        assert_eq!(count(&read, "SELECT COUNT(*) FROM visits"), 2);
        drop(read);
        remove_copy(&copy);
        assert!(!copy.exists() && !beside(&copy, "-wal").exists());
        drop(browser);
        fs::remove_dir_all(folder).ok();
    }
}
