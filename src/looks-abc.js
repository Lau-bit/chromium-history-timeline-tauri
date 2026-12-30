// Three ABC tests: the date range, the picture of the All view and the browsers. Temporary: this file, its two
// calls in main.js, public/abc-test.js, src-tauri/src/abc_test.rs with its two lines in lib.rs,
// src-tauri/capabilities and the losing looks go once the letters have won.
// The letters are in the ABC menu. How it works: app-styles/README.md, "ABC tests".
import { LOOKS as ERA_LOOKS } from "./eras.js";
import { LOOKS as LONG_LOOKS } from "./longview.js";
import { LOOKS as RANGE_LOOKS } from "./range.js";

export function startAbcTests({ range, useLong, useEras, show }) {
  if (!window.abcTest) return;
  window.abcTest({
    id: "history-range",
    title: "Date range",
    options: RANGE_LOOKS,
    use: (option) => range.use(option.id),
    stage: (on) => { if (on) show(); }
  });
  window.abcTest({
    id: "history-all",
    title: "All: the whole history in one picture",
    options: LONG_LOOKS,
    use: (option) => useLong(option.id),
    stage: (on) => { if (on) show("all"); },
    tryOut: () => show("all")
  });
  // Round 1: a faint background and nothing at all are out; the line and the marks stayed.
  for (const key of ["abc:history-eras", "abc:history-eras:off"]) localStorage.removeItem(key);
  window.abcTest({
    id: "history-eras-2",
    test: "history-eras",
    round: 2,
    title: "Your main browser over time",
    options: ERA_LOOKS,
    use: (option) => useEras(option.id),
    stage: (on) => { if (on) show("all"); },
    tryOut: () => show("all")
  });
}
