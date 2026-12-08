# Frontend Handoff Contract (`site-concierge/`)

This repository (`carproof-agentic`) already contains **both** halves of the project:
- `site-audit-node/`: the independent cross-origin verification utility node (NHTSA vPIC + Safety Recalls + Consumer Complaints + FuelEconomy.gov). **Do not modify this folder** unless changing verification rules.
- `site-concierge/`: the main buyer-facing website where the frontend UI lives, already wired to `site-audit-node/` via `links.json` and `script.js` / `site-actions.js`.

**How to work on the frontend (no separate API or 3rd repo needed):**
1. Clone this repository and install/test with Node 20+:
   ```sh
   git clone <REPO_URL>
   cd carproof-agentic
   npm test
   ```
2. Run both local static origins in two terminals (`127.0.0.1` vs `localhost` keeps browser cookies isolated):
   ```sh
   # Terminal 1 — Main Buyer Site (http://127.0.0.1:8080/)
   npm run start:concierge

   # Terminal 2 — Independent Audit Node (http://localhost:8081/)
   npm run start:audit
   ```
3. You can freely redesign `site-concierge/index.html` and `site-concierge/styles.css` while keeping these contracts intact so the browser agent runtime, `site-actions.js`, and automated Node tests continue to work:

## 1. Required Script Tags
Keep both ES module scripts in `<head>`:
```html
<script type="module" src="./script.js"></script>
<script type="module" src="./site.js"></script>
```

## 2. Required Assistant & Provenance Mount IDs
Keep these elements anywhere in `index.html`:
- `#assistant-status` (`role="status"`)
- `#provenance-status` (`role="status"`)
- `#agent-app` containing the four runtime slots:
  - `[data-ns-slot="header"]`
  - `[data-ns-slot="chat"]`
  - `[data-ns-slot="agents"]`
  - `[data-ns-slot="settings"]`

## 3. Required App UI IDs (or update `script.js` alongside your layout)
- Open input bar: `#open-input-form`, `#open-input`, `#vin-photo-btn`, `#vin-photo-input`, `#open-input-feedback`
- Filters & grid: `#filter-body-style`, `#filter-max-price`, `#filter-drivetrain`, `#filter-make`, `#unit-toggle`, `#filter-reset`, `#showcase-count`, `#showcase-grid`
- Demo chips: `#demo-chip-1`, `#demo-chip-2`, `#demo-chip-3`
- Telemetry & shortlist panels: `#audit-drawer-body`, `#shortlist-count`, `#shortlist-list`, `#shortlist-clear`, `#audit-node-link`, `#peer-panel-body`, `#history-list`, `#history-clear`, `#trace-log`

## 4. State & API Contract (`App.page`)
Never duplicate NHTSA `fetch()` calls, FuelEconomy.gov lookups, or filter logic in new UI scripts. Call `App.page`:
- `App.page.searchListings({ bodyStyle, maxPrice, drivetrain, make, maxMileage, query, limit })` — each returned listing includes `vin`, `bodyStyle`, `mileage`, `mileageKm`, `askingPriceFormatted`, `imageUrl` (Wikimedia Commons model photo), `claimed`, and `sellerNote`
- `App.page.auditVinLive({ vin, listingId, claimed }, true)`
- `App.page.inspectPeerAgent(url, true)`
- `App.page.manageShortlist({ action: "add" | "remove" | "clear", listingId })`
- `App.page.getState()`

Also keep `.car-photo` styling intact in `site-concierge/styles.css` if you adjust card styles—`script.js` renders `<img class="car-photo" loading="lazy">` inside `.car-card` automatically from `item.imageUrl`.

## 5. Verification Before Merging UI Changes
Run `npm test` from the repository root (`carproof-agentic/`). It automatically validates your `index.html` IDs against `script.js`, `site.js`, and `site-actions.js`.

