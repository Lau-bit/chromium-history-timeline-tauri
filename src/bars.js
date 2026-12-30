// The thin line on top says what is shown, in two buttons. The section opens all bars (sections,
// search, menus and dates) over the history; Ctrl+F does too, Esc or a click elsewhere folds them.
// The dates open and fold the row with the date range, which pushes the history down and stays as
// it was left, also after a restart.
import { dayCount, escapeHtml, formatRange, plural } from "./history.js";

const KEY = "dates-row";

export function createBars({ line, section, dates, bars, range, view, search }) {
  let all = false;
  let row = localStorage.getItem(KEY) !== "folded";
  let lent = false; // shown for the moment, whatever it was left at

  function draw() {
    const shown = row || lent;
    bars.toggleAttribute("data-all", all);
    bars.toggleAttribute("data-dates", shown);
    section.setAttribute("aria-expanded", String(all));
    dates.setAttribute("aria-expanded", String(shown));
    // Under all bars the history stays where the row had pushed it.
    view.style.marginTop = all && shown && !range.hidden ? `${range.offsetHeight}px` : "";
  }
  const open = (on) => { all = on; draw(); };
  section.addEventListener("click", () => open(!all));
  function openDates(on) {
    row = on;
    lent = false;
    localStorage.setItem(KEY, on ? "open" : "folded");
    draw();
  }
  dates.addEventListener("click", () => openDates(!(row || lent)));
  document.addEventListener("pointerdown", ({ target }) => {
    if (all && !bars.contains(target) && !line.contains(target)) open(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && all) open(false);
    if (event.key.toLowerCase() !== "f" || !event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    open(true);
    search.select();
  });

  return {
    /// "Timeline" and "1 Aug 2026 → 31 Aug 2026  31 days  13,204 visits", or no dates where they
    /// do not count.
    say(name, { from, to, visits } = {}) {
      section.innerHTML = `<b>${escapeHtml(name)}</b>`;
      dates.hidden = !(from && to);
      dates.innerHTML = dates.hidden ? "" : `<span>${formatRange(from, to)}</span><span>${plural(Math.max(0, dayCount(from, to)), "day")}</span><span>${plural(visits, "visit")}</span>`;
      draw();
    },
    openDates,
    /// Only for as long as it is `on`, whatever the row was left at.
    lendDates(on) { lent = on; draw(); },
  };
}
