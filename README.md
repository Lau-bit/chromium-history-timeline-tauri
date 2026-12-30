# Chromium History Timeline

Windows-first Tauri app for exploring local Chromium browser history: ouroborOS, BrowserOS, Vivaldi, Chrome and Edge.

## Features

- Brings itself up to now when it starts, when you come back to it after ten minutes or more, and on Refresh: everything the permanent store (`~/hermes-browsing/visits.db`) has, then the newest visits from the browsers' own files. A page at one moment is one visit, whichever source it comes from. Without the store it reads the profiles you import.
- See the whole history in one picture (All), as year, month, week and day summaries, as 2D daily timelines and as lists. Every mode covers all visits.
- Go into any stretch of time without leaving All: click a cell, a month or a browser, drag over several, pick a length (3 months to 1 day) and step with ‹ ›. A week or less is shown by the hour, and within a day a click lists the pages of that hour.
- The history has the window to itself: one thin line says what is shown. A click on the section, or Ctrl+F, opens sections, search and menus; a click on the dates opens and folds the row to change them.
- See which browser was the main one, and since when: on the time axis, the date strip and the period cards.
- One date range for the other timeline modes and the Sites view; All has its own. Type a day, a month (`2026-07`) or a year (`2026`).
- View site favicons from local browser favicon databases.
- Filter by browser, category, saved context, root domains, and subdomains.
- Explore domains and subdomains in an expandable Sites view.
- Estimate daily peak activity hours with adjustable sensitivity.

## Privacy

The app reads browser history and favicons from local profile folders and from the permanent store. A source you delete in Sources stays out. Runtime databases, copied browser databases, build outputs, logs, and environment files are ignored by git and should not be committed.

## Development

```powershell
npm install
npm run check
npm run build
cd src-tauri
cargo check
```
