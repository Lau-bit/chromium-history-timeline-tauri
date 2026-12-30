// An ABC test: the date range. Temporary: this file, its two
// calls in main.js, public/abc-test.js, src-tauri/src/abc_test.rs with its two lines in lib.rs,
// src-tauri/capabilities and the losing looks go once the letters have won.
// The letters are in the ABC menu. How it works: app-styles/README.md, "ABC tests".
import { LOOKS as RANGE_LOOKS } from "./range.js";

export function startAbcTests({ range, bars, show }) {
  if (!window.abcTest) return;
  window.abcTest({
    id: "history-range",
    title: "Date range",
    options: RANGE_LOOKS,
    use: (option) => range.use(option.id),
    // The row can be folded: it opens while a letter is pointed at, and stays for trying one out.
    stage: (on) => { if (on) show(); bars.lendDates(on); },
    tryOut: () => { show(); bars.openDates(true); }
  });
  // These tests are over, their stored choices can go.
  for (const id of ["history-eras-2", "history-content", "history-around", "history-all"]) for (const key of [`abc:${id}`, `abc:${id}:off`]) localStorage.removeItem(key);
}
