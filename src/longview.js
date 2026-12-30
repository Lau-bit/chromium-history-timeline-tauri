// The All view: any stretch of the history in one picture, a row per site, from a day by the hour
// to years. Pointing at it says what is there; a click or a drag goes into that stretch, and the
// view stays.
import { buckets, columns, dayCount, escapeHtml, formatCount, formatDay, formatRange, hourBuckets, hourOf, levels, plural, ranked, siteOf, spans, ticks, unitFor, weekdayName } from "./history.js";
import { ERA_ROOM, eraAt, eraParts, eraRow } from "./eras.js";

// One hue, more is lighter: --level-1 … --level-5 in styles.css.
const level = (step) => `var(--level-${step})`;
const UNIT = { hour: "an hour", day: "a day", week: "a week", month: "a month" };
// An extension's own pages have its 32-letter id where a site has its name.
const nameOf = (site) => (/^[a-p]{32}$/.test(site) ? `extension ${site.slice(0, 6)}…` : site);
const HOUR = (hour) => `${String(hour).padStart(2, "0")}:00`;
/// "Mon 3 Aug 2026, 14:00–15:00", "Mon 3 Aug 2026" or "3 Aug 2026 → 9 Aug 2026".
const whenOf = ({ from, to, hour }) => (from !== to ? formatRange(from, to)
  : `${weekdayName(from)} ${formatDay(from)}${hour === undefined ? "" : `, ${HOUR(hour)}–${HOUR(hour + 1)}`}`);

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

/// All visits of a column, with its busiest sites.
const tipFor = (part) => `
  <strong>${plural(part.visits, "visit")}</strong>
  <span>${whenOf(part)}</span>
  <ul>${ranked(part.sites).slice(0, 5).map(([site, visits]) => `<li><b>${formatCount(visits)}</b> ${escapeHtml(nameOf(site))}</li>`).join("")}</ul>`;

/// The scale of colours, with what each step stands for.
function legend(scale, unit) {
  const steps = scale.cuts.map((cut, index) => {
    const next = scale.cuts[index + 1];
    const label = !next ? `${formatCount(cut)}+` : next - 1 === cut ? cut : `${formatCount(cut)}–${formatCount(next - 1)}`;
    return `<span><i style="background:${level(index + 1)}"></i>${label}</span>`;
  });
  return `<div class="long-legend">visits ${unit} ${steps.join("")}</div>`;
}

/// Where the head ends: the names along the time axis are in it, above the chart's own lines.
const HEAD = 18;
/// The names there is room for: months before the Mondays between them.
function placeNames(marks, xAt, width) {
  const put = [];
  const main = marks.filter((mark) => mark.main);
  for (const mark of [...main, ...marks.filter((mark) => !mark.main)]) {
    const x = xAt(mark.edge);
    const end = x + mark.name.length * 6.6 + 10;
    const crowded = mark === main[0] && main[1] && end > xAt(main[1].edge);
    if (!crowded && end <= width + 4 && !put.some((other) => x < other.end && end > other.x)) put.push({ ...mark, x, end });
  }
  return put;
}

/// Screen pixels per pixel. Sizes in the chart are whole ones, or its edges blur.
const dots = () => window.devicePixelRatio || 1;
const snap = (size) => Math.round(size * dots()) / dots();

/// The time axis of a chart: its columns, the names above them and what goes behind the cells.
/// Lines run between cells and never through one.
function timeAxis(parts, left, right, width) {
  const axis = columns(parts, left, right, dots());
  const { boxes, xAt, gap } = axis;
  const marks = ticks(parts, axis.edgeOf);
  const names = placeNames(marks, xAt, width);
  return {
    ...axis,
    parts,
    names,
    head: names.map(({ x, name }) => `<text x="${x + 3}" y="12">${name}</text>`).join(""),
    /// `rows` rows of `tall` pixels from `top` down, every cell a faint box.
    behind(top, rows, tall) {
      const [first, last] = [boxes[0].x, boxes.at(-1).x + boxes.at(-1).width];
      const end = top + rows * tall;
      return `
        <g class="empties">
          ${Array.from({ length: rows }, (_, row) => `<rect x="${first}" width="${last - first}" y="${top + row * tall}" height="${tall - gap}" />`).join("")}
          ${boxes.slice(1).map((box) => `<rect class="between" x="${box.x - gap}" width="${gap}" y="${top}" height="${end - top}" />`).join("")}
        </g>
        <g class="axis">${marks.filter((mark) => mark.strong).map(({ edge }) => `<line x1="${xAt(edge)}" x2="${xAt(edge)}" y1="${HEAD}" y2="${end}" />`).join("")}</g>`;
    },
    /// The visits of one cell, which they fill.
    cell: (index, y, tall, step) => (step ? `<rect class="cell" x="${boxes[index].x.toFixed(2)}" width="${boxes[index].width.toFixed(2)}" y="${y.toFixed(2)}" height="${(tall - gap).toFixed(2)}" fill="${level(step)}" />` : ""),
    box: (index, y, tall) => [boxes[index].x, y, boxes[index].width, tall - gap],
    /// What a click on a column does: into its dates, or within a day to the pages of the hour.
    into: ({ from, to, hour, visits }, site = null) => (!visits ? {} : hour !== undefined && parts.length === 24 ? { list: { hour, site } } : { open: { from, to } }),
  };
}

/// The buckets of a chart: by the hour where there are single visits, else as fine as it fits.
function partsFor({ overview, visits, from, to }, room) {
  if (visits) return { unit: "hour", parts: hourBuckets(visits, from, to) };
  const unit = unitFor(dayCount(from, to), room);
  return { unit, parts: buckets(overview, from, to, unit) };
}

/// The row under the dates: how much to show. Every button carries the dates it opens.
const goTo = (range, inside, attributes = "") => `<button type="button" data-all-from="${range?.from ?? ""}" data-all-to="${range?.to ?? ""}" ${range ? "" : "disabled"} ${attributes}>${inside}</button>`;

/// The pages behind one hour of a day, of one site or of all.
function pagesOf({ visits, listed, row }) {
  const found = listed && visits ? visits.filter((visit) => hourOf(visit) === listed.hour && (!listed.site || siteOf(visit) === listed.site)) : [];
  return found.length ? `
    <section class="long-pages">
      <header><strong>${escapeHtml(listed.site ? nameOf(listed.site) : "All sites")}</strong><span>${HOUR(listed.hour)}–${HOUR(listed.hour + 1)}, ${plural(found.length, "visit")}</span><button type="button" data-all-unlist title="Close" aria-label="Close">×</button></header>
      <div class="visits">${found.map(row).join("")}</div>
    </section>` : "";
}

/// `options`: { overview, visits, eras, first, last, from, to, near, listed,
/// favicon(site), row(visit), open(range), list({ hour, site }), openSite(site) }.
///
/// `first` and `last` are the ends of the history, `from` and `to` what is shown of it, `near` the day
/// last looked at. `visits` are the single ones, for a few days.
export function renderLong(view, options) {
  const { overview, from, to } = options;
  const total = buckets(overview, from, to, "year").reduce((sum, part) => {
    for (const [site, visits] of part.sites) sum.sites.set(site, (sum.sites.get(site) ?? 0) + visits);
    return { ...sum, visits: sum.visits + part.visits, days: sum.days + part.activeDays };
  }, { visits: 0, days: 0, sites: new Map() });
  const width = Math.max(600, view.clientWidth - 46);
  const { choices, before, after: later } = spans(options.first, options.last, from, to, options.near);
  const days = dayCount(from, to);
  const drawn = total.visits ? sites({ ...options, total, width }) : null;
  view.innerHTML = `
    <section class="long-view">
      <header>
        <div>
          <div class="long-when">
            ${goTo(before, "‹", `title="Earlier" aria-label="Earlier"`)}${goTo(later, "›", `title="Later" aria-label="Later"`)}
            <h2>${whenOf({ from, to })}</h2>
          </div>
          <div class="long-what">
            <nav class="long-spans" aria-label="How much to show">${choices.map((choice) => goTo(choice, choice.name, `class="${choice.on ? "active" : ""}" title="${whenOf(choice)}"`)).join("")}</nav>
            <p>${days > 1 ? `${plural(days, "day")}, with browsing on ${formatCount(total.days)} · ` : ""}${plural(total.visits, "visit")} · ${plural(overview.pages, "page")} · ${plural(total.sites.size, "site")}</p>
          </div>
        </div>
        ${drawn?.note ?? ""}
      </header>
      ${drawn ? chartOf(drawn, options, width) : `<p class="muted">No visits on these dates.</p>`}
      ${drawn?.after ?? ""}
      ${pagesOf(options)}
    </section>
  `;
  if (drawn) listen(view.querySelector(".long-chart"), drawn, options);
}

function chartOf({ html, eraRow, axis }, options, width) {
  const { names, marks } = eraParts(options.eras, eraRow);
  return `
    <div class="long-chart">
      <div class="long-head"><svg width="${width}" height="${ERA_ROOM + HEAD}" aria-hidden="true"><g transform="translate(0 ${ERA_ROOM})"><g class="era-layer">${marks}${names}</g><g class="axis">${axis.head}</g></g></svg></div>
      <svg class="era-layer" aria-hidden="true">${marks}</svg>
      ${html}
    </div>`;
}

/// Pointing, clicking and dragging over a chart.
function listen(chart, { locate, eraRow, axis }, options) {
  const svg = chart.querySelector("svg[role=img]");
  const head = chart.querySelector(".long-head");
  const mark = svg.querySelector(".mark-box");
  const frame = (box) => {
    mark.setAttribute("visibility", box ? "visible" : "hidden");
    if (box) ["x", "y", "width", "height"].forEach((name, index) => mark.setAttribute(name, box[index]));
  };
  const xOf = (event) => event.clientX - svg.getBoundingClientRect().left;
  const at = (event) => {
    const x = xOf(event);
    // The head can be further down than its place in the chart: it stays while the rows scroll.
    const above = head.getBoundingClientRect();
    const y = event.clientY - (event.clientY < above.bottom ? above.top + ERA_ROOM : svg.getBoundingClientRect().top);
    const era = eraAt(options.eras, eraRow, x, y);
    if (era) return { open: era.pick, tip: era.tip };
    if (y < 0) return null;
    const name = y <= HEAD ? axis.names.find((one) => one.from && x >= one.x && x <= one.end) : null;
    const hit = name ? { open: { from: name.from, to: name.to }, tip: `<strong>${whenOf(name)}</strong>` } : locate(x, y);
    if (hit?.open && hit.open.from === options.from && hit.open.to === options.to) delete hit.open;
    if (hit?.open) hit.tip += `<span>Click: only ${hit.open.from === hit.open.to ? "this day" : "these dates"}.</span>`;
    if (hit?.list) hit.tip += "<span>Click: the pages.</span>";
    return hit;
  };

  // From one column to another: only that stretch.
  let drag = null;
  let dragged = false;
  const canDrag = axis.parts[0].from !== axis.parts.at(-1).from;
  chart.addEventListener("pointerdown", (event) => {
    dragged = false;
    const index = canDrag && !event.button ? axis.find(xOf(event)) : -1;
    drag = index < 0 ? null : { x: event.clientX, start: index, ends: [index, index] };
  });
  chart.addEventListener("pointermove", (event) => {
    if (drag) {
      const x = xOf(event);
      const last = axis.boxes.length - 1;
      const index = x <= axis.boxes[0].x ? 0 : x >= axis.boxes[last].x ? last : axis.find(x);
      if (index !== drag.start && !dragged && Math.abs(event.clientX - drag.x) > 4) {
        dragged = true;
        chart.setPointerCapture(event.pointerId);
      }
      if (dragged) {
        const [low, high] = drag.ends = [Math.min(index, drag.start), Math.max(index, drag.start)];
        const [from, to] = [axis.parts[low].from, axis.parts[high].to];
        frame([axis.boxes[low].x, HEAD, axis.boxes[high].x + axis.boxes[high].width - axis.boxes[low].x, svg.height.baseVal.value - HEAD - 2]);
        showTip(`<strong>${whenOf({ from, to })}</strong><span>${plural(dayCount(from, to), "day")}. Let go: only these dates.</span>`, event.clientX, event.clientY);
        return;
      }
    }
    const hit = at(event);
    chart.style.cursor = hit?.open || hit?.site || hit?.list ? "pointer" : "";
    frame(hit?.box);
    if (hit) showTip(hit.tip, event.clientX, event.clientY);
    else tip.hidden = true;
  });
  const letGo = () => {
    drag = null;
    tip.hidden = true;
    frame(null);
  };
  chart.addEventListener("pointerup", () => {
    const [low, high] = dragged && drag ? drag.ends : [];
    letGo();
    if (high !== undefined) options.open({ from: axis.parts[low].from, to: axis.parts[high].to });
  });
  chart.addEventListener("pointercancel", letGo);
  chart.addEventListener("pointerleave", () => { if (!dragged || !drag) letGo(); });
  chart.addEventListener("click", (event) => {
    // The end of a drag is no click.
    if (dragged) { dragged = false; return; }
    const hit = at(event);
    if (!hit) return;
    tip.hidden = true;
    if (hit.site) options.openSite(hit.site);
    else if (hit.open) options.open(hit.open);
    else if (hit.list) options.list(hit.list);
  });
}

const svgOf = (width, height, inside, label) =>
  `<svg width="${width}" height="${height}" role="img" aria-label="${escapeHtml(label)}">${inside}<rect class="mark-box" visibility="hidden" /></svg>`;

/// The bars above the rows: all visits of each column.
function totals(parts, boxes, top, height) {
  const most = Math.max(1, ...parts.map((part) => part.visits));
  return `<text class="figure" x="${boxes[0].x - 6}" y="${top + 9}" text-anchor="end">${formatCount(most)}</text>`
    + parts.map((part, index) => {
      const tall = (part.visits / most) * height;
      return part.visits ? `<rect class="total" x="${boxes[index].x.toFixed(1)}" width="${boxes[index].width.toFixed(1)}" y="${(top + height - tall).toFixed(1)}" height="${tall.toFixed(1)}" />` : "";
    }).join("");
}

function sites({ overview, visits, from, to, total, width, favicon }) {
  const LEFT = 206, RIGHT = width - 62, TOP = snap(88), ROW = snap(23);
  const { unit, parts } = partsFor({ overview, visits, from, to }, RIGHT - LEFT);
  const rows = ranked(total.sites).slice(0, 40);
  const scale = levels(rows.flatMap(([site]) => parts.map((part) => part.sites.get(site) ?? 0)));
  const axis = timeAxis(parts, LEFT, RIGHT, width);
  const height = TOP + rows.length * ROW + 4;
  const html = svgOf(width, height, `
    ${axis.behind(TOP, rows.length, ROW)}
    ${totals(parts, axis.boxes, 24, 52)}
    ${rows.map(([site, count], row) => {
      const y = TOP + row * ROW;
      const icon = favicon(site);
      const name = nameOf(site).length > 25 ? `${site.slice(0, 24)}…` : nameOf(site);
      return `
        ${icon ? `<image href="${icon}" x="4" y="${y + 4}" width="15" height="15" />` : ""}
        <text class="name" x="26" y="${y + 16}">${escapeHtml(name)}</text>
        ${parts.map((part, index) => axis.cell(index, y, ROW, scale.of(part.sites.get(site) ?? 0))).join("")}
        <text class="figure" x="${width - 4}" y="${y + 16}" text-anchor="end">${formatCount(count)}</text>`;
    }).join("")}`, `Visits to the ${rows.length} most visited sites over time`);
  const more = total.sites.size - rows.length;
  return {
    html,
    axis,
    note: legend(scale, UNIT[unit]),
    eraRow: eraRow(from, to, axis.xOf, height, width),
    after: more > 0 ? `<p class="muted">The ${rows.length} most visited of ${plural(total.sites.size, "site")}. All of them are in the Sites tab.</p>` : "",
    locate(x, y) {
      const row = Math.floor((y - TOP) / ROW);
      const entry = y >= TOP ? rows[row] : null;
      if (entry && x < LEFT) return { site: entry[0], box: [0, TOP + row * ROW, LEFT - 6, ROW], tip: `<strong>${escapeHtml(nameOf(entry[0]))}</strong><span>${plural(entry[1], "visit")}. Click: this site in the Sites tab.</span>` };
      const index = axis.find(x);
      if (index < 0 || y < 20) return null;
      const part = parts[index];
      if (!entry) return { ...axis.into(part), box: [axis.boxes[index].x, 24, axis.boxes[index].width, height - 28], tip: tipFor(part) };
      const count = part.sites.get(entry[0]) ?? 0;
      return {
        // An empty cell still leads into its dates, but within a day there are no pages behind it.
        ...axis.into(parts.length === 24 && visits ? { ...part, visits: count } : part, entry[0]),
        box: axis.box(index, TOP + row * ROW, ROW),
        tip: `<strong>${plural(count, "visit")}</strong><span>${escapeHtml(nameOf(entry[0]))}</span><span>${whenOf(part)}, ${formatCount(part.visits)} in all</span>`,
      };
    },
  };
}
