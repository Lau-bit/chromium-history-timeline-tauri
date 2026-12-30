// The main browser of each stretch of time, shown quietly beside the history: on the time axis
// of the All view, on the strip of the date range and on the period cards. When each era was
// comes from history.js (`eras`); how it is shown is one of LOOKS (an ABC test).
import { addDays, dayCount, erasBetween, escapeHtml, formatRange, plural } from "./history.js";
import vivaldi from "./browsers/vivaldi.png";
import browseros from "./browsers/browseros.png";
import ouroboros from "./browsers/ouroboros.png";
import chrome from "./browsers/chrome.png";
import edge from "./browsers/edge.png";

// line: a coloured line along each era. marks: a dashed line at each change, through the chart.
// `room`: the height of the row above the chart.
export const LOOKS = [
  { id: "line", name: "Thin line with names", what: "Round 1's best looking. A thin coloured line, the name where each browser starts.", now: true, line: true, names: true, room: 20 },
  { id: "marks", name: "Marks where it changed", what: "Round 1's best to read. A dashed line at each change, with the new browser's name.", marks: true, names: true, room: 20 },
  { id: "logo-line", name: "Thin line, logo and name", what: "A with the browser's logo before its name.", line: true, names: true, logo: true, room: 25 },
  { id: "logo-both", name: "Thin line, marks and logo", what: "A and B in one: the logo sits on a dashed line at each change, with a brighter name.", line: true, marks: true, names: true, logo: true, bright: true, room: 25 },
  { id: "logo-only", name: "Logos only", what: "No names, no colours: just the logo on a dashed line at each change.", marks: true, logo: true, room: 25 },
  { id: "logo-inline", name: "Logo and name in the line", what: "One row: the thin line runs on from the logo and name.", line: true, names: true, logo: true, inline: true, room: 22 },
];

// Muted on purpose: the history is the picture. Far enough apart for colour blind eyes.
const COLOURS = { Vivaldi: "#c8606e", BrowserOS: "#b99a30", ouroborOS: "#8a7fd6", Chrome: "#4f9f6a", Edge: "#3a94c8" };
const LOGOS = { Vivaldi: vivaldi, BrowserOS: browseros, ouroborOS: ouroboros, Chrome: chrome, Edge: edge };
const colourOf = (browser) => COLOURS[browser] ?? "#8b9694";

let look = LOOKS[0];
export const room = () => look.room;
export function useLook(id) {
  look = LOOKS.find((one) => one.id === id);
  // The strip and the cards follow in styles.css.
  document.documentElement.dataset.eras = ["line", "marks", "logo"].filter((part) => look[part]).join(" ");
}
useLook(look.id);

const LOGO = 16;

/// Where everything of one time axis goes: the stretch of each era, and its logo and name.
function placed(eras, { from, to, x, end, right }) {
  const list = erasBetween(eras, from, to);
  let free = -Infinity; // where the label before this one ends
  return list.map((era, index) => {
    const [x1, x2] = [x(era.shownFrom), Math.max(x(era.shownFrom) + 2, end(era.shownTo))];
    const hasLogo = look.logo && LOGOS[era.browser];
    const text = look.names || !hasLogo ? era.browser.length * (look.bright ? 7.2 : 6.7) : 0;
    const beside = hasLogo && text ? LOGO + 5 : hasLogo ? LOGO : 0;
    // On a dashed line the logo is centred like the head of a pin.
    const pin = hasLogo && look.marks && index ? x1 - LOGO / 2 : x1;
    let logo = hasLogo ? Math.min(pin, right - LOGO) : null;
    let name = logo === null ? Math.min(x1, right - text) : logo + beside;
    if (hasLogo && text && name + text > right) {
      // No room after the logo. A pin and a line stay where the change was, so the name goes
      // before them or away; otherwise both move back together.
      if (look.marks) name = logo - 5 - text;
      else if (look.inline) name = null;
      else [logo, name] = [right - text - beside, right - text];
    }
    if (!text || (name !== null && Math.min(name, logo ?? name) < free + 8)) name = null;
    const starts = [logo, name].filter((at) => at !== null);
    const label = starts.length ? { x: Math.min(...starts), end: Math.max(logo === null ? 0 : logo + LOGO, name === null ? 0 : name + text) } : null;
    if (label) free = label.end;
    return { era, index, x1, x2, logo, name, label };
  });
}

/// The eras behind and above a chart. `rows`: { from, to, x(day), end(day), top, bottom, right }, one
/// per time axis: x is where a day starts, end where it stops, and the line sits right above `top`.
export function eraLayer(eras, rows) {
  const n = (value) => value.toFixed(1);
  const drawn = rows.flatMap((row) => placed(eras, row).map(({ era, index, x1, x2, logo, name, label }, at, all) => {
    const { top, bottom } = row;
    const middle = look.inline ? top - 11 : top - 14;
    let line = "";
    if (look.line && !look.inline) line = { from: x1, to: x2, y: top - 4 };
    else if (look.line) line = { from: label ? label.end + 7 : x1, to: Math.min(x2, (all[at + 1]?.label?.x ?? Infinity) - 7), y: middle - 1 };
    return `
      ${line && line.to - line.from > 1 ? `<rect class="era-line" x="${n(line.from)}" width="${n(line.to - line.from)}" y="${line.y}" height="2" rx="1" fill="${colourOf(era.browser)}" />` : ""}
      ${look.marks && index ? `<line class="era-change" x1="${n(x1)}" x2="${n(x1)}" y1="${top - 5}" y2="${bottom}" />` : ""}
      ${logo === null ? "" : `<image href="${LOGOS[era.browser]}" x="${n(logo)}" y="${middle - LOGO / 2}" width="${LOGO}" height="${LOGO}" />`}
      ${name === null ? "" : `<text class="${look.bright ? "bright" : ""}" x="${n(name)}" y="${look.logo ? middle + 4 : top - 8}">${escapeHtml(era.browser)}</text>`}`;
  }));
  return `<svg class="era-layer" aria-hidden="true">${drawn.join("")}</svg>`;
}

/// What is under the pointer in the row above a chart, to say and to open: a logo or a name
/// first, which can stand beside its own stretch, then the stretch itself.
export function eraAt(eras, rows, x, y) {
  for (const row of rows) {
    if (y < row.top - look.room || y >= row.top) continue;
    const all = placed(eras, row);
    const { era } = all.find(({ label }) => label && x >= label.x - 2 && x <= label.end + 2) ?? all.findLast(({ x1, x2 }) => x >= x1 && x <= x2 + 2) ?? {};
    if (era) return {
      pick: era,
      tip: `<strong>${escapeHtml(era.browser)}</strong><span>${formatRange(era.from, era.to)}, ${plural(dayCount(era.from, era.to), "day")}</span><span>${Math.round(era.share * 100)} % of the visits were in it. Click: only these dates.</span>`,
    };
  }
  return null;
}

/// The same on the strip of the date range, without names.
export function eraStrip(eras, first, last) {
  const all = dayCount(first, last);
  return erasBetween(eras, first, last).map((era) => {
    const left = dayCount(first, era.shownFrom) - 1;
    return `<b class="strip-era" style="left:${(left / all) * 100}%;width:${(dayCount(era.shownFrom, era.shownTo) / all) * 100}%;--era:${colourOf(era.browser)}"></b>`;
  }).join("");
}

/// "Vivaldi → BrowserOS": the browsers of a period, for its card.
export function eraNames(eras, from, to) {
  const names = erasBetween(eras, from, to).map(({ browser }) => {
    const sign = look.logo && LOGOS[browser] ? `<img src="${LOGOS[browser]}" alt="" />` : `<i style="--era:${colourOf(browser)}"></i>`;
    return sign + escapeHtml(browser);
  });
  return names.length ? `<span class="card-eras" title="The browser you mainly used">${names.join(" → ")}</span>` : "";
}

/// Rows for a chart whose time runs from left to right in one go.
export const eraRow = (from, to, xOf, bottom, right) => [{ from, to, x: xOf, end: (day) => xOf(addDays(day, 1)) - 1.5, top: 0, bottom, right }];
