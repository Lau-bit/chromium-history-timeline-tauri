// The All view: the chosen dates in one picture, from days to years. Which picture is one of
// LOOKS (an ABC test). Pointing at it says what is there, a click goes into that stretch.
import { addDays, buckets, dayCount, escapeHtml, formatCount, formatRange, levels, monthName, periodOf, periodRange, plural, ranked, unitFor, weekday } from "./history.js";
import { eraAt, eraLayer, eraRow, room as eraRoom } from "./eras.js";

export const LOOKS = [
  { id: "sites", name: "Site by site", what: "A row per site: when each one came, stayed and went." },
  { id: "calendar", name: "Calendar", what: "A square per day, a block per year, and the top sites of every month." },
  { id: "stack", name: "Stacked bars", what: "A bar per week or day, split between the top sites." },
  { id: "hours", name: "Hours of the day", what: "Days across, hours down: when you are at the computer." },
];

// One hue, more is lighter: --level-1 … --level-5 in styles.css.
const level = (step) => `var(--level-${step})`;
const SERIES = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23"];
const REST = "#5b6766";
const UNIT = { day: "a day", week: "a week", month: "a month" };
// An extension's own pages have its 32-letter id where a site has its name.
const nameOf = (site) => (/^[a-p]{32}$/.test(site) ? `extension ${site.slice(0, 6)}…` : site);
const HOUR = (hour) => `${String(hour).padStart(2, "0")}:00`;

const tip = document.createElement("div");
tip.id = "tip";
tip.hidden = true;
document.body.append(tip);

function showTip(html, x, y) {
  tip.innerHTML = html;
  tip.hidden = false;
  const { width, height } = tip.getBoundingClientRect();
  tip.style.left = `${Math.max(6, x + 16 + width > innerWidth ? x - width - 12 : x + 16)}px`;
  tip.style.top = `${Math.max(6, Math.min(innerHeight - height - 6, y + 14))}px`;
}

const topSites = (sum, count) => ranked(sum.sites).slice(0, count)
  .map(([site, visits]) => `<li><b>${formatCount(visits)}</b> ${escapeHtml(nameOf(site))}</li>`).join("");
const tipFor = (sum, extra = "") => `
  <strong>${plural(sum.visits, "visit")}</strong>
  <span>${formatRange(sum.from, sum.to)}</span>${extra}
  <ul>${topSites(sum, 5)}</ul>`;

/// The scale of colours, with what each step stands for.
function legend(scale, unit) {
  const steps = scale.cuts.map((cut, index) => {
    const next = scale.cuts[index + 1];
    const label = !next ? `${formatCount(cut)}+` : next - 1 === cut ? cut : `${formatCount(cut)}–${formatCount(next - 1)}`;
    return `<span><i style="background:${level(index + 1)}"></i>${label}</span>`;
  });
  return `<div class="long-legend">visits ${unit} ${steps.join("")}</div>`;
}

/// Months along the top, thinned out until the names fit, with the year where it starts.
function monthAxis(from, to, xOf, height, top = 12) {
  const marks = [];
  for (let day = from; day <= to; day = addDays(periodRange(periodOf(day, "month"), "month").to, 1)) marks.push(day);
  let last = -Infinity;
  return marks.map((day, index) => {
    const x = xOf(day);
    const line = `<line x1="${x}" x2="${x}" y1="${top + 6}" y2="${height}" />`;
    const name = index === 0 || day.slice(5, 7) === "01" ? `${monthName(day)} ${day.slice(0, 4)}` : monthName(day);
    if (x - last < 36 || x > xOf(addDays(to, 1)) - 24 || (index === 0 && marks[1] && xOf(marks[1]) - x < 58)) return line;
    last = x + (name.length > 3 ? 26 : 0);
    return `${line}<text x="${x + 3}" y="${top}">${name}</text>`;
  }).join("");
}

/// `options`: { overview, eras, from, to, look, colours, favicon(site), open(range), openSite(site), pick(range) }.
/// `colours` keeps a site in the same colour whatever the dates are.
export function renderLong(view, options) {
  const { overview, from, to, look } = options;
  const total = buckets(overview, from, to, "year").reduce((sum, part) => {
    for (const [site, visits] of part.sites) sum.sites.set(site, (sum.sites.get(site) ?? 0) + visits);
    return { ...sum, visits: sum.visits + part.visits, days: sum.days + part.activeDays };
  }, { visits: 0, days: 0, sites: new Map() });
  const width = Math.max(600, view.clientWidth - 46);
  const { note, html, locate, eraRows, after = "" } = { sites, calendar, stack, hours }[look]({ ...options, total, width });
  view.innerHTML = `
    <section class="long-view" data-look="${look}">
      <header>
        <div>
          <h2>${formatRange(from, to)}</h2>
          <p>${plural(dayCount(from, to), "day")}, with browsing on ${formatCount(total.days)} · ${plural(total.visits, "visit")} · ${plural(overview.pages, "page")} · ${plural(total.sites.size, "site")}</p>
        </div>
        ${note}
      </header>
      <div class="long-chart" style="padding-top:${eraRows[0].top === 0 ? eraRoom() : 0}px">${eraLayer(options.eras, eraRows)}${html}</div>
      ${after}
    </section>
  `;
  const chart = view.querySelector(".long-chart");
  const svg = chart.querySelector("svg:not(.era-layer)");
  const mark = svg.querySelector(".mark-box");
  const at = (event) => {
    const box = svg.getBoundingClientRect();
    const [x, y] = [event.clientX - box.left, event.clientY - box.top];
    return eraAt(options.eras, eraRows, x, y) ?? (y < 0 ? null : locate(x, y));
  };
  chart.addEventListener("pointermove", (event) => {
    const hit = at(event);
    chart.style.cursor = hit?.open || hit?.site || hit?.pick ? "pointer" : "";
    mark.setAttribute("visibility", hit?.box ? "visible" : "hidden");
    if (!hit) { tip.hidden = true; return; }
    if (hit.box) ["x", "y", "width", "height"].forEach((name, index) => mark.setAttribute(name, hit.box[index]));
    showTip(hit.tip, event.clientX, event.clientY);
  });
  chart.addEventListener("pointerleave", () => { tip.hidden = true; mark.setAttribute("visibility", "hidden"); });
  chart.addEventListener("click", (event) => {
    const hit = at(event);
    if (!hit) return;
    tip.hidden = true;
    if (hit.pick) options.pick(hit.pick);
    else if (hit.site) options.openSite(hit.site);
    else if (hit.open) options.open(hit.open);
  });
}

const svgOf = (width, height, inside, label) =>
  `<svg width="${width}" height="${height}" role="img" aria-label="${escapeHtml(label)}">${inside}<rect class="mark-box" visibility="hidden" /></svg>`;

/// Columns of time between `left` and `right`, one per bucket, as wide as the days in it.
function columns(from, to, parts, left, right) {
  const perDay = (right - left) / dayCount(from, to);
  const xOf = (day) => left + (dayCount(from, day) - 1) * perDay;
  const gap = perDay * dayCount(parts[0].from, parts[0].to) > 6 ? 1 : 0.4;
  const boxes = parts.map((part) => {
    const x = xOf(part.from);
    return { x, width: Math.max(1, dayCount(part.from, part.to) * perDay - gap) };
  });
  const find = (x) => (x < left || x > right ? -1 : boxes.findLastIndex((box) => box.x <= x));
  return { xOf, boxes, find };
}

/// The bars above the rows: all visits of each column.
function totals(parts, boxes, top, height) {
  const most = Math.max(1, ...parts.map((part) => part.visits));
  return `<text class="figure" x="${boxes[0].x - 6}" y="${top + 9}" text-anchor="end">${formatCount(most)}</text>`
    + parts.map((part, index) => {
      const tall = (part.visits / most) * height;
      return part.visits ? `<rect class="total" x="${boxes[index].x.toFixed(1)}" width="${boxes[index].width.toFixed(1)}" y="${(top + height - tall).toFixed(1)}" height="${tall.toFixed(1)}" />` : "";
    }).join("");
}

// ---- A: a row per site -----------------------------------------------------------------
function sites({ overview, from, to, total, width, favicon }) {
  const LEFT = 206, RIGHT = width - 62, TOP = 88, ROW = 22;
  const unit = unitFor(dayCount(from, to), RIGHT - LEFT);
  const parts = buckets(overview, from, to, unit);
  const rows = ranked(total.sites).slice(0, 40);
  const scale = levels(rows.flatMap(([site]) => parts.map((part) => part.sites.get(site) ?? 0)));
  const { xOf, boxes, find } = columns(from, to, parts, LEFT, RIGHT);
  const height = TOP + rows.length * ROW + 4;
  const html = svgOf(width, height, `
    <g class="axis">${monthAxis(from, to, xOf, height)}</g>
    ${totals(parts, boxes, 24, 52)}
    ${rows.map(([site, visits], row) => {
      const y = TOP + row * ROW;
      const icon = favicon(site);
      const name = nameOf(site).length > 25 ? `${site.slice(0, 24)}…` : nameOf(site);
      return `
        ${icon ? `<image href="${icon}" x="4" y="${y + 3}" width="15" height="15" />` : ""}
        <text class="name" x="26" y="${y + 15}">${escapeHtml(name)}</text>
        <line class="track" x1="${LEFT}" x2="${RIGHT}" y1="${y + ROW / 2}" y2="${y + ROW / 2}" />
        ${parts.map((part, index) => {
          const step = scale.of(part.sites.get(site) ?? 0);
          return step ? `<rect x="${boxes[index].x.toFixed(1)}" y="${y + 2}" width="${boxes[index].width.toFixed(1)}" height="${ROW - 4}" fill="${level(step)}" />` : "";
        }).join("")}
        <text class="figure" x="${width - 4}" y="${y + 15}" text-anchor="end">${formatCount(visits)}</text>`;
    }).join("")}`, `Visits to the ${rows.length} most visited sites over time`);
  const more = total.sites.size - rows.length;
  return {
    html,
    note: legend(scale, UNIT[unit]),
    eraRows: eraRow(from, to, xOf, height, width),
    after: more > 0 ? `<p class="muted">The ${rows.length} most visited of ${plural(total.sites.size, "site")}. All of them are in the Sites tab.</p>` : "",
    locate(x, y) {
      const row = Math.floor((y - TOP) / ROW);
      const entry = y >= TOP ? rows[row] : null;
      if (entry && x < LEFT) return { site: entry[0], box: [0, TOP + row * ROW, LEFT - 6, ROW], tip: `<strong>${escapeHtml(nameOf(entry[0]))}</strong><span>${plural(entry[1], "visit")}. Click: this site in the Sites tab.</span>` };
      const index = find(x);
      if (index < 0 || y < 20) return null;
      const part = parts[index];
      const open = part.visits ? { from: part.from, to: part.to } : null;
      if (!entry) return { open, box: [boxes[index].x, 24, boxes[index].width, height - 28], tip: tipFor(part) };
      return {
        open,
        box: [boxes[index].x, TOP + row * ROW + 2, boxes[index].width, ROW - 4],
        tip: `<strong>${plural(part.sites.get(entry[0]) ?? 0, "visit")}</strong><span>${escapeHtml(nameOf(entry[0]))}</span><span>${formatRange(part.from, part.to)}, ${formatCount(part.visits)} in all</span>`,
      };
    },
  };
}

// ---- B: a square per day ---------------------------------------------------------------
function calendar({ overview, from, to, width }) {
  const LEFT = 34, HEAD = 44 + eraRoom(), CELL = Math.min(26, (width - LEFT) / 53.2), BLOCK = HEAD + 7 * CELL + 22;
  const days = buckets(overview, from, to, "day");
  const scale = levels(days.map((day) => day.visits));
  const years = [...new Set(days.map((day) => day.from.slice(0, 4)))].reverse();
  const place = (day) => {
    const start = `${day.slice(0, 4)}-01-01`;
    const at = dayCount(start, day) - 1 + weekday(start);
    return { x: LEFT + Math.floor(at / 7) * CELL, y: years.indexOf(day.slice(0, 4)) * BLOCK + HEAD + (at % 7) * CELL };
  };
  const months = buckets(overview, from, to, "month");
  const html = svgOf(width, years.length * BLOCK, `
    ${years.map((year, index) => {
      const visits = days.reduce((sum, day) => sum + (day.from.startsWith(year) ? day.visits : 0), 0);
      return `
        <text class="year" x="${LEFT}" y="${index * BLOCK + 16}">${year}</text>
        <text class="figure" x="${LEFT + 46}" y="${index * BLOCK + 16}">${plural(visits, "visit")}</text>
        ${["Mon", "", "Wed", "", "Fri", "", "Sun"].map((name, row) => `<text class="figure" x="${LEFT - 6}" y="${index * BLOCK + HEAD + (row + 0.7) * CELL}" text-anchor="end">${name}</text>`).join("")}`;
    }).join("")}
    ${months.map((month) => `<text class="figure" x="${place(month.from).x}" y="${place(month.from).y - weekday(month.from) * CELL - 7}">${monthName(month.from)}</text>`).join("")}
    ${days.map((day) => {
      const { x, y } = place(day.from);
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${(CELL - 2).toFixed(1)}" height="${(CELL - 2).toFixed(1)}" rx="3" fill="${level(scale.of(day.visits))}" />`;
    }).join("")}`, "Visits on every day, by week and weekday");
  return {
    html,
    note: legend(scale, UNIT.day),
    // A week in which the browser changed belongs to the new one.
    eraRows: years.map((year, index) => {
      const own = days.filter((day) => day.from.startsWith(year));
      const top = index * BLOCK + HEAD - 21;
      return {
        from: own[0].from, to: own.at(-1).from, top, bottom: index * BLOCK + HEAD + 7 * CELL, right: width,
        x: (day) => place(day).x,
        end: (day) => (day < own.at(-1).from ? place(addDays(day, 1)).x - 2 : place(day).x + CELL - 2),
      };
    }),
    after: `
      <div class="long-months">
        ${months.filter((month) => month.visits).sort((a, b) => b.from.slice(0, 4) - a.from.slice(0, 4) || (a.from < b.from ? -1 : 1)).map((month) => `
          <button type="button" data-open-from="${month.from}" data-open-to="${month.to}" title="Go into ${monthName(month.from)} ${month.from.slice(0, 4)}">
            <span>${monthName(month.from)} ${month.from.slice(0, 4)}</span><b>${formatCount(month.visits)}</b>
            <ul>${topSites(month, 4)}</ul>
          </button>`).join("")}
      </div>`,
    locate(x, y) {
      const year = years[Math.floor(y / BLOCK)];
      const row = Math.floor(((y % BLOCK) - HEAD) / CELL);
      const column = Math.floor((x - LEFT) / CELL);
      if (!year || row < 0 || row > 6 || column < 0) return null;
      const name = addDays(`${year}-01-01`, column * 7 + row - weekday(`${year}-01-01`));
      const day = name.startsWith(year) && name >= from && name <= to ? days[dayCount(from, name) - 1] : null;
      if (!day) return null;
      const spot = place(name);
      return { open: day.visits ? { from: name, to: name } : null, box: [spot.x - 1, spot.y - 1, CELL, CELL], tip: tipFor(day) };
    },
  };
}

// ---- C: bars split between the top sites -----------------------------------------------
function stack({ overview, from, to, total, width, colours }) {
  const LEFT = 54, TOP = 24, TALL = 400, height = TOP + TALL + 6;
  const unit = unitFor(dayCount(from, to), width - LEFT, 9);
  const parts = buckets(overview, from, to, unit);
  const top = ranked(total.sites).slice(0, SERIES.length).map(([site]) => site);
  const taken = new Set(top.map((site) => colours.get(site)));
  const free = SERIES.filter((colour) => !taken.has(colour));
  const colour = new Map(top.map((site) => [site, colours.get(site) ?? free.shift()]));
  const { xOf, boxes, find } = columns(from, to, parts, LEFT, width);
  const most = Math.max(1, ...parts.map((part) => part.visits));
  const round = 10 ** Math.floor(Math.log10(most));
  const step = [1, 2, 5, 10].map((times) => (times * round) / 2).find((size) => most / size <= 5) ?? round;
  const lines = [];
  for (let value = Math.max(1, Math.round(step)); value <= most; value += Math.max(1, Math.round(step))) lines.push(value);
  const yOf = (value) => TOP + TALL - (value / most) * TALL;
  const split = (part) => {
    const named = top.map((site) => [site, part.sites.get(site) ?? 0]);
    return [...named, [null, part.visits - named.reduce((sum, [, visits]) => sum + visits, 0)]];
  };
  const html = svgOf(width, height, `
    <g class="axis">${monthAxis(from, to, xOf, height)}</g>
    <g class="grid">${lines.map((value) => `<line x1="${LEFT}" x2="${width}" y1="${yOf(value)}" y2="${yOf(value)}" /><text class="figure" x="${LEFT - 6}" y="${yOf(value) + 4}" text-anchor="end">${formatCount(value)}</text>`).join("")}</g>
    ${parts.map((part, index) => {
      let below = 0;
      return split(part).map(([site, visits]) => {
        if (!visits) return "";
        const tall = (visits / most) * TALL;
        const y = yOf(below + visits);
        below += visits;
        return `<rect x="${boxes[index].x.toFixed(1)}" width="${Math.max(1, boxes[index].width - 1).toFixed(1)}" y="${y.toFixed(1)}" height="${Math.max(0.5, tall - (tall > 4 ? 1.5 : 0)).toFixed(1)}" fill="${site ? colour.get(site) : REST}" />`;
      }).join("");
    }).join("")}`, `Visits ${UNIT[unit]}, split between the most visited sites`);
  return {
    html,
    eraRows: eraRow(from, to, xOf, height, width),
    note: `<div class="long-legend">${top.map((site) => `<span><i style="background:${colour.get(site)}"></i>${escapeHtml(nameOf(site))}</span>`).join("")}<span><i style="background:${REST}"></i>all others</span></div>`,
    locate(x, y) {
      const index = find(x);
      if (index < 0 || y < TOP) return null;
      const part = parts[index];
      return {
        open: part.visits ? { from: part.from, to: part.to } : null,
        box: [boxes[index].x - 1, TOP, boxes[index].width + 1, TALL],
        tip: `<strong>${plural(part.visits, "visit")}</strong><span>${formatRange(part.from, part.to)}</span>
          <ul>${split(part).filter(([, visits]) => visits).reverse().map(([site, visits]) => `<li><i style="background:${site ? colour.get(site) : REST}"></i><b>${formatCount(visits)}</b> ${escapeHtml(site ? nameOf(site) : "all others")}</li>`).join("")}</ul>`,
      };
    },
  };
}

// ---- D: hours down, days across --------------------------------------------------------
function hours({ overview, from, to, width }) {
  const LEFT = 54, TOP = 88, ROW = 17, height = TOP + 24 * ROW + 4;
  const unit = unitFor(dayCount(from, to), width - LEFT, 3);
  const parts = buckets(overview, from, to, unit);
  const scale = levels(parts.flatMap((part) => part.hours));
  const { xOf, boxes, find } = columns(from, to, parts, LEFT, width);
  const html = svgOf(width, height, `
    <g class="axis">${monthAxis(from, to, xOf, height)}</g>
    ${totals(parts, boxes, 24, 52)}
    ${[0, 3, 6, 9, 12, 15, 18, 21].map((hour) => `<text class="figure" x="${LEFT - 6}" y="${TOP + hour * ROW + 12}" text-anchor="end">${HOUR(hour)}</text>`).join("")}
    ${parts.map((part, index) => part.hours.map((visits, hour) => (visits
      ? `<rect x="${boxes[index].x.toFixed(1)}" y="${TOP + hour * ROW}" width="${boxes[index].width.toFixed(1)}" height="${ROW - 1}" fill="${level(scale.of(visits))}" />` : "")).join("")).join("")}`,
  "Visits by hour of the day, over time");
  return {
    html,
    eraRows: eraRow(from, to, xOf, height, width),
    note: legend(scale, unit === "day" ? "an hour" : `an hour, over ${UNIT[unit]}`),
    locate(x, y) {
      const index = find(x);
      if (index < 0 || y < 20) return null;
      const part = parts[index];
      const open = part.visits ? { from: part.from, to: part.to } : null;
      const hour = Math.floor((y - TOP) / ROW);
      if (y < TOP || hour > 23) return { open, box: [boxes[index].x, 24, boxes[index].width, height - 28], tip: tipFor(part) };
      return {
        open,
        box: [boxes[index].x, TOP + hour * ROW, boxes[index].width, ROW - 1],
        tip: `<strong>${plural(part.hours[hour], "visit")}</strong><span>${HOUR(hour)}–${HOUR(hour + 1)}</span><span>${formatRange(part.from, part.to)}, ${formatCount(part.visits)} in all</span>`,
      };
    },
  };
}

/// The colours of the stacked bars: by what is visited most in the whole history.
export function siteColours(overview) {
  const sum = new Map();
  if (overview?.days.length) {
    for (const part of buckets(overview, overview.days[0].day, overview.days.at(-1).day, "year")) {
      for (const [site, visits] of part.sites) sum.set(site, (sum.get(site) ?? 0) + visits);
    }
  }
  return new Map(ranked(sum).slice(0, SERIES.length).map(([site], index) => [site, SERIES[index]]));
}
