// Days, periods and ranges of the history overview. No page and no app in here:
// tests/history.test.mjs runs it as it is.
//
// A day is "YYYY-MM-DD" text throughout: it sorts as text and cannot slip a day in a time zone.

export const CATEGORIES = ["saved", "dev", "media", "search", "shopping", "other"];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY_MS = 86_400_000;
const utc = (day) => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
const text = (ms) => new Date(ms).toISOString().slice(0, 10);

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

export const formatCount = (value) => Number(value ?? 0).toLocaleString("en-US");
export const plural = (count, word) => `${formatCount(count)} ${word}${count === 1 ? "" : "s"}`;

export const addDays = (day, count) => text(utc(day) + count * DAY_MS);
/// Both ends included.
export const dayCount = (from, to) => Math.round((utc(to) - utc(from)) / DAY_MS) + 1;
/// 0 is Monday.
export const weekday = (day) => (new Date(utc(day)).getUTCDay() + 6) % 7;
const monthEnd = (month) => text(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0));

export function formatDay(day) {
  return `${Number(day.slice(8, 10))} ${MONTHS[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`;
}
export function formatRange(from, to) {
  return from === to ? formatDay(from) : `${formatDay(from)} → ${formatDay(to)}`;
}
export const monthName = (month) => MONTHS[Number(month.slice(5, 7)) - 1];

/// What a date field understands: a day, a month or a year, as 2026-07-01, 2026-07, 2026,
/// 1.7.2026 or 7.2026. A month or a year gives its first day, or its last for the end of a
/// range. "" for nothing, null for something that is not a date.
export function parseDay(value, isEnd = false) {
  const typed = String(value ?? "").trim();
  if (!typed) return "";
  const found = typed.match(/^(?<year>\d{4})(-(?<month>\d{1,2})(-(?<day>\d{1,2}))?)?$/)
    || typed.match(/^((?<day>\d{1,2})\.)?(?<month>\d{1,2})\.(?<year>\d{4})$/);
  if (!found) return null;
  const { year, month, day } = found.groups;
  const pad = (number) => String(number).padStart(2, "0");
  if (!month) return isEnd ? `${year}-12-31` : `${year}-01-01`;
  if (month < 1 || month > 12) return null;
  if (!day) return isEnd ? monthEnd(`${year}-${pad(month)}`) : `${year}-${pad(month)}-01`;
  const full = `${year}-${pad(month)}-${pad(day)}`;
  return day >= 1 && full <= monthEnd(full) ? full : null;
}

export function periodOf(day, mode) {
  if (mode === "week") return addDays(day, -weekday(day));
  if (mode === "month") return day.slice(0, 7);
  if (mode === "year") return day.slice(0, 4);
  return day;
}

export function periodRange(key, mode) {
  if (mode === "week") return { from: key, to: addDays(key, 6) };
  if (mode === "month") return { from: `${key}-01`, to: monthEnd(key) };
  if (mode === "year") return { from: `${key}-01-01`, to: `${key}-12-31` };
  return { from: key, to: key };
}

export function periodTitle(key, mode) {
  if (mode === "week") return `${formatDay(key)} → ${formatDay(addDays(key, 6))}`;
  if (mode === "month") return `${monthName(key)} ${key.slice(0, 4)}`;
  if (mode === "year") return key;
  return formatDay(key);
}

/// The registrable name, near enough: the last two parts. An address stays whole.
export function rootDomain(domain) {
  const parts = String(domain || "").split(".").filter(Boolean);
  return parts.length <= 2 || parts.every((part) => /^\d+(:\d+)?$/.test(part)) ? parts.join(".") : parts.slice(-2).join(".");
}

const add = (into, from) => from.forEach((value, index) => { into[index] += value; });

function emptySum(from, to) {
  return {
    from, to, visits: 0, activeDays: 0, firstMs: null, lastMs: null,
    hours: Array(24).fill(0), weekdays: Array(7).fill(0), months: Array(12).fill(0),
    categories: Array(CATEGORIES.length).fill(0), sites: new Map()
  };
}

function addDay(sum, day, domains) {
  sum.visits += day.visits;
  sum.activeDays += 1;
  sum.firstMs ??= day.firstMs;
  sum.lastMs = day.lastMs;
  sum.weekdays[weekday(day.day)] += day.visits;
  sum.months[Number(day.day.slice(5, 7)) - 1] += day.visits;
  add(sum.hours, day.hours);
  add(sum.categories, day.categories);
  for (const [index, visits] of day.sites) sum.sites.set(domains[index], (sum.sites.get(domains[index]) ?? 0) + visits);
}

/// Busiest first; the name settles a tie, so that the order never depends on the input.
export const ranked = (sites) => [...sites].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));

/// The periods that had visits, newest first.
export function periods(overview, mode) {
  const sums = new Map();
  for (const day of overview.days) {
    const key = periodOf(day.day, mode);
    if (!sums.has(key)) {
      const { from, to } = periodRange(key, mode);
      sums.set(key, { key, ...emptySum(from, to) });
    }
    addDay(sums.get(key), day, overview.domains);
  }
  const pages = { week: overview.weekPages, month: overview.monthPages, year: overview.yearPages }[mode]
    ?? Object.fromEntries(overview.days.map((day) => [day.day, day.pages]));
  return [...sums.values()].map((sum) => ({ ...sum, pages: pages[sum.key] ?? 0 })).reverse();
}

/// Every period from one day to another, the empty ones too: a time axis has no holes.
/// The first and the last are cut at the ends. Sites are added up by root domain.
export function buckets(overview, from, to, unit) {
  const roots = overview.domains.map(rootDomain);
  const all = [];
  for (let day = from; day <= to; day = addDays(all.at(-1).to, 1)) {
    const whole = periodRange(periodOf(day, unit), unit);
    all.push(emptySum(day, whole.to < to ? whole.to : to));
  }
  let at = 0;
  for (const day of overview.days) {
    if (day.day < from || day.day > to) continue;
    while (all[at].to < day.day) at += 1;
    addDay(all[at], day, roots);
  }
  return all;
}

/// Day, week or month: the finest whose cells are still `narrowest` pixels wide.
export function unitFor(days, width, narrowest = 5) {
  const perDay = width / Math.max(1, days);
  return perDay >= narrowest ? "day" : perDay * 7 >= narrowest ? "week" : "month";
}

/// Steps for colouring by amount: half of what is there is in the lowest, the top 3 % in the
/// highest. `of` gives 0 for nothing, then 1 up to the number of cuts.
export function levels(values) {
  const sorted = values.filter((value) => value > 0).sort((a, b) => a - b);
  const cuts = [1];
  for (const share of [0.5, 0.75, 0.9, 0.97]) {
    const value = sorted[Math.floor(share * sorted.length)] ?? 0;
    if (value > cuts.at(-1)) cuts.push(value);
  }
  return { cuts, of: (value) => (value > 0 ? cuts.findLastIndex((cut) => value >= cut) + 1 : 0) };
}

/// The 2D and List pages: whole days, newest first, up to 14 of them or some 1500 visits,
/// whichever comes first. A single day is never cut, however busy it was.
export const PAGE_DAYS = 14;
export const PAGE_VISITS = 1500;

export function pageEnd(days, start) {
  let end = start;
  let visits = 0;
  while (end < days.length && end - start < PAGE_DAYS) {
    visits += days[end].visits;
    if (end > start && visits > PAGE_VISITS) break;
    end += 1;
  }
  return end;
}

/// Where the page that ends just before `end` starts.
export function pageStart(days, end) {
  let start = end;
  let visits = 0;
  while (start > 0 && end - start < PAGE_DAYS) {
    visits += days[start - 1].visits;
    if (start < end && visits > PAGE_VISITS) break;
    start -= 1;
  }
  return start;
}

/// Which browser was the main one, and from when to when, oldest first: { browser, from, to, share }.
///
/// Every day counts the same. A day costs the part of its visits that went to other browsers
/// and a change costs `change` days, and the cheapest way through all days is taken. So a
/// weekend in another browser is not an era, and a real change is put on the day it happened.
export function eras({ days, browsers }, change = 4) {
  if (!days.length) return [];
  const cheapest = (costs) => costs.indexOf(Math.min(...costs));
  let costs = browsers.map(() => 0);
  const cameFrom = days.map((day) => {
    const best = cheapest(costs);
    const from = browsers.map((_, browser) => (costs[browser] <= costs[best] + change ? browser : best));
    const share = new Map(day.browsers.map(([browser, visits]) => [browser, visits / day.visits]));
    costs = from.map((before, browser) => costs[before] + (before === browser ? 0 : change) + 1 - (share.get(browser) ?? 0));
    return from;
  });
  const found = [];
  let browser = cheapest(costs);
  for (let at = days.length - 1; at >= 0; at -= 1) {
    const day = days[at];
    if (found[0]?.index !== browser) found.unshift({ index: browser, browser: browsers[browser], to: found[0] ? addDays(found[0].from, -1) : day.day, own: 0, visits: 0 });
    Object.assign(found[0], { from: day.day, visits: found[0].visits + day.visits, own: found[0].own + (day.browsers.find(([index]) => index === browser)?.[1] ?? 0) });
    browser = cameFrom[at][browser];
  }
  return found.map(({ browser: name, from, to, own, visits }) => ({ browser: name, from, to, share: own / visits }));
}

/// The eras that fall between two days, cut at both.
export const erasBetween = (all, from, to) => all
  .filter((era) => era.from <= to && era.to >= from)
  .map((era) => ({ ...era, shownFrom: era.from < from ? from : era.from, shownTo: era.to > to ? to : era.to }));
