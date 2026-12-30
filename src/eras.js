// The main browser of each stretch of time, shown quietly beside the history: on the time axis
// of the All view, on the strip of the date range and on the period cards. When each era was
// comes from history.js (`eras`). A thin coloured line runs along each era, and a dashed line
// through the chart marks each change, with the browser's logo on it like the head of a pin.
import { addDays, dayCount, erasBetween, escapeHtml, formatRange, plural } from "./history.js";
import vivaldi from "./browsers/vivaldi.png";
import browseros from "./browsers/browseros.png";
import ouroboros from "./browsers/ouroboros.png";
import chrome from "./browsers/chrome.png";
import edge from "./browsers/edge.png";

// Muted on purpose: the history is the picture. Far enough apart for colour blind eyes.
const COLOURS = { Vivaldi: "#c8606e", BrowserOS: "#b99a30", ouroborOS: "#8a7fd6", Chrome: "#4f9f6a", Edge: "#3a94c8" };
const LOGOS = { Vivaldi: vivaldi, BrowserOS: browseros, ouroborOS: ouroboros, Chrome: chrome, Edge: edge };
const colourOf = (browser) => COLOURS[browser] ?? "#8b9694";

// The height of the row above the chart.
export const ERA_ROOM = 25;
const LOGO = 16;

/// Where everything of one time axis goes: the stretch of each era, and its logo and name.
function placed(eras, { from, to, x, end, right }) {
  const list = erasBetween(eras, from, to);
  let free = -Infinity; // where the label before this one ends
  return list.map((era, index) => {
    const [x1, x2] = [x(era.shownFrom), Math.max(x(era.shownFrom) + 2, end(era.shownTo))];
    const hasLogo = Boolean(LOGOS[era.browser]);
    const text = era.browser.length * 7.2;
    const logo = hasLogo ? Math.min(index ? x1 - LOGO / 2 : x1, right - LOGO) : null;
    let name = hasLogo ? logo + LOGO + 5 : Math.min(x1, right - text);
    // The logo stays where the change was. A name without room after it goes before it, or away.
    if (hasLogo && name + text > right) name = logo - 5 - text;
    if (Math.min(name, logo ?? name) < free + 8) name = null;
    const starts = [logo, name].filter((at) => at !== null);
    const label = starts.length ? { x: Math.min(...starts), end: Math.max(logo === null ? 0 : logo + LOGO, name === null ? 0 : name + text) } : null;
    if (label) free = label.end;
    return { era, index, x1, x2, logo, name, label };
  });
}

/// The eras of a chart in two pieces: `names` goes above it, `marks` through it.
export function eraParts(eras, row) {
  const n = (value) => value.toFixed(1);
  const { top, bottom } = row;
  const middle = top - 14;
  const all = placed(eras, row);
  return {
    names: all.map(({ era, x1, x2, logo, name }) => `
      <rect class="era-line" x="${n(x1)}" width="${n(x2 - x1)}" y="${top - 4}" height="2" rx="1" fill="${colourOf(era.browser)}" />
      ${logo === null ? "" : `<image href="${LOGOS[era.browser]}" x="${n(logo)}" y="${middle - LOGO / 2}" width="${LOGO}" height="${LOGO}" />`}
      ${name === null ? "" : `<text x="${n(name)}" y="${middle + 4}">${escapeHtml(era.browser)}</text>`}`).join(""),
    marks: all.map(({ index, x1 }) => (index ? `<line class="era-change" x1="${n(x1)}" x2="${n(x1)}" y1="${top - 5}" y2="${bottom}" />` : "")).join(""),
  };
}

/// What is under the pointer in the row above a chart, to say and to open: a logo or a name
/// first, which can stand beside its own stretch, then the stretch itself.
export function eraAt(eras, row, x, y) {
  if (y < row.top - ERA_ROOM || y >= row.top) return null;
  const all = placed(eras, row);
  const { era } = all.find(({ label }) => label && x >= label.x - 2 && x <= label.end + 2) ?? all.findLast(({ x1, x2 }) => x >= x1 && x <= x2 + 2) ?? {};
  return era ? {
    pick: era,
    tip: `<strong>${escapeHtml(era.browser)}</strong><span>${formatRange(era.from, era.to)}, ${plural(dayCount(era.from, era.to), "day")}</span><span>${Math.round(era.share * 100)} % of the visits were in it. Click: only these dates.</span>`,
  } : null;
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
    const sign = LOGOS[browser] ? `<img src="${LOGOS[browser]}" alt="" />` : `<i style="--era:${colourOf(browser)}"></i>`;
    return sign + escapeHtml(browser);
  });
  return names.length ? `<span class="card-eras" title="The browser you mainly used">${names.join(" → ")}</span>` : "";
}

/// Where the eras of a chart go: `x` is where a day starts, `end` where it stops, and the line sits
/// right above `top`.
export const eraRow = (from, to, xOf, bottom, right) => ({ from, to, x: xOf, end: (day) => xOf(addDays(day, 1)) - 1.5, top: 0, bottom, right });
