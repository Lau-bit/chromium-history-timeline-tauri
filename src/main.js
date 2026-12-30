import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import "./styles.css";
import { CATEGORIES, dayCount, eras, escapeHtml, formatCount, formatRange, pageEnd, pageStart, periodRange, periodTitle, periods, plural, ranked, visitsBetween } from "./history.js";
import { renderLong } from "./longview.js";
import { createRange } from "./range.js";
import { eraNames } from "./eras.js";
import { createBars } from "./bars.js";
import { startAbcTests } from "./looks-abc.js";

const app = document.querySelector("#app");
const PERIOD_PAGE = { day: 14, week: 12, month: 12, year: 12 };
// Where a click on a period leads: into it, one step finer.
const FINER = { year: "month", month: "day", week: "day", day: "2d" };
const MODE_KEY = "timeline-mode";
const VISITS_AT_ONCE = 20000;
// All shows this many days by the hour, more by the day.
const HOURLY_DAYS = 7;

const state = {
  tab: "timeline",
  timelineMode: localStorage.getItem(MODE_KEY) || "all",
  summary: null,
  profiles: [],
  sources: [],
  history: null, // the overview of every visit the filters let through
  overview: null, // the same within the dates of the open tab
  overviewFor: "",
  // The All view goes into any stretch of time without taking the other tabs along: its dates are
  // its own, "" for an open end. `near` is the day last looked at, `visits` the single ones of a few
  // days, `listed` the hour whose pages are shown.
  all: { from: "", to: "", near: "", visits: null, listed: null },
  eras: [], // the main browser of each time, whatever is searched for
  visits: [], // the days on the open 2D or List page
  visitsFor: "",
  favicons: new Map(),
  selectedPageId: null,
  detail: null,
  saved: [],
  sites: [],
  agentRequests: [],
  agentAccess: null,
  llmDefaults: null,
  status: "Ready",
  filters: { query: "", dateFrom: "", dateTo: "", savedOnly: false, browser: "all", category: "all", domainKind: "all" },
  settings: { showFavicons: true, persistentLabels: false, density: "comfortable", laneCount: 7, jitter: true, colorBy: "domain", peakHours: false, peakSensitivity: 62 },
  timelinePage: {},
  sitesCoverage: null,
  siteView: {
    query: "",
    sort: "visits",
    dir: "desc",
    group: "parent",
    browser: "all",
    domainKind: "all",
    minVisits: 0,
    savedOnly: false,
    limit: 150,
    expand: false,
    showLegend: true
  }
};

app.innerHTML = `
  <main class="workspace">
    <div class="top-line">
      <button type="button" id="said" class="said" aria-expanded="false" aria-controls="bars" title="Sections, search and menus (Ctrl+F: search)"></button>
      <button type="button" id="said-dates" class="said" aria-expanded="false" aria-controls="range" title="Pick other dates"></button>
      <div id="status" class="status" role="status"></div>
      <div class="mode-toggle" aria-label="Timeline mode">
        <button data-timeline-mode="all" title="The whole date range in one picture">All</button>
        <button data-timeline-mode="year" title="A summary card per year">Year</button>
        <button data-timeline-mode="month" title="A summary card per month">Month</button>
        <button data-timeline-mode="week" title="A summary card per week">Week</button>
        <button data-timeline-mode="day" title="A summary card per day">Day</button>
        <button data-timeline-mode="2d" title="Every visit as a dot, one 00-24 scale per day">2D</button>
        <button data-timeline-mode="list" title="Chronological visit list grouped by day and session">List</button>
      </div>
    </div>
    <div id="bars" class="bars">
      <header class="toolbar">
        <div class="browser-controls">
          <div class="toolbar-brand">
            <div class="mark">HT</div>
            <strong>History</strong>
          </div>
          <div class="searchbox">
            <input id="search" placeholder="Search title, URL, domain, date..." />
          </div>
          <label class="check" title="Show only pages you intentionally saved: pinned pages, tagged pages, or pages with notes."><input id="saved-only" type="checkbox" /> saved</label>
          <button id="run-search" title="Run the current search and date filters">Search</button>
          <button id="refresh" title="Fetch what is new in the browsers, up to now">Refresh</button>
        </div>
        <div class="ribbon-row">
          <nav class="tabs" aria-label="History browser sections">
            <button data-tab="timeline" class="active" title="Browse visits over time">Timeline</button>
            <button data-tab="saved" title="Pages with pins, tags, or notes">Saved Context</button>
            <button data-tab="sites" title="All domains and subdomains, grouped and sortable">Sites</button>
            <button data-tab="sources" title="Imported browser profiles and source controls">Sources</button>
            <button data-tab="agent" title="Reusable local agent permission/request workflow">Agent Requests</button>
            <button data-tab="interface" title="Local JSON context packet interface">Local Interface</button>
          </nav>
          <div class="ribbon-tools">
            <details class="ribbon-panel">
              <summary title="Import the history of one browser profile">Import</summary>
              <div class="ribbon-panel-body">
                <div class="stack">
                  <button id="detect-profiles" title="Find the browser profiles on this Windows account">Detect browsers</button>
                  <button id="pick-profile" title="Manually choose a Chromium profile folder containing a History file">Select Profile Folder</button>
                </div>
                <div id="profile-list" class="profile-list"></div>
              </div>
            </details>
            <details class="ribbon-panel">
              <summary title="Counts for the local app database">Database</summary>
              <div class="ribbon-panel-body">
                <dl id="summary" class="summary"></dl>
              </div>
            </details>
            <details class="ribbon-panel">
              <summary title="Additional filtering and categorization controls">Filters</summary>
              <div class="ribbon-panel-body ribbon-form">
                <label>Browser
                  <select id="filter-browser">
                    <option value="all">All browsers</option>
                  </select>
                </label>
                <label>Category
                  <select id="filter-category">
                    <option value="all">All categories</option>
                    <option value="saved">Saved or pinned</option>
                    <option value="tagged">Tagged</option>
                    <option value="noted">With notes</option>
                    <option value="search">Search/content</option>
                    <option value="media">Media</option>
                    <option value="dev">Development</option>
                    <option value="shopping">Shopping/finance</option>
                  </select>
                </label>
                <label>Domain type
                  <select id="filter-domain-kind">
                    <option value="all">All domains</option>
                    <option value="root">Root domains</option>
                    <option value="subdomain">Subdomains</option>
                  </select>
                </label>
              </div>
            </details>
            <details class="ribbon-panel">
              <summary title="Timeline display and graph behavior settings">Settings</summary>
              <div class="ribbon-panel-body ribbon-form">
                <label class="check"><input id="setting-favicons" type="checkbox" checked /> site icons on graph</label>
                <label class="check"><input id="setting-labels" type="checkbox" /> persistent graph labels</label>
                <label class="check"><input id="setting-peak-hours" type="checkbox" /> peak hours estimate</label>
                <label>Peak sensitivity <span id="peak-sensitivity-value">62%</span>
                  <input id="setting-peak-sensitivity" type="range" min="30" max="90" step="2" value="62" />
                </label>
                <label class="check"><input id="setting-jitter" type="checkbox" checked /> reduce dot overlap</label>
                <label>Timeline density
                  <select id="setting-density">
                    <option value="compact">Compact</option>
                    <option value="comfortable" selected>Comfortable</option>
                    <option value="roomy">Roomy</option>
                  </select>
                </label>
                <label>2D lanes
                  <select id="setting-lanes">
                    <option value="5">Top 5 domains</option>
                    <option value="7" selected>Top 7 domains</option>
                    <option value="10">Top 10 domains</option>
                    <option value="14">Top 14 domains</option>
                  </select>
                </label>
                <label>Dot color
                  <select id="setting-color">
                    <option value="domain">By domain</option>
                    <option value="browser">By browser</option>
                    <option value="category">By category</option>
                  </select>
                </label>
              </div>
            </details>
          </div>
        </div>
      </header>

      <div id="range" class="range-row"></div>
    </div>
    <div id="view" class="view"></div>
  </main>

  <aside class="detail">
    <div id="detail-view"></div>
  </aside>
`;

const els = {
  view: document.querySelector("#view"),
  status: document.querySelector("#status"),
  profileList: document.querySelector("#profile-list"),
  summary: document.querySelector("#summary"),
  detail: document.querySelector("#detail-view"),
  search: document.querySelector("#search"),
  range: document.querySelector("#range"),
  savedOnly: document.querySelector("#saved-only"),
  filterBrowser: document.querySelector("#filter-browser"),
  filterCategory: document.querySelector("#filter-category"),
  filterDomainKind: document.querySelector("#filter-domain-kind"),
  settingFavicons: document.querySelector("#setting-favicons"),
  settingLabels: document.querySelector("#setting-labels"),
  settingPeakHours: document.querySelector("#setting-peak-hours"),
  settingPeakSensitivity: document.querySelector("#setting-peak-sensitivity"),
  peakSensitivityValue: document.querySelector("#peak-sensitivity-value"),
  settingJitter: document.querySelector("#setting-jitter"),
  settingDensity: document.querySelector("#setting-density"),
  settingLanes: document.querySelector("#setting-lanes"),
  settingColor: document.querySelector("#setting-color")
};

function setStatus(message) {
  state.status = message;
  els.status.textContent = message;
}

function compactUrl(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname}${parsed.pathname}`.replace(/^www\./, "").slice(0, 96);
  } catch {
    return String(url).slice(0, 96);
  }
}

function tagList(tags) {
  if (!tags?.length) return "";
  return `<div class="tags">${tags.map((tag) => `<span>${escapeHtml(tag)}</span>`).join("")}</div>`;
}

function renderShell() {
  document.querySelectorAll("[data-tab]").forEach((button) => {
    button.classList.toggle("active", button.dataset.tab === state.tab);
  });
  document.querySelectorAll("[data-timeline-mode]").forEach((button) => {
    button.classList.toggle("active", button.dataset.timelineMode === state.timelineMode);
  });

  els.summary.innerHTML = `
    <dt>Visits</dt><dd>${state.summary?.totalVisits ?? 0}</dd>
    <dt>Pages</dt><dd>${state.summary?.totalPages ?? 0}</dd>
    <dt>Saved</dt><dd>${state.summary?.savedCount ?? 0}</dd>
    <dt>Sources</dt><dd>${state.sources.length}</dd>
  `;
  renderFilterOptions();
  els.filterBrowser.value = state.filters.browser;
  els.filterCategory.value = state.filters.category;
  els.filterDomainKind.value = state.filters.domainKind;
  els.settingFavicons.checked = state.settings.showFavicons;
  els.settingLabels.checked = state.settings.persistentLabels;
  els.settingPeakHours.checked = state.settings.peakHours;
  els.settingPeakSensitivity.value = String(state.settings.peakSensitivity);
  els.peakSensitivityValue.textContent = `${state.settings.peakSensitivity}%`;
  els.settingJitter.checked = state.settings.jitter;
  els.settingDensity.value = state.settings.density;
  els.settingLanes.value = String(state.settings.laneCount);
  els.settingColor.value = state.settings.colorBy;

  renderProfiles();
  renderDetail();
  els.range.hidden = !["timeline", "sites"].includes(state.tab);
  range.render();
  saySummary();
  if (state.tab === "timeline") renderTimeline();
  if (state.tab === "saved") renderSaved();
  if (state.tab === "sites") renderSitesKeepingFocus();
  if (state.tab === "sources") renderSources();
  if (state.tab === "agent") renderAgent();
  if (state.tab === "interface") renderInterface();
  els.status.textContent = state.status;
}

/// The line on top: the open section and its dates, or the ones being picked.
function saySummary(picking) {
  const section = document.querySelector("[data-tab].active")?.textContent ?? "";
  const { from, to } = picking ?? shownDates();
  bars.say(section, els.range.hidden || !from ? {} : { from, to, visits: visitsBetween(state.history, from, to) });
}

function renderFilterOptions() {
  const browsers = [...new Set(state.sources.map((source) => source.browser).filter(Boolean))].sort();
  const current = els.filterBrowser.value || state.filters.browser;
  els.filterBrowser.innerHTML = `<option value="all">All browsers</option>${browsers.map((browser) => (
    `<option value="${escapeHtml(browser)}">${escapeHtml(browser)}</option>`
  )).join("")}`;
  els.filterBrowser.value = browsers.includes(current) ? current : "all";
}

function renderProfiles() {
  if (!state.profiles.length) {
    els.profileList.innerHTML = `<p class="muted">No detected profiles yet.</p>`;
    return;
  }
  els.profileList.innerHTML = state.profiles.map((profile, index) => `
    <div class="profile ${profile.excluded ? "disabled" : ""}">
      <div>
        <strong>${escapeHtml(profile.browser)} / ${escapeHtml(profile.profileName)}</strong>
        <span>${escapeHtml(profile.path)}</span>
      </div>
      <div class="row-actions">
        <button data-import-profile="${index}" ${profile.excluded ? "disabled" : ""} title="Copy and import this profile's local browser history into the app database">Import</button>
        <button data-toggle-exclusion="${index}" title="${profile.excluded ? "Allow this profile to be imported again" : "Hide this profile from import suggestions"}">${profile.excluded ? "Allow" : "Exclude"}</button>
      </div>
    </div>
  `).join("");
}

function groupVisits(visits) {
  const byDay = new Map();
  for (const visit of visits) {
    if (!byDay.has(visit.day)) byDay.set(visit.day, new Map());
    const day = byDay.get(visit.day);
    if (!day.has(visit.sessionKey)) day.set(visit.sessionKey, []);
    day.get(visit.sessionKey).push(visit);
  }
  return byDay;
}

function faviconHtml(item, className = "favicon") {
  if (state.settings.showFavicons && item.favicon) {
    return `<img class="${className}" src="${item.favicon}" alt="" loading="lazy" />`;
  }
  const initial = (item.domain || item.title || "?").trim().charAt(0).toUpperCase() || "?";
  return `<span class="${className} favicon-fallback">${escapeHtml(initial)}</span>`;
}

function localDateParts(ms) {
  const date = new Date(ms);
  return {
    year: date.getFullYear(),
    month: date.getMonth(),
    day: date.getDate(),
    weekday: date.getDay(),
    hour: date.getHours()
  };
}

function dayStartMs(dayKey) {
  const [year, month, day] = String(dayKey).split("-").map(Number);
  return new Date(year, (month || 1) - 1, day || 1, 0, 0, 0, 0).getTime();
}

function formatHour(hour) {
  return `${String(hour).padStart(2, "0")}:00`;
}

function hourCounts(visits) {
  const counts = Array.from({ length: 24 }, () => 0);
  for (const visit of visits) counts[localDateParts(visit.visitTimeMs).hour] += 1;
  return counts;
}

function peakHourEstimate(visits) {
  const counts = hourCounts(visits);
  const smoothed = counts.map((count, hour) => {
    const prev = counts[(hour + 23) % 24] * 0.35;
    const next = counts[(hour + 1) % 24] * 0.35;
    return count + prev + next;
  });
  const max = Math.max(1, ...smoothed);
  const threshold = max * (state.settings.peakSensitivity / 100);
  const peakHours = smoothed
    .map((value, hour) => ({ hour, value, raw: counts[hour], peak: value >= threshold && counts[hour] > 0 }))
    .filter((item) => item.peak);
  const windows = [];
  for (const item of peakHours) {
    const last = windows.at(-1);
    if (last && item.hour === last.end + 1) {
      last.end = item.hour;
      last.raw += item.raw;
      last.intensity = Math.max(last.intensity, item.value);
    } else {
      windows.push({ start: item.hour, end: item.hour, raw: item.raw, intensity: item.value });
    }
  }
  const coverage = peakHours.reduce((total, item) => total + item.raw, 0);
  const confidence = Math.round(Math.min(99, Math.max(0, (coverage / Math.max(1, visits.length)) * 70 + (peakHours.length / 24) * 30)));
  return { counts, smoothed, max, threshold, windows, coverage, confidence };
}

function peakSummary(estimate, totalVisits) {
  if (!estimate.windows.length) return "No peak window at this sensitivity";
  const windows = estimate.windows
    .map((window) => `${formatHour(window.start)}-${formatHour(Math.min(24, window.end + 1))}`)
    .join(", ");
  return `${windows} · ${estimate.coverage}/${totalVisits} visits · ${estimate.confidence}% signal`;
}

function renderTimeline() {
  const mode = state.timelineMode;
  // All keeps its steps to other dates on screen, also where there is nothing.
  if (!state.overview?.days.length && !(mode === "all" && state.history?.days.length)) {
    const outside = state.history?.days.length;
    els.view.innerHTML = `
      <section class="empty">
        <h2>${outside ? "No visits on these dates" : state.summary?.totalVisits ? "No visits match" : "No visits loaded"}</h2>
        <p>${outside ? "Choose All dates in the row of dates on top to see the whole history."
          : state.summary?.totalVisits ? "Nothing in the history fits this search and these filters."
          : "Press Refresh to fetch it from the browsers, or import a profile yourself."}</p>
      </section>
    `;
    return;
  }
  if (mode === "all") renderAll();
  else if (mode === "list") renderTimelineList(state.visits);
  else if (mode === "2d") renderTimeline2d(state.visits);
  else renderAggregateTimeline(mode);
}

const inAll = () => state.tab === "timeline" && state.timelineMode === "all";
/// The range of the open tab, "" for an open end. All has its own, the others share one.
const dates = () => (inAll() ? { from: state.all.from, to: state.all.to } : { from: state.filters.dateFrom, to: state.filters.dateTo });

/// Which dates `state.overview` is for.
const datesKey = () => `${inAll()} ${dates().from} ${dates().to}`;

/// Where the history itself starts and ends.
const historyEnds = () => ({ first: state.history?.days[0]?.day, last: state.history?.days.at(-1)?.day });

/// The dates on screen: the range, or the ends of the history.
function shownDates() {
  const { from, to } = dates();
  const { first, last } = historyEnds();
  return { from: from || first, to: to || last };
}

function renderAll() {
  // Other dates are on their way, and the picture of the ones before stays until they are here.
  if (state.overviewFor !== datesKey()) return;
  renderLong(els.view, {
    overview: state.overview,
    visits: state.all.visits,
    eras: state.eras,
    ...historyEnds(),
    ...shownDates(),
    near: state.all.near,
    listed: state.all.listed,
    favicon: (site) => (state.settings.showFavicons ? state.favicons.get(site) : null),
    row: visitRow,
    open: ({ from, to }) => openInAll(from, to),
    list(hour) {
      state.all.listed = hour;
      renderAll();
    },
    openSite
  });
}

/// Another stretch of time in the All view.
async function openInAll(from, to) {
  // Out to a month and in again leads to the same week: a day in both stretches is kept.
  const { near } = state.all;
  state.all.near = near >= from && near <= to ? near : from;
  await pickRange(from, to);
  els.view.scrollTop = 0;
}

async function goTo(from, to, mode) {
  state.timelineMode = mode;
  localStorage.setItem(MODE_KEY, mode);
  await pickRange(from, to);
}

async function openSite(site) {
  state.siteView.query = site;
  state.tab = "sites";
  await loadSites();
  renderShell();
}

/// What the open page of a mode shows, as places in its list of periods, newest first.
function pageOf(mode) {
  const start = state.timelinePage[mode] ?? 0;
  if (!PERIOD_PAGE[mode]) {
    const days = [...state.overview.days].reverse();
    return { items: days, start, end: pageEnd(days, start) };
  }
  const items = periods(state.overview, mode);
  return { items, start, end: Math.min(items.length, start + PERIOD_PAGE[mode]) };
}

function timelineNav(mode, { items, start, end }) {
  if (end - start >= items.length) return "";
  const unit = PERIOD_PAGE[mode] ? mode : "day";
  const name = (item) => item.key ?? item.day;
  const newest = periodRange(name(items[start]), unit).to;
  const oldest = periodRange(name(items[end - 1]), unit).from;
  return `
    <div class="timeline-pager">
      <button data-timeline-page="first" ${start ? "" : "disabled"} title="The newest">«</button>
      <button data-timeline-page="newer" ${start ? "" : "disabled"} title="Newer">‹</button>
      <span><b>${formatRange(oldest, newest)}</b> ${unit} ${formatCount(start + 1)}${end > start + 1 ? `–${formatCount(end)}` : ""} of ${formatCount(items.length)}</span>
      <button data-timeline-page="older" ${end < items.length ? "" : "disabled"} title="Older">›</button>
      <button data-timeline-page="last" ${end < items.length ? "" : "disabled"} title="The oldest">»</button>
    </div>
  `;
}

function turnPage(mode, where) {
  const { items, start, end } = pageOf(mode);
  const size = PERIOD_PAGE[mode];
  const before = (place) => (size ? Math.max(0, place - size) : pageStart(items, place));
  state.timelinePage[mode] = { first: 0, newer: before(start), older: end < items.length ? end : start, last: before(items.length) }[where];
}

function renderTimelineList(visits) {
  els.view.innerHTML = `
    ${timelineNav("list", pageOf("list"))}
    <section class="timeline">
      ${[...groupVisits(visits).entries()].map(([day, sessions]) => `
        <div class="day">
          <h2>${escapeHtml(day)}</h2>
          ${[...sessions.entries()].reverse().map(([session, visits]) => `
            <section class="session">
              <header>
                <span>${escapeHtml(session.split("-").at(-1).toUpperCase())}</span>
                <strong>${visits.length} visits</strong>
              </header>
              <div class="visits">
                ${visits.map((visit) => visitRow(visit)).join("")}
              </div>
            </section>
          `).join("")}
        </div>
      `).join("")}
    </section>
  `;
}

function renderAggregateTimeline(mode) {
  const page = pageOf(mode);
  const busiest = Math.max(1, ...page.items.map((period) => period.visits));
  els.view.innerHTML = `
    ${timelineNav(mode, page)}
    <section class="aggregate-timeline ${mode}-timeline">
      ${page.items.slice(page.start, page.end).map((period) => renderPeriodPanel(period, mode, busiest)).join("")}
    </section>
  `;
}

const clock = (ms) => new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

function renderPeriodPanel(period, mode, maxVisits) {
  const domains = ranked(period.sites).slice(0, 10).map(([domain, visits]) => ({ domain, visits, favicon: state.favicons.get(domain) }));
  const top = domains[0];
  const relative = Math.max(4, (period.visits / maxVisits) * 100);
  const title = periodTitle(period.key, mode);
  return `
    <article class="period-card">
      <header>
        <div>
          <span>${escapeHtml(mode.toUpperCase())}</span>
          <h2><button class="period-open" data-open-from="${period.from}" data-open-to="${period.to}" data-open-mode="${FINER[mode]}" title="Go into ${escapeHtml(title)}">${escapeHtml(title)}</button></h2>
        </div>
        <div class="period-metrics">
          <strong>${formatCount(period.visits)}</strong>
          <span>visits</span>
          <strong>${formatCount(period.pages)}</strong>
          <span>pages</span>
        </div>
      </header>
      <div class="relative-meter" title="Against the busiest ${escapeHtml(mode)} there is, ${plural(maxVisits, "visit")}">
        <span style="width:${relative}%"></span>
      </div>
      <div class="period-summary">
        <span>${mode === "day" ? `First ${clock(period.firstMs)}` : `Browsing on ${plural(period.activeDays, "day")}`}</span>
        ${eraNames(state.eras, period.from, period.to)}
        <span>Top: ${escapeHtml(top.domain)} (${formatCount(top.visits)})</span>
        <span>${mode === "day" ? `Last ${clock(period.lastMs)}` : plural(period.sites.size, "domain")}</span>
      </div>
      <div class="viz-grid">
        <section class="viz-panel">
          <h3>Relative Popularity</h3>
          <div class="popularity-list">
            ${renderPopularityBars(domains)}
          </div>
        </section>
        <section class="viz-panel">
          <h3>Hourly Activity</h3>
          ${renderSparkBars(period.hours, 24, "hour")}
        </section>
        ${mode === "day" ? `
          <section class="viz-panel">
            <h3>Visit Categories</h3>
            ${renderCategoryBars(period.categories)}
          </section>
        ` : mode === "year" ? `
          <section class="viz-panel">
            <h3>Months</h3>
            ${renderLabelledBars(period.months, ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"])}
          </section>
        ` : `
          <section class="viz-panel">
            <h3>Weekday Mix</h3>
            ${renderLabelledBars(period.weekdays, ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"])}
          </section>
        `}
      </div>
    </article>
  `;
}

function renderPopularityBars(domains) {
  const max = Math.max(1, ...domains.map((domain) => domain.visits));
  return domains.map((domain) => `
    <button class="popularity-row" data-site-filter="${escapeHtml(domain.domain)}" title="Open the Sites tab filtered to ${escapeHtml(domain.domain)}">
      <span>${faviconHtml(domain)}${escapeHtml(domain.domain)}</span>
      <b>${formatCount(domain.visits)}</b>
      <i style="width:${Math.max(4, (domain.visits / max) * 100)}%"></i>
    </button>
  `).join("") || "<p class='muted'>No domain activity.</p>";
}

function renderSparkBars(values, count, label) {
  const max = Math.max(1, ...values);
  return `
    <div class="spark-bars" style="--bars:${count}">
      ${values.map((value, index) => `
        <span style="--h:${Math.max(4, (value / max) * 100)}%" title="${index}: ${value} ${label === "hour" ? "visits" : "visits"}"></span>
      `).join("")}
    </div>
  `;
}

function renderLabelledBars(values, labels) {
  const max = Math.max(1, ...values);
  return `
    <div class="weekday-bars" style="--bars:${values.length}">
      ${values.map((value, index) => `
        <div>
          <span>${labels[index]}</span>
          <i style="height:${value ? Math.max(5, (value / max) * 100) : 0}%" title="${plural(value, "visit")}"></i>
          <b>${value >= 10000 ? `${Math.round(value / 1000)}k` : value}</b>
        </div>
      `).join("")}
    </div>
  `;
}

function renderCategoryBars(counts) {
  const rows = CATEGORIES.map((name, index) => [name, counts[index]]).filter(([, value]) => value).sort((a, b) => b[1] - a[1]);
  const max = Math.max(1, ...rows.map(([, value]) => value));
  return `
    <div class="category-bars">
      ${rows.map(([category, value]) => `
        <div>
          <span>${escapeHtml(category)}</span>
          <i style="width:${Math.max(4, (value / max) * 100)}%"></i>
          <b>${value}</b>
        </div>
      `).join("") || "<p class='muted'>No categories.</p>"}
    </div>
  `;
}

function topDomains(visits) {
  const counts = new Map();
  for (const visit of visits) {
    const key = visit.domain || "unknown";
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, state.settings.laneCount)
    .map(([domain]) => domain);
}

function renderTimeline2d(visits) {
  els.view.innerHTML = `
    ${timelineNav("2d", pageOf("2d"))}
    <section class="timeline-2d density-${state.settings.density} ${state.settings.persistentLabels ? "labels-persist" : ""}">
      ${[...groupVisits(visits).entries()].map(([day, sessions]) => render2dDay(day, [...sessions.values()].flat())).join("")}
    </section>
  `;
}

function render2dDay(day, visits) {
  const sorted = [...visits].sort((a, b) => a.visitTimeMs - b.visitTimeMs);
  const min = dayStartMs(day);
  const span = 24 * 60 * 60 * 1000;
  const domains = topDomains(sorted);
  const lanes = domains.includes("Other") ? domains : [...domains, "Other"];
  const peak = peakHourEstimate(sorted);
  const labelVisibility = persistentLabelVisibility(sorted, lanes, min, span);

  return `
    <article class="day-map ${state.settings.peakHours ? "with-peaks" : ""}">
      <header>
        <h2>${escapeHtml(day)}</h2>
        <span>${sorted.length} visits across ${domains.length} top domains</span>
      </header>
      ${state.settings.peakHours ? renderPeakSummary(peak, sorted.length) : ""}
      <div class="map-grid" style="--lanes:${lanes.length}">
        <div class="time-ruler">
          <span>00</span>
          <span>12</span>
          <span>24</span>
        </div>
        <div class="lane-labels">
          ${lanes.map((lane) => `<div class="lane-label">${escapeHtml(lane)}</div>`).join("")}
        </div>
        <div class="lane-field">
          ${state.settings.peakHours ? renderPeakOverlays(peak) : ""}
          ${lanes.map((lane, index) => `<div class="lane-line" style="--lane:${index}"></div>`).join("")}
          ${sorted.map((visit, index) => render2dVisit(visit, lanes, min, span, index, labelVisibility[index])).join("")}
        </div>
      </div>
    </article>
  `;
}

function labelForVisit(visit) {
  return visit.title || visit.domain || compactUrl(visit.url) || "Visit";
}

function plotInfoForVisit(visit, lanes, min, span, index) {
  const lane = lanes.includes(visit.domain) ? lanes.indexOf(visit.domain) : lanes.indexOf("Other");
  const left = Math.min(99, Math.max(1, ((visit.visitTimeMs - min) / span) * 100));
  const jitter = state.settings.jitter ? ((index % 5) - 2) * 4 : 0;
  return { lane, left, jitter };
}

function persistentLabelVisibility(visits, lanes, min, span) {
  if (!state.settings.persistentLabels) return visits.map(() => false);
  const lastByTextAndLane = new Map();
  return visits.map((visit, index) => {
    const { lane, left } = plotInfoForVisit(visit, lanes, min, span, index);
    const text = labelForVisit(visit).toLowerCase().replace(/\s+/g, " ").trim();
    const key = `${lane}:${text}`;
    const lastLeft = lastByTextAndLane.get(key);
    if (lastLeft !== undefined && Math.abs(left - lastLeft) < 7) return false;
    lastByTextAndLane.set(key, left);
    return true;
  });
}

function renderPeakSummary(estimate, totalVisits) {
  const max = Math.max(1, ...estimate.counts);
  return `
    <div class="peak-summary">
      <div>
        <strong>Peak hours estimate</strong>
        <span>${escapeHtml(peakSummary(estimate, totalVisits))}</span>
      </div>
      <div class="peak-strip" aria-label="Hourly activity peak estimate">
        ${estimate.counts.map((count, hour) => {
          const isPeak = estimate.windows.some((window) => hour >= window.start && hour <= window.end);
          return `<i class="${isPeak ? "peak" : ""}" style="--h:${Math.max(5, (count / max) * 100)}%" title="${formatHour(hour)} · ${count} visits"></i>`;
        }).join("")}
      </div>
    </div>
  `;
}

function renderPeakOverlays(estimate) {
  return estimate.windows.map((window) => {
    const left = (window.start / 24) * 100;
    const width = ((window.end - window.start + 1) / 24) * 100;
    return `<div class="peak-band" style="--left:${left}%; --width:${width}%" title="Estimated peak ${formatHour(window.start)}-${formatHour(Math.min(24, window.end + 1))}"></div>`;
  }).join("");
}

function render2dVisit(visit, lanes, min, span, index, persistentLabel) {
  const { lane, left, jitter } = plotInfoForVisit(visit, lanes, min, span, index);
  const title = `${visit.visitTime} · ${visit.title || visit.url}`;
  const label = labelForVisit(visit);
  const colorKind = state.settings.colorBy === "browser" ? visit.browser : state.settings.colorBy === "category" ? visit.category : visit.domain;
  const hue = Math.abs([...String(colorKind)].reduce((total, char) => total + char.charCodeAt(0), 0) % 360);
  // Late-in-the-day dots have no room to their right, so their label grows leftwards instead.
  const side = left > 78 ? "right" : "left";
  return `
    <button
      class="visit-dot ${state.selectedPageId === visit.pageId ? "selected" : ""} ${visit.pinned ? "pinned" : ""}"
      data-page="${visit.pageId}"
      title="${escapeHtml(title)}"
      style="--x:${left}; --lane:${lane}; --jitter:${jitter}px; --dot-hue:${hue}"
    >
      ${faviconHtml(visit, "dot-favicon")}
    </button>
    <div
      class="visit-label label-${side} ${persistentLabel ? "label-persistent" : ""} ${state.selectedPageId === visit.pageId ? "selected" : ""}"
      style="--x:${left}; --lane:${lane}; --jitter:${jitter}px"
    >${escapeHtml(label)}</div>
  `;
}

function visitRow(visit) {
  return `
    <button class="visit ${state.selectedPageId === visit.pageId ? "selected" : ""}" data-page="${visit.pageId}">
      <time>${escapeHtml(visit.visitTime.split(" ").at(-1))}</time>
      <span class="visit-main">
        <strong>${faviconHtml(visit)}${escapeHtml(visit.title || visit.domain || visit.url)}</strong>
        <small>${escapeHtml(compactUrl(visit.url))}</small>
        ${tagList(visit.tags)}
      </span>
      <span class="visit-meta">
        ${visit.pinned ? "<b>PIN</b>" : ""}
        <em>${escapeHtml(visit.browser)}</em>
      </span>
    </button>
  `;
}

let drawnDetail; // drawn once, so that a redraw behind it leaves a note being written alone
function renderDetail() {
  const detail = state.detail;
  if (detail === drawnDetail) return;
  drawnDetail = detail;
  app.classList.toggle("no-detail", !detail);
  if (!detail) {
    els.detail.innerHTML = "";
    return;
  }
  els.detail.innerHTML = `
    <div class="detail-head">
      <button id="close-detail" aria-label="Close" title="Close">×</button>
      <span>${escapeHtml(detail.domain || "page")}</span>
      <h2>${escapeHtml(detail.title || detail.url)}</h2>
      <a href="${escapeHtml(detail.url)}" target="_blank">${escapeHtml(compactUrl(detail.url))}</a>
    </div>
    <dl class="stats">
      <dt>Visits</dt><dd>${detail.visitCount}</dd>
      <dt>Sources</dt><dd>${detail.sourceCount}</dd>
      <dt>First</dt><dd>${escapeHtml(detail.firstVisit || "Unknown")}</dd>
      <dt>Last</dt><dd>${escapeHtml(detail.lastVisit || "Unknown")}</dd>
    </dl>
    <label class="pin-row"><input id="pin-page" type="checkbox" ${detail.pinned ? "checked" : ""} /> Pin page</label>
    <label>Tags<input id="tags" value="${escapeHtml(detail.tags.join(", "))}" placeholder="research, project, useful" /></label>
    <label>Note<textarea id="note" maxlength="600" placeholder="Short note for future context">${escapeHtml(detail.note)}</textarea></label>
    <button id="save-meta">Save Context</button>
    <section>
      <h3>Nearby History</h3>
      <div class="mini-list">${detail.nearby.map(miniVisit).join("") || "<p class='muted'>No nearby visits.</p>"}</div>
    </section>
    <section>
      <h3>Related Visits</h3>
      <div class="mini-list">${detail.related.map(miniVisit).join("") || "<p class='muted'>No related visits.</p>"}</div>
    </section>
  `;
}

function miniVisit(visit) {
  return `
    <button class="mini" data-page="${visit.pageId}">
      <strong>${escapeHtml(visit.title || visit.domain || visit.url)}</strong>
      <span>${escapeHtml(visit.visitTime)} · ${escapeHtml(visit.domain)}</span>
    </button>
  `;
}

function renderSaved() {
  if (!state.saved.length) {
    els.view.innerHTML = `<section class="empty"><h2>No saved context yet</h2><p>Pin pages, add tags, or write notes from the detail panel.</p></section>`;
    return;
  }
  els.view.innerHTML = `
    <section class="saved-grid">
      ${state.saved.map((item) => `
        <article class="saved-card">
          <header>
            <span>${item.pinned ? "PINNED" : "SAVED"}</span>
            <button data-page="${item.pageId}">Open</button>
          </header>
          <h2>${faviconHtml(item)}${escapeHtml(item.title || item.url)}</h2>
          <p>${escapeHtml(compactUrl(item.url))}</p>
          ${tagList(item.tags)}
          ${item.note ? `<blockquote>${escapeHtml(item.note)}</blockquote>` : ""}
          <footer>${item.visitCount} visits · last ${escapeHtml(item.lastVisit || "unknown")}</footer>
        </article>
      `).join("")}
    </section>
  `;
}

const DAY_MS = 24 * 60 * 60 * 1000;

const SITE_SORTS = [
  ["visits", "Visits"],
  ["pages", "Pages"],
  ["saved", "Saved pages"],
  ["active", "Active days"],
  ["rate", "Visits per active day"],
  ["span", "Span length"],
  ["last", "Last visit"],
  ["first", "First visit"],
  ["domain", "Domain name"]
];

// Counted back from the newest visit in the database, NOT from today: with no
// new history for a while, "last 30 days" measured from now would return nothing.
const SITE_WINDOWS = [
  [0, "All time", "Every visit in the database"],
  [7, "Last 7 days", "The 7 days ending at the newest visit in the database"],
  [30, "Last 30 days", "The 30 days ending at the newest visit in the database"],
  [90, "Last 90 days", "The 90 days ending at the newest visit in the database"],
  [365, "Last year", "The 365 days ending at the newest visit in the database"]
];

const SITE_MIN_VISITS = [[0, "Any visit count"], [2, "2+ visits"], [5, "5+ visits"], [10, "10+ visits"], [50, "50+ visits"], [100, "100+ visits"]];

const SITE_LIMITS = [[50, "Top 50"], [150, "Top 150"], [500, "Top 500"], [0, "All domains"]];

const SITE_SORT_HINTS = {
  visits: "Total page loads, counting repeats.",
  pages: "Distinct URLs seen on the domain.",
  saved: "Pages you pinned, tagged, or noted.",
  active: "Separate calendar days the domain was visited on.",
  rate: "Visits divided by active days — how heavily used on the days it is used at all.",
  span: "Calendar days from first visit to last, gaps included.",
  last: "Most recent visit.",
  first: "Earliest visit.",
  domain: "Alphabetical by domain name."
};

const TIP = {
  visits: "VISITS — every page load recorded on this domain. Opening one page five times counts five times.",
  pages: "PAGES — distinct URLs seen on this domain. Always lower than visits unless every page was opened exactly once.",
  saved: "SAVED — pages on this domain you pinned, tagged, or wrote a note on. This is the only column you author yourself.",
  domains: "DOMAINS — distinct domains and subdomains with at least one visit in this window.",
  span: "DAY SPAN — calendar days from the first visit to the last, gaps included. ACTIVE DAYS — days that actually had a visit. A long span with few active days means occasional use; a span equal to the active count means daily use.",
  bar: "The bar's left edge is the first visit and its right edge the last, drawn on the window's own scale. Every bar on the page uses that same scale, so positions and lengths compare directly between rows. Gaps inside a span are not drawn.",
  window: "The stretch of time every number on this page is computed over. It is the date range above, the same one the Timeline tab shows.",
  track: "The full extent of the database, with the current window lit inside it — so you can see how much history the numbers leave out.",
  database: "Everything imported, whatever the window: first visit to last, and the total visit count behind it."
};

function isoDay(ms) {
  const date = new Date(ms);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function dayPart(stamp) {
  return String(stamp || "").split(" ")[0] || "unknown";
}

function daysBetween(fromMs, toMs) {
  if (fromMs == null || toMs == null) return 0;
  return Math.max(1, Math.round((toMs - fromMs) / DAY_MS) + 1);
}

/// The quick range that is in use, if it is one of them.
function siteWindow() {
  return SITE_WINDOWS.find(([days]) => {
    const { from, to } = range.preset(days);
    return from === state.filters.dateFrom && to === state.filters.dateTo;
  });
}

function siteSpanDays(site) {
  return daysBetween(site.firstVisitMs, site.lastVisitMs);
}

function siteMetric(site, sort) {
  if (sort === "pages") return site.pageCount;
  if (sort === "saved") return site.savedCount;
  if (sort === "active") return site.activeDays;
  if (sort === "rate") return site.visitCount / Math.max(1, site.activeDays);
  if (sort === "span") return siteSpanDays(site);
  if (sort === "last") return site.lastVisitMs ?? 0;
  if (sort === "first") return site.firstVisitMs ?? 0;
  return site.visitCount;
}

function groupMetric(group, sort) {
  if (sort === "pages") return group.pageCount;
  if (sort === "saved") return group.savedCount;
  if (sort === "active") return group.activeDays;
  if (sort === "rate") return group.visitCount / Math.max(1, group.activeDays);
  if (sort === "span") return daysBetween(group.firstVisitMs, group.lastVisitMs);
  if (sort === "last") return group.lastVisitMs ?? 0;
  if (sort === "first") return group.firstVisitMs ?? 0;
  return group.visitCount;
}

function compareBy(metric) {
  const dir = state.siteView.dir === "asc" ? 1 : -1;
  const sort = state.siteView.sort;
  return (a, b) => {
    if (sort === "domain") return (a.name.localeCompare(b.name)) * dir;
    return ((metric(a) - metric(b)) || a.name.localeCompare(b.name)) * dir;
  };
}

function parentDomainOf(site) {
  return site.parentDomain || site.domain;
}

function filteredSites() {
  const view = state.siteView;
  const query = view.query.trim().toLowerCase();
  return state.sites.filter((site) => {
    if (query && !site.domain.toLowerCase().includes(query) && !parentDomainOf(site).toLowerCase().includes(query)) return false;
    if (view.browser !== "all" && !(site.browsers || []).includes(view.browser)) return false;
    if (view.domainKind === "root" && site.domain !== parentDomainOf(site)) return false;
    if (view.domainKind === "subdomain" && site.domain === parentDomainOf(site)) return false;
    if (view.minVisits && site.visitCount < view.minVisits) return false;
    if (view.savedOnly && site.savedCount < 1) return false;
    return true;
  });
}

function buildSiteGroups(sites) {
  const groups = new Map();
  for (const site of sites) {
    const parent = parentDomainOf(site);
    if (!groups.has(parent)) {
      groups.set(parent, {
        name: parent,
        sites: [],
        visitCount: 0,
        pageCount: 0,
        savedCount: 0,
        activeDays: 0,
        firstVisitMs: null,
        lastVisitMs: null
      });
    }
    const group = groups.get(parent);
    group.sites.push(site);
    group.visitCount += site.visitCount;
    group.pageCount += site.pageCount;
    group.savedCount += site.savedCount;
    // Subdomains share calendar days, so summing would double-count. The busiest
    // subdomain is the honest lower bound, which is all this is used for.
    group.activeDays = Math.max(group.activeDays, site.activeDays);
    if (site.firstVisitMs != null) group.firstVisitMs = Math.min(group.firstVisitMs ?? site.firstVisitMs, site.firstVisitMs);
    if (site.lastVisitMs != null) group.lastVisitMs = Math.max(group.lastVisitMs ?? site.lastVisitMs, site.lastVisitMs);
  }
  return [...groups.values()];
}

/// A bar showing where a domain's activity sits inside the current window, so
/// two rows can be compared at a glance instead of by reading timestamps.
function spanBar(firstMs, lastMs, scale, subject) {
  if (firstMs == null || lastMs == null || !scale.span) {
    return `<div class="site-span empty" title="No dated visits to draw."></div>`;
  }
  const start = Math.max(0, Math.min(100, ((firstMs - scale.start) / scale.span) * 100));
  const end = Math.max(0, Math.min(100, ((lastMs - scale.start) / scale.span) * 100));
  const width = Math.max(1.2, end - start);
  const tip = `${subject}: ${isoDay(firstMs)} → ${isoDay(lastMs)}\n\n${TIP.bar}\nScale: ${scale.label}`;
  return `
    <div class="site-span" title="${escapeHtml(tip)}">
      <i style="--start:${start}%; --width:${Math.min(100 - start, width)}%"></i>
    </div>
  `;
}

/// The always-visible key for the row layout. Everything it explains is also on
/// a tooltip, but a bar chart nobody can read is worse than one extra line.
function renderSiteLegend() {
  if (!state.siteView.showLegend) return "";
  return `
    <div class="sites-legend">
      <div class="legend-bar-row">
        <span class="site-span legend-sample"><i style="--start:22%; --width:44%"></i></span>
        <p><strong>The bar is time.</strong> Its left edge is the domain's first visit, its right edge its last, drawn across the window shown above. Every row shares that one scale, so a short bar on the right means a recent burst and a full-width bar means the domain ran the whole window.</p>
      </div>
      <dl>
        <div><dt>day span</dt><dd>first visit to last, gaps included</dd></div>
        <div><dt>active N days</dt><dd>days that actually had a visit</dd></div>
        <div><dt>visits</dt><dd>every page load, repeats included</dd></div>
        <div><dt>pages</dt><dd>distinct URLs on the domain</dd></div>
        <div><dt>saved</dt><dd>pages you pinned, tagged, or noted</dd></div>
      </dl>
      <p class="legend-foot">Hover any figure on this page for the longer version.</p>
    </div>
  `;
}

function renderSiteCoverage() {
  const coverage = state.sitesCoverage;
  const { dateFrom, dateTo } = state.filters;
  const preset = siteWindow();

  const dataFirst = coverage?.dataFirstMs;
  const dataLast = coverage?.dataLastMs;
  const dataSpan = dataFirst != null && dataLast != null ? Math.max(1, dataLast - dataFirst) : 0;
  const windowFirst = coverage?.windowFirstMs;
  const windowLast = coverage?.windowLastMs;

  const trackStart = dataSpan && windowFirst != null ? ((windowFirst - dataFirst) / dataSpan) * 100 : 0;
  const trackEnd = dataSpan && windowLast != null ? ((windowLast - dataFirst) / dataSpan) * 100 : 100;

  const windowDays = daysBetween(windowFirst, windowLast);
  const dataDays = daysBetween(dataFirst, dataLast);
  const activeDays = coverage?.windowActiveDays ?? 0;

  return `
    <section class="sites-coverage">
      <header>
        <div>
          <h2 title="${escapeHtml(`${preset ? preset[2] : "The dates picked above."}\n\n${TIP.window}`)}">${escapeHtml(preset ? preset[1] : "Chosen dates")}</h2>
          <p title="${escapeHtml(`The earliest and latest visit that actually fall inside this window, the calendar days between them, and how many of those days had any browsing at all.\n\nIf this range is narrower than the one you asked for, the database simply holds nothing in the rest of it.`)}">${coverage?.windowVisits
            ? `${escapeHtml(dayPart(coverage.windowFirst))} → ${escapeHtml(dayPart(coverage.windowLast))} · ${formatCount(windowDays)} days, active on ${formatCount(activeDays)}`
            : "No visits in this window."}</p>
        </div>
        <dl class="coverage-figures">
          <div title="${escapeHtml(TIP.visits)}"><dt>Visits</dt><dd>${formatCount(coverage?.windowVisits)}</dd></div>
          <div title="${escapeHtml(TIP.pages)}"><dt>Pages</dt><dd>${formatCount(coverage?.windowPages)}</dd></div>
          <div title="${escapeHtml(TIP.domains)}"><dt>Domains</dt><dd>${formatCount(coverage?.windowDomains)}</dd></div>
        </dl>
      </header>

      <div class="coverage-track" title="${escapeHtml(TIP.track)}">
        <i style="--start:${Math.max(0, trackStart)}%; --width:${Math.max(1, trackEnd - trackStart)}%"></i>
      </div>
      <div class="coverage-scale">
        <span title="Oldest visit anywhere in the database.">${escapeHtml(dayPart(coverage?.dataFirst) )}</span>
        <span class="muted" title="${escapeHtml(TIP.database)}">database holds ${formatCount(dataDays)} days · ${formatCount(coverage?.dataVisits)} visits</span>
        <span title="Newest visit anywhere in the database. The relative presets count back from this day, not from today.">${escapeHtml(dayPart(coverage?.dataLast))}</span>
      </div>

      <div class="window-chips" role="group" aria-label="Time window">
        ${SITE_WINDOWS.map(([value, label, hint]) => `
          <button data-site-window="${value}" class="${preset?.[0] === value ? "active" : ""}" title="${escapeHtml(hint)}">${escapeHtml(label)}</button>
        `).join("")}
      </div>

      <p class="coverage-note">
        ${dateFrom || dateTo
          ? `Counts below are for ${escapeHtml(dateFrom || "the beginning")} → ${escapeHtml(dateTo || "the end")}.`
          : "Counts below cover every imported visit."}
        The dates are shared with the Timeline tab; the search and filters at the top are not used here.
      </p>
    </section>
  `;
}

function renderSiteControls(shown, total) {
  const view = state.siteView;
  const browsers = [...new Set(state.sites.flatMap((site) => site.browsers || []))].sort();
  return `
    <div class="sites-controls">
      <input id="site-query" placeholder="Filter domains and subdomains" value="${escapeHtml(view.query)}"
        title="Substring match on the domain and on its root domain, so &quot;google&quot; keeps mail.google.com. Typing here also opens every group." />
      <select id="site-browser" title="Keep only domains that were visited in this browser. A domain visited in both appears under either.">
        <option value="all">All browsers</option>
        ${browsers.map((browser) => `<option value="${escapeHtml(browser)}" ${view.browser === browser ? "selected" : ""}>${escapeHtml(browser)}</option>`).join("")}
      </select>
      <select id="site-kind" title="Root domains are the registrable name (google.com); subdomains are everything below it (mail.google.com).">
        <option value="all" ${view.domainKind === "all" ? "selected" : ""}>All domains</option>
        <option value="root" ${view.domainKind === "root" ? "selected" : ""}>Root domains</option>
        <option value="subdomain" ${view.domainKind === "subdomain" ? "selected" : ""}>Subdomains</option>
      </select>
      <select id="site-min-visits" title="Drop domains with fewer visits than this in the current window — the quickest way to clear out one-off links.">
        ${SITE_MIN_VISITS.map(([value, label]) => `<option value="${value}" ${view.minVisits === value ? "selected" : ""}>${escapeHtml(label)}</option>`).join("")}
      </select>
      <label class="check" title="${escapeHtml(`Keep only domains with at least one saved page.\n\n${TIP.saved}`)}"><input id="site-saved-only" type="checkbox" ${view.savedOnly ? "checked" : ""} /> saved</label>

      <select id="site-sort" title="${escapeHtml(`Order domains by this measure.\n\n${SITE_SORT_HINTS[view.sort] || ""}`)}">
        ${SITE_SORTS.map(([value, label]) => `<option value="${value}" ${view.sort === value ? "selected" : ""}>${escapeHtml(label)}</option>`).join("")}
      </select>
      <select id="site-dir" title="Descending puts the biggest first; ascending puts the smallest first. Ties break alphabetically.">
        <option value="desc" ${view.dir === "desc" ? "selected" : ""}>Descending</option>
        <option value="asc" ${view.dir === "asc" ? "selected" : ""}>Ascending</option>
      </select>
      <select id="site-group" title="By root domain rolls subdomains up under one collapsible header and adds their counts together. Flat list gives every domain its own row, subdomains included.">
        <option value="parent" ${view.group === "parent" ? "selected" : ""}>By root domain</option>
        <option value="flat" ${view.group === "flat" ? "selected" : ""}>Flat list</option>
      </select>
      <select id="site-limit" title="How many rows to draw. Filtering and sorting still run over every matching domain — this only caps what is rendered, and anything held back is reported below the list.">
        ${SITE_LIMITS.map(([value, label]) => `<option value="${value}" ${view.limit === value ? "selected" : ""}>${escapeHtml(label)}</option>`).join("")}
      </select>
      <div class="sites-actions">
        ${view.group === "parent" ? `<button id="site-expand" title="Open or close every group at once, revealing the subdomains inside.">${view.expand ? "Collapse all" : "Expand all"}</button>` : ""}
        <button id="site-legend" title="Show or hide the key explaining the bars and columns.">${view.showLegend ? "Hide key" : "Show key"}</button>
        <button id="site-reset" title="Clear every filter and sort on this page and go back to all time.">Reset</button>
      </div>
      <p class="sites-count muted" title="How many domains pass the filters above, out of every domain with a visit in the current window.">${formatCount(shown)} of ${formatCount(total)} domains match these filters</p>
    </div>
  `;
}

function siteRow(site, scale) {
  const spanDays = siteSpanDays(site);
  const dates = site.firstVisitMs
    ? `${dayPart(site.firstVisit)} → ${dayPart(site.lastVisit)}`
    : "no dated visits";
  const browsers = (site.browsers || []).join(", ");
  const isRoot = site.domain === parentDomainOf(site);
  const nameTip = `${site.domain}\n${isRoot ? "Root domain." : `Subdomain of ${parentDomainOf(site)}.`}`
    + `\nFirst visit ${site.firstVisit || "unknown"}, last visit ${site.lastVisit || "unknown"}.`
    + `${browsers ? `\nSeen in: ${browsers}.` : ""}`;
  const datesTip = `${site.domain} was visited on ${formatCount(site.activeDays)} of the ${formatCount(spanDays)} days between its first and last visit.\n\n${TIP.span}`;
  return `
    <article class="site-row">
      <div class="site-id">
        <strong title="${escapeHtml(nameTip)}">${faviconHtml(site)}${escapeHtml(site.domain)}</strong>
        ${spanBar(site.firstVisitMs, site.lastVisitMs, scale, site.domain)}
        <span class="site-dates" title="${escapeHtml(datesTip)}">${escapeHtml(dates)} · ${formatCount(spanDays)} day span · active ${formatCount(site.activeDays)} ${site.activeDays === 1 ? "day" : "days"}${browsers ? ` · ${escapeHtml(browsers)}` : ""}</span>
      </div>
      <span title="${escapeHtml(TIP.visits)}">${formatCount(site.visitCount)} visits</span>
      <span title="${escapeHtml(TIP.pages)}">${formatCount(site.pageCount)} pages</span>
      <span title="${escapeHtml(TIP.saved)}">${formatCount(site.savedCount)} saved</span>
    </article>
  `;
}

function renderSites() {
  const view = state.siteView;
  const all = state.sites;
  const matching = filteredSites();
  const coverage = state.sitesCoverage;

  // Rows are drawn against the window the numbers actually describe, so a bar's
  // length means the same thing on every row.
  const scaleStart = coverage?.windowFirstMs ?? coverage?.dataFirstMs ?? 0;
  const scaleEnd = coverage?.windowLastMs ?? coverage?.dataLastMs ?? 0;
  const scale = {
    start: scaleStart,
    span: Math.max(1, scaleEnd - scaleStart),
    label: scaleStart && scaleEnd ? `${isoDay(scaleStart)} → ${isoDay(scaleEnd)}` : "unknown"
  };

  let body = "";
  let hidden = 0;
  if (view.group === "flat") {
    const rows = matching
      .map((site) => ({ ...site, name: site.domain }))
      .sort(compareBy((site) => siteMetric(site, view.sort)));
    const visible = view.limit ? rows.slice(0, view.limit) : rows;
    hidden = rows.length - visible.length;
    body = `<div class="site-list flat">${visible.map((site) => siteRow(site, scale)).join("")}</div>`;
  } else {
    const groups = buildSiteGroups(matching).sort(compareBy((group) => groupMetric(group, view.sort)));
    const visible = view.limit ? groups.slice(0, view.limit) : groups;
    hidden = groups.length - visible.length;
    const open = view.expand || Boolean(view.query.trim());
    body = visible.map((group) => {
      const sites = [...group.sites]
        .map((site) => ({ ...site, name: site.domain }))
        .sort(compareBy((site) => siteMetric(site, view.sort)));
      const root = sites.find((site) => site.domain === group.name) || sites[0];
      const dates = group.firstVisitMs != null
        ? `${isoDay(group.firstVisitMs)} → ${isoDay(group.lastVisitMs)}`
        : "no dated visits";
      const groupTip = `${group.name} and its ${sites.length === 1 ? "single domain" : `${sites.length} domains`}.\n`
        + `Click to ${open ? "collapse" : "expand"} and see each one separately.`;
      const groupDatesTip = `Earliest first visit and latest last visit across every domain in this group, and the calendar days between them.\n\n`
        + `Active days are shown per domain rather than here: subdomains share calendar days, so adding them up would count the same day more than once.`;
      return `
        <details class="site-group" ${open ? "open" : ""}>
          <summary>
            <div class="site-id">
              <strong title="${escapeHtml(groupTip)}">${faviconHtml(root)}${escapeHtml(group.name)}</strong>
              ${spanBar(group.firstVisitMs, group.lastVisitMs, scale, `${group.name} (whole group)`)}
              <span class="site-dates" title="${escapeHtml(groupDatesTip)}">${escapeHtml(dates)} · ${formatCount(daysBetween(group.firstVisitMs, group.lastVisitMs))} day span · ${sites.length} ${sites.length === 1 ? "domain" : "domains"}</span>
            </div>
            <em title="${escapeHtml(`${TIP.visits}\n\nSummed over every domain in this group.`)}">${formatCount(group.visitCount)} visits</em>
            <em title="${escapeHtml(`${TIP.pages}\n\nSummed over every domain in this group.`)}">${formatCount(group.pageCount)} pages</em>
            <small title="${escapeHtml(`${TIP.saved}\n\nSummed over every domain in this group.`)}">${formatCount(group.savedCount)} saved</small>
          </summary>
          <div class="site-list">${sites.map((site) => siteRow(site, scale)).join("")}</div>
        </details>
      `;
    }).join("");
  }

  els.view.innerHTML = `
    <section class="sites-view">
      ${renderSiteCoverage()}
      ${renderSiteControls(matching.length, all.length)}
      ${renderSiteLegend()}
      <div class="site-groups">
        ${body || "<p class='muted'>No domains match these filters.</p>"}
        ${hidden ? `<p class="muted sites-truncated">${formatCount(hidden)} more ${view.group === "flat" ? "domains" : "groups"} hidden by the draw limit — raise it to see them.</p>` : ""}
      </div>
    </section>
  `;
}

/// How far the database reaches, stated plainly: readers outside the app (Hermes) see it
/// only as of the last time the app was open.
function renderFreshness() {
  const stale = state.summary?.staleDays;
  const last = state.summary?.lastImportAt;
  const importable = state.summary?.importableSources ?? 0;
  if (last == null) {
    return `
      <div class="freshness empty">
        <div>
          <strong>Nothing imported yet</strong>
          <span>Refresh fetches the history of every browser on this computer. Until then this database is empty and any agent reading it sees nothing.</span>
        </div>
        <button id="refresh-sources">Refresh</button>
      </div>
    `;
  }
  const level = stale == null ? "" : stale >= 7 ? "bad" : stale >= 2 ? "warn" : "good";
  const age = stale === 0 ? "today" : stale === 1 ? "yesterday" : `${formatCount(stale)} days ago`;
  return `
    <div class="freshness ${level}">
      <div>
        <strong>Last brought up to date ${escapeHtml(age)}</strong>
        <span>${escapeHtml(new Date(last).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }))} · ${formatCount(importable)} active ${importable === 1 ? "source" : "sources"}. It happens by itself when the app starts and when you come back to it, from your permanent history store and the browsers' own files.</span>
      </div>
      <button id="refresh-sources" title="Fetch what is new in the browsers, up to now">Refresh</button>
    </div>
  `;
}

function renderSources() {
  els.view.innerHTML = `
    <section class="source-table">
      <header>
        <h2>Imported Sources</h2>
        <p>Delete or exclude sources without touching browser files.</p>
      </header>
      ${renderFreshness()}
      ${state.sources.map((source) => `
        <article class="source-row">
          <div>
            <strong>${escapeHtml(source.browser)} / ${escapeHtml(source.profileName)}</strong>
            <span>${escapeHtml(source.profilePath)}</span>
          </div>
          <span>${formatCount(source.visitCount)} visits</span>
          <span>${source.excluded ? "Excluded" : "Active"}</span>
          <button data-source-exclude="${source.id}" title="${source.excluded ? "Include this source in timeline searches again" : "Exclude this source from timeline searches"}">${source.excluded ? "Include" : "Exclude"}</button>
          <button data-source-delete="${source.id}" class="danger" title="Remove this source from this app and keep it out. The browser and the permanent store keep theirs. Import › Detect browsers can let it back in.">Delete</button>
        </article>
      `).join("") || "<p class='muted'>No imported sources.</p>"}
    </section>
  `;
}

function renderAgent() {
  els.view.innerHTML = `
    ${renderAgentAccess()}
    <section class="agent-layout">
      <form id="agent-form" class="panel form-panel">
        <h2>Reusable Agent Request</h2>
        <label>Title<input name="title" value="Choose project context files" /></label>
        <label>Mode
          <select name="mode">
            <option value="select_one_file">Select one file</option>
            <option value="select_multiple_files">Select multiple files</option>
            <option value="select_folder">Select a folder</option>
            <option value="approve_read_write_access">Approve read/write access</option>
          </select>
        </label>
        <label>Access
          <select name="access">
            <option value="read">Read</option>
            <option value="write">Write</option>
            <option value="read_write">Read/write</option>
          </select>
        </label>
        <label>Purpose<textarea name="purpose">The agent suggests candidates, but the user chooses the final file or folder.</textarea></label>
        <label>Suggested paths<textarea name="paths" placeholder="One path per line"></textarea></label>
        <button>Create Request</button>
      </form>

      <div class="request-list">
        ${state.agentRequests.map(agentRequestCard).join("") || "<p class='muted'>No agent requests yet.</p>"}
      </div>
    </section>
  `;
}

function bytes(value) {
  const size = Number(value ?? 0);
  if (!size) return "0 B";
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(0)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

/// What a local agent reading this database can and cannot see.
///
/// The read contract, the switches and the redaction list all live outside this
/// app, in files the user would otherwise have to go and open by hand. This is
/// the app that holds the data, so it is the right place to answer the question.
function renderAgentAccess() {
  const info = state.agentAccess;
  if (!info) return "";
  const blocked = info.optout ? "opted out" : info.paused ? "paused" : null;
  return `
    <section class="agent-access">
      <header>
        <h2>Agent read access</h2>
        <p>How an out-of-process reader sees this database. These files live outside the app; nothing here is editable from this window.</p>
      </header>

      <div class="access-grid">
        <div>
          <dt>Read contract</dt>
          <dd><code>${info.views.map(escapeHtml).join("</code> <code>")}</code></dd>
          <small>SQL views with a frozen column shape (contract v${info.readContractVersion}, schema v${info.schemaVersion}). Readers should target these, not the raw tables — the tables underneath are free to change. <code>agent_visits</code> already filters excluded sources out.</small>
        </div>
        <div>
          <dt>Status manifest</dt>
          <dd class="path">${escapeHtml(info.manifestPath)}</dd>
          <small>${info.manifestWrittenAt
            ? `Rewritten ${escapeHtml(info.manifestWrittenAt.slice(0, 19).replace("T", " "))} UTC, on every import and every app start.`
            : "Not written yet."} Carries coverage, staleness and curated counts, so a reader can answer "what does this hold" without copying the ${bytes(info.dbBytes)} database.</small>
        </div>
        <div>
          <dt>On disk</dt>
          <dd>${bytes(info.dbBytes)} database · ${bytes(info.walBytes)} write-ahead log</dd>
          <small>A reader has to copy both, because the log carries commits the database file does not have yet. The log is folded back in and truncated after every import.</small>
          <button id="compact-agents" title="Fold the write-ahead log back into the database and rewrite the manifest now.">Compact now</button>
        </div>
        <div class="${blocked ? "blocked" : ""}">
          <dt>Redaction</dt>
          <dd>${info.excludeFileExists
            ? `${formatCount(info.excludedDomains.length)} excluded ${info.excludedDomains.length === 1 ? "domain" : "domains"}`
            : "No exclusion file"}${blocked ? ` · reading ${escapeHtml(blocked)}` : ""}</dd>
          <small>
            ${info.excludeFileExists
              ? `Matches ${formatCount(info.matchedDomains)} ${info.matchedDomains === 1 ? "domain" : "domains"} and ${formatCount(info.matchedVisits)} ${info.matchedVisits === 1 ? "visit" : "visits"} in this database, which a reader drops before it aggregates anything. Readers also apply their own built-in sensitive-domain list, so the real figure is higher than this.`
              : "Create the file to have a reader skip domains before aggregation."}
            <span class="path">${escapeHtml(info.excludeFile)}</span>
            ${blocked ? `Reading is currently switched off entirely (<code>~/.${info.optout ? "browse-optout" : "activity-pause"}</code>).` : ""}
          </small>
        </div>
      </div>

      ${info.excludedDomains.length ? `
        <details class="access-domains">
          <summary>Excluded domains (${formatCount(info.excludedDomains.length)})</summary>
          <div>${info.excludedDomains.map((domain) => `<code>${escapeHtml(domain)}</code>`).join("")}</div>
        </details>
      ` : ""}
    </section>
  `;
}

function agentRequestCard(request) {
  return `
    <article class="request-card ${request.status}">
      <header>
        <div>
          <span>${escapeHtml(request.mode)}</span>
          <h2>${escapeHtml(request.title)}</h2>
        </div>
        <strong>${escapeHtml(request.status)}</strong>
      </header>
      <p>${escapeHtml(request.purpose)}</p>
      <div class="candidate-list">
        ${request.suggestedPaths.map((path) => `
          <label><input type="checkbox" data-request-candidate="${request.id}" value="${escapeHtml(path)}" /> ${escapeHtml(path)}</label>
        `).join("") || "<span class='muted'>No suggested paths.</span>"}
      </div>
      ${request.selectedPaths.length ? `<div class="selected-paths">${request.selectedPaths.map((path) => `<code>${escapeHtml(path)}</code>`).join("")}</div>` : ""}
      <div class="row-actions">
        <button data-agent-pick="${request.id}">User Pick</button>
        <button data-agent-approve="${request.id}">Approve Selected</button>
        <button data-agent-reject="${request.id}">Reject</button>
      </div>
    </article>
  `;
}

async function renderInterface() {
  const [info, defaults] = await Promise.all([
    invoke("local_interface_info"),
    invoke("get_llm_defaults")
  ]);
  state.llmDefaults = defaults;
  els.view.innerHTML = `
    <section class="interface-panel">
      <h2>LLM-Readable Local Interface</h2>
      <p>Other local apps can request compact, query-scoped packets through Tauri commands or exported JSON files.</p>
      <dl>
        <dt>Database</dt><dd><code>${escapeHtml(info.dbPath)}</code></dd>
        <dt>Exports</dt><dd><code>${escapeHtml(info.exportDir)}</code></dd>
      </dl>
      <form id="llm-defaults-form" class="llm-options">
        <label>Default range
          <input name="defaultRangeDays" type="number" min="1" max="3650" value="${defaults.defaultRangeDays}" />
          <span>days</span>
        </label>
        <label>Max matches
          <input name="maxMatches" type="number" min="0" max="500" value="${defaults.maxMatches}" />
        </label>
        <label>Saved context
          <input name="savedContextLimit" type="number" min="0" max="100" value="${defaults.savedContextLimit}" />
        </label>
        <label>Top domains
          <input name="topDomainsLimit" type="number" min="3" max="50" value="${defaults.topDomainsLimit}" />
        </label>
        <label>Peak sensitivity
          <input name="peakSensitivity" type="range" min="30" max="90" step="2" value="${defaults.peakSensitivity}" />
          <span id="llm-peak-value">${defaults.peakSensitivity}%</span>
        </label>
        <label>Detail level
          <select name="detailLevel">
            ${["summary", "domains", "titles", "urls", "full"].map((level) => (
              `<option value="${level}" ${defaults.detailLevel === level ? "selected" : ""}>${level}</option>`
            )).join("")}
          </select>
        </label>
        <label class="check"><input name="includeMatchesByDefault" type="checkbox" ${defaults.includeMatchesByDefault ? "checked" : ""} /> include matches by default</label>
        <label class="check"><input name="includeSavedContext" type="checkbox" ${defaults.includeSavedContext ? "checked" : ""} /> include saved context</label>
        <label class="check"><input name="includeActivityPatterns" type="checkbox" ${defaults.includeActivityPatterns ? "checked" : ""} /> include activity patterns</label>
        <button>Save Defaults</button>
      </form>
      <h3>Read-only queries</h3>
      <ul>${info.readOnlyQueries.map((item) => `<li><code>${escapeHtml(item)}</code></li>`).join("")}</ul>
      <div class="packet-controls">
        <input id="packet-query" placeholder="Context packet query" value="${escapeHtml(state.filters.query)}" />
        <input id="packet-date-from" type="date" value="${escapeHtml(state.filters.dateFrom || "")}" />
        <input id="packet-date-to" type="date" value="${escapeHtml(state.filters.dateTo || "")}" />
        <select id="packet-tool">
          <option value="packet">Context packet</option>
          <option value="summary">Summary</option>
          <option value="activity">Activity patterns</option>
          <option value="slice">History slice</option>
        </select>
        <button id="preview-packet">Preview Packet</button>
        <button id="export-packet">Export JSON</button>
      </div>
      <pre id="packet-preview"></pre>
    </section>
  `;
}

function readPacketInput() {
  return {
    query: document.querySelector("#packet-query")?.value || null,
    dateFrom: document.querySelector("#packet-date-from")?.value || null,
    dateTo: document.querySelector("#packet-date-to")?.value || null
  };
}

async function previewLlmTool() {
  const input = readPacketInput();
  const tool = document.querySelector("#packet-tool")?.value || "packet";
  const command = {
    packet: "llm_context_packet",
    summary: "llm_history_summary",
    activity: "llm_activity_patterns",
    slice: "llm_history_slice"
  }[tool];
  const packet = await invoke(command, { input });
  document.querySelector("#packet-preview").textContent = JSON.stringify(packet, null, 2);
}

async function refreshSummary() {
  state.summary = await invoke("init_app");
  state.sources = state.summary.sources;
}

/// What is asked of the backend; the dates only where they apply.
function question(dates) {
  const { query, savedOnly, browser, category, domainKind } = state.filters;
  return { query, savedOnly, browser, category, domainKind, ...dates };
}

async function runSearch() {
  Object.assign(state.filters, { query: els.search.value, savedOnly: els.savedOnly.checked });
  await countHistory();
}

async function loadEras() {
  state.eras = eras(await invoke("history_overview", { input: {} }));
}

/// After a new search or filter, or new visits: everything is counted again.
async function countHistory(keepPage = false) {
  state.history = await invoke("history_overview", { input: question() });
  await loadRange(keepPage);
}

async function loadRange(keepPage = false) {
  state.overviewFor = "";
  if (!keepPage) state.timelinePage = {};
  state.visitsFor = "";
  if (state.tab === "sites") await loadSites();
  await showTimeline();
}

async function pickRange(from, to) {
  if (inAll()) {
    const { first, last } = historyEnds();
    // An end that is the end of the history stays open, so new visits come in. A single day stays that day.
    const [fromStart, toEnd] = [from <= first && to >= first, to >= last && from <= last];
    Object.assign(state.all, { from: fromStart ? "" : from, to: toEnd && (from !== to || fromStart) ? "" : to, listed: null });
  } else Object.assign(state.filters, { dateFrom: from, dateTo: to });
  await loadRange();
}

/// The history within the dates of the open tab, and in All every single visit of a few days,
/// which it shows by the hour. False if other dates were asked for on the way.
async function loadDates() {
  const { from, to } = dates();
  const wanted = datesKey();
  if (state.overviewFor === wanted) return true;
  const range = { dateFrom: from || null, dateTo: to || null };
  const shown = shownDates();
  const hourly = inAll() && shown.from <= shown.to && dayCount(shown.from, shown.to) <= HOURLY_DAYS;
  const [overview, list] = await Promise.all([
    from || to ? invoke("history_overview", { input: question(range) }) : state.history,
    hourly ? invoke("search_history", { input: question({ dateFrom: shown.from, dateTo: shown.to, limit: VISITS_AT_ONCE }) }) : null
  ]);
  if (datesKey() !== wanted) return false;
  state.overview = overview;
  // More than come at once: the days then, rather than hours with holes.
  if (inAll()) state.all.visits = list && list.visits.length === overview.visits ? list.visits : null;
  state.overviewFor = wanted;
  return true;
}

/// Draw, after fetching the visits of the open page if this mode shows single visits.
async function showTimeline() {
  const mode = state.timelineMode;
  if (!(await loadDates())) return;
  if (state.tab === "timeline" && !PERIOD_PAGE[mode] && mode !== "all" && state.overview.days.length) {
    const { items, start, end } = pageOf(mode);
    const [dateFrom, dateTo] = [items[end - 1].day, items[start].day];
    const wanted = `${dateFrom} ${dateTo}`;
    if (state.visitsFor !== wanted) {
      const { visits } = await invoke("search_history", { input: question({ dateFrom, dateTo, limit: VISITS_AT_ONCE }) });
      // Another page or range was asked for while this one was on its way.
      if (state.timelineMode !== mode || pageOf(mode).start !== start) return;
      state.visits = visits;
      state.visitsFor = wanted;
    }
  }
  // What is shown stands in the line on top; the status is for what is going on.
  setStatus("");
  renderShell();
}

async function loadSaved() {
  state.saved = await invoke("get_saved_context");
}

async function loadAgentTab() {
  const [requests, access] = await Promise.all([
    invoke("list_agent_requests"),
    // Not fatal: the access panel is informational, and the request workflow
    // below it must still work if a switch file cannot be read.
    invoke("agent_access_info").catch(() => null)
  ]);
  state.agentRequests = requests;
  state.agentAccess = access;
}

async function loadSites() {
  const { dateFrom, dateTo } = state.filters;
  const response = await invoke("list_sites", { input: { dateFrom: dateFrom || null, dateTo: dateTo || null } });
  state.sites = response.sites;
  for (const { domain, parentDomain, favicon } of state.sites) {
    if (!favicon) continue;
    state.favicons.set(domain, favicon);
    if (!state.favicons.has(parentDomain)) state.favicons.set(parentDomain, favicon);
  }
  state.sitesCoverage = response.coverage;
}

async function selectPage(pageId) {
  state.selectedPageId = Number(pageId);
  state.detail = await invoke("get_page_detail", { pageId: state.selectedPageId });
  renderShell();
}

async function importProfile(profile) {
  setStatus(`Importing ${[profile.browser, profile.profileName].filter(Boolean).join(" / ")}...`);
  const report = await invoke("import_profile", {
    profilePath: profile.path,
    browser: profile.browser
  });
  // After refreshAll, not before: it ends in runSearch, which sets its own
  // status and would otherwise wipe this one within the same tick.
  await refreshAll();
  setStatus(`Imported ${formatCount(report.insertedVisits)} new visits, skipped ${formatCount(report.skippedDuplicates)} duplicates.`);
}

async function refreshAll() {
  await refreshSummary();
  await loadSaved();
  await loadEras();
  if (state.tab === "agent") await loadAgentTab();
  await runSearch();
}

const REFRESH_AFTER_MS = 10 * 60 * 1000;
let refreshing = null;
let refreshedAt = 0;

/// Fetch every visit up to now. It runs beside whatever the user is doing: the range, the page
/// and a search that is being typed stay as they are.
function bringUpToDate() {
  refreshing ??= (async () => {
    const before = state.status;
    setStatus("Fetching new visits from the browsers…");
    try {
      const report = await invoke("refresh_all_sources");
      refreshedAt = Date.now();
      await refreshSummary();
      if (report.insertedVisits) {
        await loadEras();
        await countHistory(true);
      } else if (state.tab === "sources") renderShell();
      const reach = state.history?.days.at(-1)?.lastMs;
      setStatus([
        report.insertedVisits ? `${plural(report.insertedVisits, "new visit")}` : "No new visits",
        reach ? `up to ${new Date(reach).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}` : "",
        ...report.failures.map((failure) => `could not read ${failure}`)
      ].filter(Boolean).join(" · "));
    } catch (error) {
      setStatus(`${before} · could not fetch new visits: ${error}`);
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

window.addEventListener("focus", () => {
  if (refreshedAt && Date.now() - refreshedAt > REFRESH_AFTER_MS) bringUpToDate();
});

document.addEventListener("click", async (event) => {
  const button = event.target.closest("button");
  const pageLink = event.target.closest("[data-page]");
  if (pageLink && !button?.dataset.tab) {
    await selectPage(pageLink.dataset.page);
    return;
  }
  if (!button) return;

  try {
    if (button.dataset.timelinePage) {
      turnPage(state.timelineMode, button.dataset.timelinePage);
      await showTimeline();
      els.view.scrollTop = 0;
      return;
    }
    if (button.dataset.allFrom !== undefined) {
      await openInAll(button.dataset.allFrom, button.dataset.allTo);
      return;
    }
    if (button.dataset.allUnlist !== undefined) {
      state.all.listed = null;
      renderAll();
      return;
    }
    if (button.dataset.openFrom) {
      await goTo(button.dataset.openFrom, button.dataset.openTo, button.dataset.openMode || "day");
      els.view.scrollTop = 0;
      return;
    }
    if (button.id === "close-detail") {
      state.detail = null;
      state.selectedPageId = null;
      renderShell();
      return;
    }
    if (button.dataset.siteFilter) {
      await openSite(button.dataset.siteFilter);
      return;
    }
    if (button.dataset.siteWindow) {
      const { from, to } = range.preset(Number(button.dataset.siteWindow));
      await pickRange(from, to);
      return;
    }
    if (button.id === "site-expand") {
      state.siteView.expand = !state.siteView.expand;
      renderSites();
      return;
    }
    if (button.id === "site-legend") {
      state.siteView.showLegend = !state.siteView.showLegend;
      renderSites();
      return;
    }
    if (button.id === "site-reset") {
      Object.assign(state.siteView, {
        query: "", sort: "visits", dir: "desc", group: "parent", browser: "all", domainKind: "all",
        minVisits: 0, savedOnly: false, limit: 150, expand: false, showLegend: true
      });
      await pickRange("", "");
      return;
    }
    if (button.dataset.tab) {
      state.tab = button.dataset.tab;
      if (state.tab === "saved") await loadSaved();
      if (state.tab === "sites") await loadSites();
      if (state.tab === "agent") await loadAgentTab();
      if (state.tab === "timeline") await showTimeline();
      else renderShell();
      return;
    }
    if (button.dataset.timelineMode) {
      state.timelineMode = button.dataset.timelineMode;
      localStorage.setItem(MODE_KEY, state.timelineMode);
      state.tab = "timeline";
      await showTimeline();
      els.view.scrollTop = 0;
      return;
    }
    if (button.id === "refresh-sources" || button.id === "refresh") {
      button.disabled = true;
      await bringUpToDate();
      button.disabled = false;
      return;
    }
    if (button.id === "compact-agents") {
      button.disabled = true;
      const result = await invoke("compact_for_agents");
      const saved = Math.max(0, result.walBytesBefore - result.walBytesAfter);
      setStatus(`${result.checkpoint || "Compacted"} · write-ahead log ${bytes(result.walBytesBefore)} to ${bytes(result.walBytesAfter)} (${bytes(saved)} less for every reader to copy).`);
      await loadAgentTab();
      renderShell();
      return;
    }
    if (button.id === "detect-profiles") {
      state.profiles = await invoke("detect_profiles");
      setStatus(`Detected ${state.profiles.length} importable profiles.`);
      renderShell();
    }
    if (button.id === "pick-profile") {
      const selected = await invoke("pick_profile_folder");
      if (selected) {
        await importProfile({
          path: selected,
          browser: null, // the folder tells
          profileName: selected.split(/[\\/]/).at(-1)
        });
      }
    }
    if (button.dataset.importProfile) {
      await importProfile(state.profiles[Number(button.dataset.importProfile)]);
    }
    if (button.dataset.toggleExclusion) {
      const profile = state.profiles[Number(button.dataset.toggleExclusion)];
      if (profile.excluded) await invoke("remove_profile_exclusion", { profilePath: profile.path });
      else await invoke("exclude_profile", { profilePath: profile.path, reason: "User excluded in source picker" });
      state.profiles = await invoke("detect_profiles");
      renderShell();
    }
    if (button.id === "run-search") await runSearch();
    if (button.id === "save-meta") {
      const tags = document.querySelector("#tags").value.split(",").map((tag) => tag.trim()).filter(Boolean);
      const pinned = document.querySelector("#pin-page").checked;
      const note = document.querySelector("#note").value;
      await invoke("update_page_meta", { input: { pageId: state.selectedPageId, pinned, tags, note } });
      await loadSaved();
      await selectPage(state.selectedPageId);
      setStatus("Saved page context.");
    }
    if (button.dataset.sourceExclude) {
      const source = state.sources.find((item) => item.id === Number(button.dataset.sourceExclude));
      await invoke("set_source_excluded", { sourceId: source.id, excluded: !source.excluded });
      await refreshAll();
    }
    if (button.dataset.sourceDelete) {
      await invoke("delete_source", { sourceId: Number(button.dataset.sourceDelete) });
      state.detail = null;
      await refreshAll();
    }
    if (button.dataset.agentPick) {
      await userPickForRequest(Number(button.dataset.agentPick));
    }
    if (button.dataset.agentApprove) {
      const id = Number(button.dataset.agentApprove);
      const selected = [...document.querySelectorAll(`[data-request-candidate="${id}"]:checked`)].map((input) => input.value);
      await invoke("resolve_agent_request", { requestId: id, selectedPaths: selected, approved: true });
      state.agentRequests = await invoke("list_agent_requests");
      renderShell();
    }
    if (button.dataset.agentReject) {
      await invoke("resolve_agent_request", { requestId: Number(button.dataset.agentReject), selectedPaths: [], approved: false });
      state.agentRequests = await invoke("list_agent_requests");
      renderShell();
    }
    if (button.id === "preview-packet") {
      await previewLlmTool();
    }
    if (button.id === "export-packet") {
      const path = await invoke("export_context_packet", { query: document.querySelector("#packet-query").value });
      setStatus(`Exported context packet: ${path}`);
    }
  } catch (error) {
    setStatus(String(error));
  }
});

document.addEventListener("submit", async (event) => {
  if (event.target.id === "llm-defaults-form") {
    event.preventDefault();
    const data = new FormData(event.target);
    const input = {
      defaultRangeDays: Number(data.get("defaultRangeDays")),
      maxMatches: Number(data.get("maxMatches")),
      savedContextLimit: Number(data.get("savedContextLimit")),
      topDomainsLimit: Number(data.get("topDomainsLimit")),
      peakSensitivity: Number(data.get("peakSensitivity")),
      detailLevel: data.get("detailLevel"),
      includeMatchesByDefault: data.has("includeMatchesByDefault"),
      includeSavedContext: data.has("includeSavedContext"),
      includeActivityPatterns: data.has("includeActivityPatterns")
    };
    try {
      state.llmDefaults = await invoke("update_llm_defaults", { input });
      setStatus("Saved LLM interface defaults.");
      renderShell();
    } catch (error) {
      setStatus(String(error));
    }
    return;
  }
  if (event.target.id !== "agent-form") return;
  event.preventDefault();
  const data = new FormData(event.target);
  const input = {
    title: data.get("title"),
    mode: data.get("mode"),
    purpose: data.get("purpose"),
    access: data.get("access"),
    suggestedPaths: String(data.get("paths") || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  };
  try {
    await invoke("create_agent_request", { input });
    state.agentRequests = await invoke("list_agent_requests");
    setStatus("Created agent request.");
    renderShell();
  } catch (error) {
    setStatus(String(error));
  }
});

async function userPickForRequest(id) {
  const request = state.agentRequests.find((item) => item.id === id);
  if (!request) return;
  let selected;
  if (request.mode === "select_folder" || request.mode === "approve_read_write_access") {
    selected = await open({ directory: true, multiple: request.mode !== "select_folder" });
  } else {
    selected = await open({ directory: false, multiple: request.mode === "select_multiple_files" });
  }
  const selectedPaths = Array.isArray(selected) ? selected : selected ? [selected] : [];
  if (!selectedPaths.length) return;
  await invoke("resolve_agent_request", { requestId: id, selectedPaths, approved: true });
  state.agentRequests = await invoke("list_agent_requests");
  setStatus("User selection recorded.");
  renderShell();
}

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !state.all.listed) return;
  state.all.listed = null;
  if (inAll()) renderAll();
});

els.search.addEventListener("keydown", (event) => {
  if (event.key === "Enter") runSearch();
});

/// The Sites page redraws itself wholesale, which would otherwise drop the
/// caret out of the control being typed in.
function renderSitesKeepingFocus() {
  const active = document.activeElement;
  const id = active?.id;
  const start = active?.selectionStart;
  const end = active?.selectionEnd;
  renderSites();
  if (!id) return;
  const restored = document.querySelector(`#${CSS.escape(id)}`);
  if (!restored) return;
  restored.focus();
  if (start != null && typeof restored.setSelectionRange === "function") {
    try {
      restored.setSelectionRange(start, end);
    } catch {
      /* date and number inputs reject selection ranges */
    }
  }
}

document.addEventListener("input", (event) => {
  if (event.target.id === "site-query") {
    state.siteView.query = event.target.value;
    renderSitesKeepingFocus();
  }
  if (event.target.id === "setting-peak-sensitivity") {
    state.settings.peakSensitivity = Number(event.target.value);
    renderShell();
  }
  if (event.target.name === "peakSensitivity") {
    const value = document.querySelector("#llm-peak-value");
    if (value) value.textContent = `${event.target.value}%`;
  }
});

document.addEventListener("change", async (event) => {
  const target = event.target;
  if (target.id === "filter-browser") {
    state.filters.browser = target.value;
    await runSearch();
  }
  if (target.id === "filter-category") {
    state.filters.category = target.value;
    await runSearch();
  }
  if (target.id === "filter-domain-kind") {
    state.filters.domainKind = target.value;
    await runSearch();
  }
  if (target.id === "setting-favicons") {
    state.settings.showFavicons = target.checked;
    renderShell();
  }
  if (target.id === "setting-labels") {
    state.settings.persistentLabels = target.checked;
    renderShell();
  }
  if (target.id === "setting-peak-hours") {
    state.settings.peakHours = target.checked;
    renderShell();
  }
  if (target.id === "setting-peak-sensitivity") {
    state.settings.peakSensitivity = Number(target.value);
    renderShell();
  }
  if (target.id === "setting-jitter") {
    state.settings.jitter = target.checked;
    renderShell();
  }
  if (target.id === "setting-density") {
    state.settings.density = target.value;
    renderShell();
  }
  if (target.id === "setting-lanes") {
    state.settings.laneCount = Number(target.value);
    renderShell();
  }
  if (target.id === "setting-color") {
    state.settings.colorBy = target.value;
    renderShell();
  }
  if (target.id === "site-sort") {
    state.siteView.sort = target.value;
    renderSites();
  }
  if (target.id === "site-dir") {
    state.siteView.dir = target.value;
    renderSites();
  }
  if (target.id === "site-browser") {
    state.siteView.browser = target.value;
    renderSites();
  }
  if (target.id === "site-kind") {
    state.siteView.domainKind = target.value;
    renderSites();
  }
  if (target.id === "site-min-visits") {
    state.siteView.minVisits = Number(target.value);
    renderSites();
  }
  if (target.id === "site-saved-only") {
    state.siteView.savedOnly = target.checked;
    renderSites();
  }
  if (target.id === "site-group") {
    state.siteView.group = target.value;
    renderSites();
  }
  if (target.id === "site-limit") {
    state.siteView.limit = Number(target.value);
    renderSites();
  }
});

const range = createRange({
  row: els.range,
  read: () => ({ overview: state.history, eras: state.eras, ...dates() }),
  pick: (from, to) => pickRange(from, to).catch((error) => setStatus(String(error))),
  dragging: (from, to) => saySummary({ from, to })
});

const bars = createBars({
  line: document.querySelector(".top-line"),
  section: document.querySelector("#said"),
  dates: document.querySelector("#said-dates"),
  bars: document.querySelector("#bars"),
  range: els.range,
  view: els.view,
  search: els.search
});

let drawnWidth = 0;
new ResizeObserver(() => {
  const width = els.view.clientWidth;
  if (width === drawnWidth) return;
  drawnWidth = width;
  if (inAll() && state.overview) renderTimeline();
}).observe(els.view);

startAbcTests({
  range,
  bars,
  // Brings up what a letter is about while it is pointed at.
  async show(mode) {
    if (state.tab === "timeline" && (!mode || state.timelineMode === mode)) return;
    state.tab = "timeline";
    if (mode) state.timelineMode = mode;
    if (state.overview) await showTimeline();
  }
});

(async function boot() {
  try {
    await refreshSummary();
    state.profiles = await invoke("detect_profiles");
    await loadSites();
    await loadSaved();
    await loadEras();
    await runSearch();
    await bringUpToDate();
  } catch (error) {
    setStatus(String(error));
    renderShell();
  }
})();
