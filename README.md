# Chromium History Timeline

Windows-first Tauri app for exploring local Chromium browser history from Chrome and Vivaldi profiles.

## Features

- Import local Chrome/Vivaldi history into an app-local SQLite database.
- Browse history as 2D daily timelines, day/week/month summaries, and lists.
- View site favicons from local browser favicon databases.
- Filter by browser, category, saved context, root domains, and subdomains.
- Explore domains and subdomains in an expandable Sites view.
- Estimate daily peak activity hours with adjustable sensitivity.

## Privacy

The app reads browser history and favicons from local profile folders only after import. Runtime databases, copied browser databases, build outputs, logs, and environment files are ignored by git and should not be committed.

## Development

```powershell
npm install
npm run check
npm run build
cd src-tauri
cargo check
```
