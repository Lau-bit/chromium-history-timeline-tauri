import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import "./styles.css";

const app = document.querySelector("#app");
const DAY_TIMELINE_PAGE_SIZE = 14;
const DAY_TIMELINE_PAGE_STEP = 10;
const LONG_TIMELINE_PAGE_SIZE = 12;

const state = {
  tab: "timeline",
  timelineMode: "2d",
  summary: null,
  profiles: [],
  sources: [],
  visits: [],
  selectedPageId: null,
  detail: null,
  saved: [],
  sites: [],
  agentRequests: [],
  llmDefaults: null,
  status: "Ready",
  filters: { query: "", dateFrom: "", dateTo: "", savedOnly: false, browser: "all", category: "all", domainKind: "all", limit: 700 },
  settings: { showFavicons: true, persistentLabels: false, density: "comfortable", laneCount: 7, jitter: true, colorBy: "domain", peakHours: false, peakSensitivity: 62 },
  timelinePage: { "2d": 0, list: 0, day: 0, week: 0, month: 0 },
  siteView: { query: "", sort: "visits", dir: "desc" }
};

app.innerHTML = `
  <main class="workspace">
    <header class="toolbar">
      <div class="browser-controls">
        <div class="toolbar-brand">
          <div class="mark">HT</div>
          <strong>History</strong>
        </div>
        <div class="searchbox">
          <input id="search" placeholder="Search title, URL, domain, date..." />
        </div>
        <input id="date-from" type="date" title="Filter visits from this date" />
        <input id="date-to" type="date" title="Filter visits through this date" />
        <label class="check" title="Show only pages you intentionally saved: pinned pages, tagged pages, or pages with notes."><input id="saved-only" type="checkbox" /> saved</label>
        <div class="mode-toggle" aria-label="Timeline mode">
          <button data-timeline-mode="2d" class="active" title="Daily 2D graph with one fixed 00-24 scale per day">2D</button>
          <button data-timeline-mode="day" title="Daily summary cards with activity visualizations">Day</button>
          <button data-timeline-mode="week" title="Weekly summary cards, paged 12 weeks at a time">Week</button>
          <button data-timeline-mode="month" title="Monthly summary cards, paged 12 months at a time">Month</button>
          <button data-timeline-mode="list" title="Chronological visit list grouped by day and session">List</button>
        </div>
        <button id="run-search" title="Run the current search and date filters">Search</button>
        <button id="refresh" title="Refresh imported source summaries and rerun the current search">Refresh</button>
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
            <summary title="Import Chrome or Vivaldi profile history">Import</summary>
            <div class="ribbon-panel-body">
              <div class="stack">
                <button id="detect-profiles" title="Find Chrome and Vivaldi profiles on this Windows account">Detect Chrome/Vivaldi</button>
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

    <div id="view" class="view"></div>
    <footer id="status" class="status"></footer>
  </main>

  <aside class="detail">
    <div id="detail-view" class="detail-empty">
      <h2>Page Detail</h2>
      <p>Select a visit to inspect counts, nearby history, related pages, tags, pins, and notes.</p>
    </div>
  </aside>
`;

const els = {
  view: document.querySelector("#view"),
  status: document.querySelector("#status"),
  profileList: document.querySelector("#profile-list"),
  summary: document.querySelector("#summary"),
  detail: document.querySelector("#detail-view"),
  search: document.querySelector("#search"),
  dateFrom: document.querySelector("#date-from"),
  dateTo: document.querySelector("#date-to"),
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

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[char]);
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
  if (state.tab === "timeline") renderTimeline();
  if (state.tab === "saved") renderSaved();
  if (state.tab === "sites") renderSites();
  if (state.tab === "sources") renderSources();
  if (state.tab === "agent") renderAgent();
  if (state.tab === "interface") renderInterface();
  els.status.textContent = state.status;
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

function categoryForVisit(visit) {
  const value = `${visit.domain} ${visit.title} ${visit.url}`.toLowerCase();
  if (visit.pinned || visit.note || visit.tags?.length) return "saved";
  if (/(github|gitlab|stackoverflow|localhost|developer|docs\.|npmjs|crates\.io|rust|python|tauri|vite)/.test(value)) return "dev";
  if (/(youtube|netflix|spotify|deezer|twitch|video|music|podcast)/.test(value)) return "media";
  if (/(google|duckduckgo|bing|search|chatgpt|claude|perplexity)/.test(value)) return "search";
  if (/(amazon|ebay|shop|store|cart|checkout|binance|bank|paypal|stripe|price)/.test(value)) return "shopping";
  return "other";
}

function parentDomain(domain) {
  const parts = String(domain || "").split(".").filter(Boolean);
  return parts.length <= 2 ? parts.join(".") : parts.slice(-2).join(".");
}

function visibleVisits() {
  return state.visits.filter((visit) => {
    if (state.filters.browser !== "all" && visit.browser !== state.filters.browser) return false;
    if (state.filters.category === "tagged" && !visit.tags?.length) return false;
    else if (state.filters.category === "noted" && !visit.note) return false;
    else if (state.filters.category !== "all" && state.filters.category !== "tagged" && state.filters.category !== "noted" && categoryForVisit(visit) !== state.filters.category) return false;
    if (state.filters.domainKind === "root" && visit.domain !== parentDomain(visit.domain)) return false;
    if (state.filters.domainKind === "subdomain" && visit.domain === parentDomain(visit.domain)) return false;
    return true;
  });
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

function weekStartDate(ms) {
  const date = new Date(ms);
  const day = (date.getDay() + 6) % 7;
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() - day);
  return date;
}

function formatDateKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function dayStartMs(dayKey) {
  const [year, month, day] = String(dayKey).split("-").map(Number);
  return new Date(year, (month || 1) - 1, day || 1, 0, 0, 0, 0).getTime();
}

function formatMonthKey(ms) {
  const date = new Date(ms);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function periodKey(visit, mode) {
  if (mode === "day") return visit.day;
  if (mode === "week") return `Week of ${formatDateKey(weekStartDate(visit.visitTimeMs))}`;
  return formatMonthKey(visit.visitTimeMs);
}

function aggregateDomains(visits, limit = 8) {
  const map = new Map();
  for (const visit of visits) {
    const key = visit.domain || "unknown";
    if (!map.has(key)) {
      map.set(key, { domain: key, visits: 0, pages: new Set(), favicon: visit.favicon, category: categoryForVisit(visit) });
    }
    const item = map.get(key);
    item.visits += 1;
    item.pages.add(visit.pageId);
    if (!item.favicon && visit.favicon) item.favicon = visit.favicon;
  }
  return [...map.values()]
    .map((item) => ({ ...item, pages: item.pages.size }))
    .sort((a, b) => b.visits - a.visits || a.domain.localeCompare(b.domain))
    .slice(0, limit);
}

function periodStats(visits, mode) {
  const buckets = new Map();
  for (const visit of visits) {
    const key = periodKey(visit, mode);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(visit);
  }
  const periods = [...buckets.entries()]
    .map(([key, items]) => {
      const sorted = [...items].sort((a, b) => a.visitTimeMs - b.visitTimeMs);
      const pages = new Set(items.map((visit) => visit.pageId));
      const domains = aggregateDomains(items, 10);
      const hours = Array.from({ length: 24 }, () => 0);
      const weekdays = Array.from({ length: 7 }, () => 0);
      for (const visit of items) {
        const parts = localDateParts(visit.visitTimeMs);
        hours[parts.hour] += 1;
        weekdays[(parts.weekday + 6) % 7] += 1;
      }
      return {
        key,
        visits: items.length,
        pages: pages.size,
        domains,
        hours,
        weekdays,
        first: sorted[0]?.visitTime,
        last: sorted.at(-1)?.visitTime
      };
    })
    .sort((a, b) => b.key.localeCompare(a.key));
  const maxVisits = Math.max(1, ...periods.map((period) => period.visits));
  return { periods, maxVisits };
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
  const visits = visibleVisits();
  if (!visits.length) {
    els.view.innerHTML = `
      <section class="empty">
        <h2>No visits loaded</h2>
        <p>Import a Chrome or Vivaldi profile, then search or browse the timeline.</p>
      </section>
    `;
    return;
  }

  if (state.timelineMode === "list") {
    renderTimelineList(visits);
  } else if (["day", "week", "month"].includes(state.timelineMode)) {
    renderAggregateTimeline(visits, state.timelineMode);
  } else {
    renderTimeline2d(visits);
  }
}

function timelinePageSize(mode) {
  if (mode === "week" || mode === "month") return LONG_TIMELINE_PAGE_SIZE;
  return DAY_TIMELINE_PAGE_SIZE;
}

function timelinePageStep(mode) {
  if (mode === "week" || mode === "month") return LONG_TIMELINE_PAGE_SIZE;
  return DAY_TIMELINE_PAGE_STEP;
}

function pageItems(items, mode) {
  const pageSize = timelinePageSize(mode);
  const maxStart = Math.max(0, items.length - pageSize);
  const start = Math.min(state.timelinePage[mode] ?? 0, maxStart);
  state.timelinePage[mode] = start;
  return {
    start,
    pageSize,
    visible: items.slice(start, start + pageSize),
    total: items.length
  };
}

function timelineNav(mode, start, pageSize, total) {
  if (total <= pageSize) return "";
  const end = Math.min(total, start + pageSize);
  const unit = mode === "week" ? "weeks" : mode === "month" ? "months" : "days";
  const step = timelinePageStep(mode);
  return `
    <div class="timeline-pager" title="Use arrows to page through ${unit}.">
      <button data-timeline-page="prev" title="Show previous ${Math.min(step, total)} ${unit}">‹</button>
      <span>${start + 1}-${end} of ${total} ${unit}</span>
      <button data-timeline-page="next" title="Show next ${Math.min(step, total)} ${unit}">›</button>
    </div>
  `;
}

function renderTimelineList(visits) {
  const groups = [...groupVisits(visits).entries()];
  const page = pageItems(groups, "list");
  els.view.innerHTML = `
    ${timelineNav("list", page.start, page.pageSize, page.total)}
    <section class="timeline">
      ${page.visible.map(([day, sessions]) => `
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

function renderAggregateTimeline(visits, mode) {
  const { periods, maxVisits } = periodStats(visits, mode);
  const page = pageItems(periods, mode);
  els.view.innerHTML = `
    ${timelineNav(mode, page.start, page.pageSize, page.total)}
    <section class="aggregate-timeline ${mode}-timeline">
      ${page.visible.map((period) => renderPeriodPanel(period, mode, maxVisits)).join("")}
    </section>
  `;
}

function renderPeriodPanel(period, mode, maxVisits) {
  const top = period.domains[0];
  const relative = Math.max(4, (period.visits / maxVisits) * 100);
  return `
    <article class="period-card">
      <header>
        <div>
          <span>${escapeHtml(mode.toUpperCase())}</span>
          <h2>${escapeHtml(period.key)}</h2>
        </div>
        <div class="period-metrics">
          <strong>${period.visits}</strong>
          <span>visits</span>
          <strong>${period.pages}</strong>
          <span>pages</span>
        </div>
      </header>
      <div class="relative-meter" title="Relative popularity against the busiest ${escapeHtml(mode)}">
        <span style="width:${relative}%"></span>
      </div>
      <div class="period-summary">
        <span>${escapeHtml(period.first || "unknown")}</span>
        <span>${top ? `Top: ${escapeHtml(top.domain)} (${top.visits})` : "No dominant site"}</span>
        <span>${escapeHtml(period.last || "unknown")}</span>
      </div>
      <div class="viz-grid">
        <section class="viz-panel">
          <h3>Relative Popularity</h3>
          <div class="popularity-list">
            ${renderPopularityBars(period.domains)}
          </div>
        </section>
        <section class="viz-panel">
          <h3>Hourly Activity</h3>
          ${renderSparkBars(period.hours, 24, "hour")}
        </section>
        ${mode === "day" ? `
          <section class="viz-panel">
            <h3>Visit Categories</h3>
            ${renderCategoryBars(period.key)}
          </section>
        ` : `
          <section class="viz-panel">
            <h3>Weekday Mix</h3>
            ${renderWeekdayBars(period.weekdays)}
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
      <b>${domain.visits}</b>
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

function renderWeekdayBars(values) {
  const labels = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const max = Math.max(1, ...values);
  return `
    <div class="weekday-bars">
      ${values.map((value, index) => `
        <div>
          <span>${labels[index]}</span>
          <i style="height:${Math.max(5, (value / max) * 100)}%"></i>
          <b>${value}</b>
        </div>
      `).join("")}
    </div>
  `;
}

function renderCategoryBars(dayKey) {
  const visits = visibleVisits().filter((visit) => visit.day === dayKey);
  const counts = new Map();
  for (const visit of visits) {
    const category = categoryForVisit(visit);
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  const rows = [...counts.entries()].sort((a, b) => b[1] - a[1]);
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
  const groups = [...groupVisits(visits).entries()];
  const page = pageItems(groups, "2d");
  els.view.innerHTML = `
    ${timelineNav("2d", page.start, page.pageSize, page.total)}
    <section class="timeline-2d density-${state.settings.density} ${state.settings.persistentLabels ? "labels-persist" : ""}">
      ${page.visible.map(([day, sessions]) => render2dDay(day, [...sessions.values()].flat())).join("")}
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
  const colorKind = state.settings.colorBy === "browser" ? visit.browser : state.settings.colorBy === "category" ? categoryForVisit(visit) : visit.domain;
  const hue = Math.abs([...String(colorKind)].reduce((total, char) => total + char.charCodeAt(0), 0) % 360);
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
      class="visit-label ${persistentLabel ? "label-persistent" : ""} ${state.selectedPageId === visit.pageId ? "selected" : ""}"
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

function renderDetail() {
  const detail = state.detail;
  if (!detail) {
    els.detail.className = "detail-empty";
    els.detail.innerHTML = `
      <h2>Page Detail</h2>
      <p>Select a visit to inspect counts, nearby history, related pages, tags, pins, and notes.</p>
    `;
    return;
  }
  els.detail.className = "";
  els.detail.innerHTML = `
    <div class="detail-head">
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

function renderSites() {
  const query = state.siteView.query.toLowerCase();
  const filtered = state.sites.filter((site) => site.domain.toLowerCase().includes(query));
  filtered.sort((a, b) => {
    const dir = state.siteView.dir === "asc" ? 1 : -1;
    if (state.siteView.sort === "domain") return a.domain.localeCompare(b.domain) * dir;
    if (state.siteView.sort === "pages") return ((a.pageCount - b.pageCount) || a.domain.localeCompare(b.domain)) * dir;
    if (state.siteView.sort === "last") return (((a.lastVisitMs ?? 0) - (b.lastVisitMs ?? 0)) || a.domain.localeCompare(b.domain)) * dir;
    return ((a.visitCount - b.visitCount) || a.domain.localeCompare(b.domain)) * dir;
  });

  const grouped = new Map();
  for (const site of filtered) {
    if (!grouped.has(site.parentDomain)) grouped.set(site.parentDomain, []);
    grouped.get(site.parentDomain).push(site);
  }

  els.view.innerHTML = `
    <section class="sites-view">
      <div class="sites-controls">
        <input id="site-query" placeholder="Filter domains and subdomains" value="${escapeHtml(state.siteView.query)}" />
        <select id="site-sort">
          <option value="visits" ${state.siteView.sort === "visits" ? "selected" : ""}>Visits</option>
          <option value="pages" ${state.siteView.sort === "pages" ? "selected" : ""}>Pages</option>
          <option value="last" ${state.siteView.sort === "last" ? "selected" : ""}>Last visit</option>
          <option value="domain" ${state.siteView.sort === "domain" ? "selected" : ""}>Domain</option>
        </select>
        <select id="site-dir">
          <option value="desc" ${state.siteView.dir === "desc" ? "selected" : ""}>Descending</option>
          <option value="asc" ${state.siteView.dir === "asc" ? "selected" : ""}>Ascending</option>
        </select>
      </div>
      <div class="site-groups">
        ${[...grouped.entries()].map(([parent, sites]) => {
          const visits = sites.reduce((total, site) => total + site.visitCount, 0);
          const pages = sites.reduce((total, site) => total + site.pageCount, 0);
          const root = sites.find((site) => site.domain === parent) || sites[0];
          return `
            <details class="site-group" ${query ? "open" : ""}>
              <summary>
                <strong>${faviconHtml(root)}${escapeHtml(parent)}</strong>
                <em>${visits} visits</em>
                <em>${pages} pages</em>
                <small>${sites.length} ${sites.length === 1 ? "domain" : "domains"}</small>
              </summary>
              <div class="site-list">
                ${sites.map((site) => `
                  <article class="site-row">
                    <div>
                      <strong>${faviconHtml(site)}${escapeHtml(site.domain)}</strong>
                      <span>${site.firstVisit || "unknown"} - ${site.lastVisit || "unknown"}</span>
                    </div>
                    <span>${site.visitCount} visits</span>
                    <span>${site.pageCount} pages</span>
                    <span>${site.savedCount} saved</span>
                  </article>
                `).join("")}
              </div>
            </details>
          `;
        }).join("") || "<p class='muted'>No domains found.</p>"}
      </div>
    </section>
  `;
}

function renderSources() {
  els.view.innerHTML = `
    <section class="source-table">
      <header>
        <h2>Imported Sources</h2>
        <p>Delete or exclude sources without touching browser files.</p>
      </header>
      ${state.sources.map((source) => `
        <article class="source-row">
          <div>
            <strong>${escapeHtml(source.browser)} / ${escapeHtml(source.profileName)}</strong>
            <span>${escapeHtml(source.profilePath)}</span>
          </div>
          <span>${source.visitCount} visits</span>
          <span>${source.excluded ? "Excluded" : "Active"}</span>
          <button data-source-exclude="${source.id}" title="${source.excluded ? "Include this source in timeline searches again" : "Exclude this source from timeline searches"}">${source.excluded ? "Include" : "Exclude"}</button>
          <button data-source-delete="${source.id}" class="danger" title="Remove this imported source from the app database only">Delete</button>
        </article>
      `).join("") || "<p class='muted'>No imported sources.</p>"}
    </section>
  `;
}

function renderAgent() {
  els.view.innerHTML = `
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

async function runSearch() {
  state.filters = {
    query: els.search.value,
    dateFrom: els.dateFrom.value || null,
    dateTo: els.dateTo.value || null,
    savedOnly: els.savedOnly.checked,
    browser: state.filters.browser,
    category: state.filters.category,
    domainKind: state.filters.domainKind,
    limit: 700
  };
  const response = await invoke("search_history", { input: state.filters });
  state.visits = response.visits;
  state.timelinePage = { "2d": 0, list: 0, day: 0, week: 0, month: 0 };
  setStatus(`${response.total} visits shown`);
  renderShell();
}

async function loadSaved() {
  state.saved = await invoke("get_saved_context");
}

async function selectPage(pageId) {
  state.selectedPageId = Number(pageId);
  state.detail = await invoke("get_page_detail", { pageId: state.selectedPageId });
  renderShell();
}

async function importProfile(profile) {
  setStatus(`Importing ${profile.browser} / ${profile.profileName}...`);
  const report = await invoke("import_profile", {
    profilePath: profile.path,
    browser: profile.browser
  });
  setStatus(`Imported ${report.insertedVisits} new visits, skipped ${report.skippedDuplicates} duplicates.`);
  await refreshAll();
}

async function refreshAll() {
  await refreshSummary();
  await loadSaved();
  if (state.tab === "sites") state.sites = await invoke("list_sites");
  if (state.tab === "agent") state.agentRequests = await invoke("list_agent_requests");
  await runSearch();
}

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
      const mode = state.timelineMode;
      const visits = visibleVisits();
      const total = ["day", "week", "month"].includes(mode)
        ? periodStats(visits, mode).periods.length
        : [...groupVisits(visits).entries()].length;
      const pageSize = timelinePageSize(mode);
      const step = timelinePageStep(mode);
      if (total > pageSize) {
        const maxStart = Math.max(0, total - pageSize);
        const current = state.timelinePage[mode] ?? 0;
        if (button.dataset.timelinePage === "next") {
          state.timelinePage[mode] = current >= maxStart ? 0 : Math.min(maxStart, current + step);
        } else {
          state.timelinePage[mode] = current <= 0 ? maxStart : Math.max(0, current - step);
        }
      }
      renderShell();
      return;
    }
    if (button.dataset.siteFilter) {
      state.siteView.query = button.dataset.siteFilter;
      state.tab = "sites";
      state.sites = await invoke("list_sites");
      renderShell();
      return;
    }
    if (button.dataset.tab) {
      state.tab = button.dataset.tab;
      if (state.tab === "saved") await loadSaved();
      if (state.tab === "sites") state.sites = await invoke("list_sites");
      if (state.tab === "agent") state.agentRequests = await invoke("list_agent_requests");
      renderShell();
      return;
    }
    if (button.dataset.timelineMode) {
      state.timelineMode = button.dataset.timelineMode;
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
          browser: selected.toLowerCase().includes("vivaldi") ? "Vivaldi" : "Chrome",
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
    if (button.id === "refresh") await refreshAll();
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

els.search.addEventListener("keydown", (event) => {
  if (event.key === "Enter") runSearch();
});

document.addEventListener("input", (event) => {
  if (event.target.id === "site-query") {
    state.siteView.query = event.target.value;
    renderSites();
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
    renderShell();
  }
  if (target.id === "filter-category") {
    state.filters.category = target.value;
    renderShell();
  }
  if (target.id === "filter-domain-kind") {
    state.filters.domainKind = target.value;
    renderShell();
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
});

(async function boot() {
  try {
    await refreshSummary();
    state.profiles = await invoke("detect_profiles");
    state.sites = await invoke("list_sites");
    await loadSaved();
    await runSearch();
  } catch (error) {
    setStatus(String(error));
    renderShell();
  }
})();
