// The date range: one for the whole app, in a row of its own under the tabs. The dates are
// always written out in full; what stands beside them is one of LOOKS (an ABC test).
import { addDays, buckets, dayCount, escapeHtml, formatCount, formatRange, monthName, parseDay, periodOf, periodRange, plural, unitFor } from "./history.js";
import { eraStrip } from "./eras.js";

export const LOOKS = [
  { id: "strip", name: "Strip of the whole history", what: "Every day as a bar. Drag over it to pick a stretch, drag the ends to adjust." },
  { id: "presets", name: "Quick buttons", what: "Last 7, 30, 90 days, a year, and a button for each year." },
  { id: "months", name: "Months of a year", what: "Pick a year, then a month; drag over several months." },
  { id: "now", name: "As it was", what: "Two small date boxes in the top row.", now: true },
];

const FIELD_HINT = "A day (2026-07-01 or 1.7.2026), a month (2026-07) or a year (2026). Empty: no limit.";

/// A date written year first, with a calendar behind the button. It fires `change` like any
/// other field; read it with parseDay.
export function dateField(id, value, placeholder, label) {
  return `
    <span class="date-field">
      <input id="${id}" value="${escapeHtml(value)}" placeholder="${escapeHtml(placeholder)}" maxlength="10" spellcheck="false" autocomplete="off" aria-label="${escapeHtml(label)}" title="${escapeHtml(`${label}. ${FIELD_HINT}`)}" />
      <button type="button" data-date-pick="${id}" aria-label="Pick from a calendar" title="Pick from a calendar"></button>
      <input type="date" tabindex="-1" aria-hidden="true" value="${escapeHtml(value || placeholder)}" />
    </span>
  `;
}

document.addEventListener("click", (event) => {
  const button = event.target.closest("[data-date-pick]");
  if (button) button.nextElementSibling.showPicker();
});
document.addEventListener("change", (event) => {
  if (event.target.type !== "date" || !event.target.closest(".date-field")) return;
  const field = event.target.closest(".date-field").firstElementChild;
  field.value = event.target.value;
  field.dispatchEvent(new Event("change", { bubbles: true }));
});

/// `row` is the row under the tabs, `corner` the old place in the top row.
/// `read()` gives { overview, eras, from, to }: the whole history under the current filters, and
/// the range, "" for an open end. `pick(from, to)` puts a range in use.
export function createRange({ row, corner, read, pick }) {
  let look = LOOKS[0].id;
  let year = null; // shown in "Months of a year"
  let drag = null;

  const ends = () => {
    const { overview, from, to } = read();
    const first = overview?.days[0]?.day ?? "";
    const last = overview?.days.at(-1)?.day ?? "";
    return { overview, from, to, first, last, start: from || first, end: to || last };
  };

  /// The last `days` days there are. Not counted from today: the database ends at its last import.
  function preset(days) {
    const { first, last } = ends();
    if (!days || !last) return { from: "", to: "" };
    const from = addDays(last, 1 - days);
    return { from: from > first ? from : first, to: last };
  }

  /// Redrawn after every change, so a date being typed or tabbed to keeps the caret.
  function render() {
    const focused = row.contains(document.activeElement) && document.activeElement.id;
    draw();
    if (focused) row.querySelector(`#${focused}`)?.focus();
  }

  function draw() {
    const { overview, from, to, first, last, start, end } = ends();
    corner.hidden = look !== "now";
    row.dataset.look = look;
    if (look === "now") {
      row.innerHTML = "";
      corner.innerHTML = `
        <input id="date-from" type="date" value="${from}" title="Filter visits from this date" />
        <input id="date-to" type="date" value="${to}" title="Filter visits through this date" />`;
      return;
    }
    corner.innerHTML = "";
    if (!first) {
      row.innerHTML = `<p class="muted">No visits match, so there are no dates to pick from.</p>`;
      return;
    }
    row.innerHTML = `
      <div class="range-dates">
        ${dateField("date-from", from, first, "First day")}
        <span aria-hidden="true">→</span>
        ${dateField("date-to", to, last, "Last day")}
      </div>
      ${look === "strip" ? strip(overview, first, last, start, end) : look === "presets" ? presets(overview, from, to) : months(overview, start, end)}
      <span class="range-said">${said(overview, start, end)}</span>
      <button type="button" data-range-all ${from || to ? "" : "disabled"} title="Show the whole history again: ${escapeHtml(formatRange(first, last))}">All dates</button>
    `;
  }

  function said(overview, start, end) {
    if (start > end) return "nothing in range";
    let visits = 0;
    for (const day of overview.days) if (day.day >= start && day.day <= end) visits += day.visits;
    return `<b>${plural(dayCount(start, end), "day")}</b> ${plural(visits, "visit")}`;
  }

  // ---- strip ---------------------------------------------------------------------------
  function strip(overview, first, last, start, end) {
    const all = dayCount(first, last);
    const bars = buckets(overview, first, last, unitFor(all, 900, 2));
    const most = Math.max(...bars.map((bar) => bar.visits / dayCount(bar.from, bar.to)));
    const at = (day) => ((dayCount(first, day) - 1) / all) * 100;
    const names = [];
    for (let day = first; day <= last; day = addDays(periodRange(periodOf(day, "month"), "month").to, 1)) names.push(day);
    const every = Math.ceil(names.length / 14);
    return `
      <div class="strip" title="Drag to pick a stretch of time. Double-click for all of it.">
        <div class="strip-bars" data-strip>
          ${eraStrip(read().eras, first, last)}
          <svg viewBox="0 0 ${all} 100" preserveAspectRatio="none" aria-hidden="true">
            <path d="${bars.filter((bar) => bar.visits).map((bar) => {
              const height = Math.max(4, Math.sqrt(bar.visits / dayCount(bar.from, bar.to) / most) * 100);
              return `M${dayCount(first, bar.from) - 1} 100v${-height.toFixed(1)}h${dayCount(bar.from, bar.to) * 0.86}v${height.toFixed(1)}z`;
            }).join("")}" />
          </svg>
          <div class="strip-window" style="${windowStyle(first, last, start, end)}"><i data-strip-end="from"></i><i data-strip-end="to"></i></div>
        </div>
        <div class="strip-months">
          ${names.map((day, index) => index % every ? "" : `<button type="button" style="left:${at(day).toFixed(2)}%" data-range-month="${day.slice(0, 7)}" title="${monthName(day)} ${day.slice(0, 4)}">${monthName(day)}${index === 0 || day.slice(5, 7) === "01" ? ` ${day.slice(0, 4)}` : ""}</button>`).join("")}
        </div>
      </div>
    `;
  }

  function windowStyle(first, last, start, end) {
    const all = dayCount(first, last);
    const left = Math.max(0, dayCount(first, start) - 1);
    const right = Math.min(all, dayCount(first, end));
    return `left:${(left / all) * 100}%;width:${Math.max(0, ((right - left) / all) * 100)}%`;
  }

  row.addEventListener("pointerdown", (event) => {
    const track = event.target.closest("[data-strip]");
    if (!track || event.button) return;
    const { first, last, from, to, start, end } = ends();
    const grip = event.target.dataset.stripEnd;
    const inside = !!event.target.closest(".strip-window") && (from || to);
    const box = track.getBoundingClientRect();
    const all = dayCount(first, last);
    const dayAt = (x) => addDays(first, Math.min(all - 1, Math.max(0, Math.floor(((x - box.left) / box.width) * all))));
    drag = { x: event.clientX, day: dayAt(event.clientX), grip, inside, first, last, start, end, dayAt, now: null };
    track.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  row.addEventListener("pointermove", (event) => {
    if (!drag || (!drag.now && Math.abs(event.clientX - drag.x) < 4)) return;
    const { first, last, start, end } = drag;
    const day = drag.dayAt(event.clientX);
    let pair;
    if (drag.grip) pair = drag.grip === "from" ? [day, end] : [start, day];
    else if (drag.inside) {
      const length = dayCount(start, end);
      let from = addDays(start, dayCount(drag.day, day) - 1);
      if (from < first) from = first;
      if (addDays(from, length - 1) > last) from = addDays(last, 1 - length);
      pair = [from, addDays(from, length - 1)];
    } else pair = [drag.day, day];
    drag.now = pair.sort();
    row.querySelector(".strip-window").style.cssText = windowStyle(first, last, ...drag.now);
    row.querySelector(".range-said").innerHTML = said(read().overview, ...drag.now);
    row.querySelector("#date-from").value = drag.now[0];
    row.querySelector("#date-to").value = drag.now[1];
  });
  const letGo = (event) => {
    const picked = event.type === "pointerup" && drag?.now;
    const cancelled = drag?.now && !picked;
    drag = null;
    if (picked) pick(...picked);
    else if (cancelled) render();
  };
  row.addEventListener("pointerup", letGo);
  row.addEventListener("pointercancel", letGo);
  row.addEventListener("dblclick", (event) => {
    if (event.target.closest("[data-strip]")) pick("", "");
  });

  // ---- buttons -------------------------------------------------------------------------
  const yearsIn = (overview) => [...new Set(overview.days.map((day) => day.day.slice(0, 4)))];

  function presets(overview, from, to) {
    const on = (range) => (range.from === from && range.to === to ? "active" : "");
    return `
      <div class="range-buttons">
        ${[[7, "7 days"], [30, "30 days"], [90, "90 days"], [365, "1 year"]].map(([days, name]) => `
          <button type="button" class="${on(preset(days))}" data-range-last="${days}" title="The last ${name === "1 year" ? "year" : name} there is history for">${name}</button>`).join("")}
        ${yearsIn(overview).slice(-6).map((name) => `
          <button type="button" class="${on(periodRange(name, "year"))}" data-range-year="${name}" title="All of ${name}">${name}</button>`).join("")}
      </div>
    `;
  }

  function months(overview, start, end) {
    const years = yearsIn(overview);
    if (!years.includes(year)) year = end.slice(0, 4);
    if (!years.includes(year)) year = years.at(-1);
    const counts = Array(12).fill(0);
    for (const day of overview.days) if (day.day.startsWith(year)) counts[Number(day.day.slice(5, 7)) - 1] += day.visits;
    const most = Math.max(1, ...counts);
    const at = years.indexOf(year);
    return `
      <div class="range-months">
        <button type="button" data-range-turn="${years[at - 1] ?? ""}" ${at > 0 ? "" : "disabled"} title="The year before">‹</button>
        <button type="button" data-range-year="${year}" title="All of ${year}"><b>${year}</b></button>
        <button type="button" data-range-turn="${years[at + 1] ?? ""}" ${at < years.length - 1 ? "" : "disabled"} title="The year after">›</button>
        <div class="range-tiles">
          ${counts.map((count, index) => {
            const month = `${year}-${String(index + 1).padStart(2, "0")}`;
            const { from, to } = periodRange(month, "month");
            return `<button type="button" class="${from <= end && to >= start ? "active" : ""}" data-range-tile="${month}" ${count ? "" : "disabled"} style="--fill:${((count / most) * 100).toFixed()}%" title="${monthName(month)} ${year}: ${plural(count, "visit")}. Drag over several.">${monthName(month)}</button>`;
          }).join("")}
        </div>
      </div>
    `;
  }

  let tiles = null; // [first tile pressed, the one under the pointer]
  row.addEventListener("pointerdown", (event) => {
    const tile = event.target.closest("[data-range-tile]");
    if (tile && !event.button) tiles = [tile.dataset.rangeTile, tile.dataset.rangeTile];
  });
  row.addEventListener("pointerover", (event) => {
    const tile = event.target.closest("[data-range-tile]");
    if (!tiles || !tile) return;
    tiles[1] = tile.dataset.rangeTile;
    const [low, high] = [...tiles].sort();
    for (const button of row.querySelectorAll("[data-range-tile]")) button.classList.toggle("active", button.dataset.rangeTile >= low && button.dataset.rangeTile <= high);
  });
  window.addEventListener("pointerup", () => {
    if (!tiles) return;
    const [low, high] = [...tiles].sort();
    tiles = null;
    pick(periodRange(low, "month").from, periodRange(high, "month").to);
  });

  row.addEventListener("click", (event) => {
    const { rangeAll, rangeLast, rangeYear, rangeMonth, rangeTurn, rangeTile } = event.target.closest("button")?.dataset ?? {};
    if (rangeAll !== undefined) pick("", "");
    // A press with the mouse was taken by pointerup above; this is Enter or Space.
    else if (rangeTile && event.detail === 0) pickPeriod(rangeTile, "month");
    else if (rangeLast) { const { from, to } = preset(Number(rangeLast)); pick(from, to); }
    else if (rangeYear) pickPeriod(rangeYear, "year");
    else if (rangeMonth) pickPeriod(rangeMonth, "month");
    else if (rangeTurn) { year = rangeTurn; render(); }
  });
  const pickPeriod = (key, mode) => { const { from, to } = periodRange(key, mode); pick(from, to); };

  // ---- typed dates ---------------------------------------------------------------------
  const typed = (event) => {
    if (event.target.id !== "date-from" && event.target.id !== "date-to") return;
    const { from, to } = read();
    const isEnd = event.target.id === "date-to";
    const day = parseDay(event.target.value, isEnd);
    event.target.classList.toggle("bad", day === null);
    event.target.setAttribute("aria-invalid", String(day === null));
    if (day === null) return;
    const pair = isEnd ? [from, day] : [day, to];
    // The wrong way round is not an empty range but two dates in the other order.
    if (pair[0] && pair[1] && pair[0] > pair[1]) pair.reverse();
    if (pair[0] !== from || pair[1] !== to) pick(...pair);
    else render();
  };
  row.addEventListener("change", typed);
  corner.addEventListener("change", typed);

  return {
    render,
    preset,
    use(id) { if (look !== id) { look = id; render(); } },
  };
}
