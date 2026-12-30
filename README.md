# Chromium History Timeline

Windows-first Tauri app for exploring local Chromium browser history: ouroborOS, BrowserOS, Vivaldi, Chrome and Edge.

## Features

- Brings itself up to now when it starts, when you come back to it after ten minutes or more, and on Refresh: everything the permanent store (`~/hermes-browsing/visits.db`) has, then the newest visits from the browsers' own files. A page at one moment is one visit, whichever source it comes from. Without the store it reads the profiles you import.
- See the whole history in one picture (All), as year, month, week and day summaries, as 2D daily timelines and as lists. Every mode covers all visits, and a click goes into that stretch.
- See which browser was the main one, and since when: on the time axis, the date strip and the period cards.
- One date range for the timeline and the Sites view. Type a day, a month (`2026-07`) or a year (`2026`).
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
