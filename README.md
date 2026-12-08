# CarProof Open Auditor (Two-Origin Open Agentic Web Architecture)

A zero-backend, browser-executed Open Agentic Web application (MVP Profile 0.3) built for Vercel deployment and the **Cognizant Open Agentic Web Challenge**, paired with reusable MIT-licensed infrastructure (`packages/agentic-claim-audit/`).

## Architecture (1 Repo → 2 Vercel Static Projects)

1. **`site-concierge/` (Main Buyer Website — Vercel Project #1)**
   - Pre-loaded 61-car NHTSA-verified-VIN showcase (2018–2023 across SUV, Sedan, Coupe, Truck, and Hatchback) with real Wikimedia Commons model photos, mi/km unit toggle, open VIN/listing/peer-URL bar, PC/mobile image upload (`BarcodeDetector` + regex extraction), offline `localStorage` persistence (`shortlistIds`, cached audits, query history), and `ProvenanceGuard`.
   - Delegates live VIN verification across origins to `site-audit-node/` via `links.json` + Consent Card (`<140`-char batched request).
   - See `site-concierge/FRONTEND_HANDOFF.md` for the HTML/CSS design handoff contract.
2. **`site-audit-node/` (Public NHTSA Utility Node — Vercel Project #2)**
   - Stateless NHTSA vPIC, Safety Recalls, Consumer Complaints, and FuelEconomy.gov EPA MPG verifier + `ClaimDiffEngine` (`audit_vin_live` and `batch_audit_vins`), sharing read-only bridge actions (`callerOrigins: ["*"]`) so both `site-concierge/` and external community apps can call it.
3. **`packages/agentic-claim-audit/` (MIT Reusable Library)**
   - `ClaimDiffEngine`, `DynamicPeerResolver`, `NhtsaAuditor`, and `ProvenanceGuard` (cross-checks model replies against local receipts and remote `agent_result` spans on `TraceBus`).

## Run Locally (Two Origins on One Machine)

Run in two terminals using separate hostnames (`127.0.0.1` vs `localhost`) so BYOK cookies stay isolated:

```sh
# Terminal 1 — Main Buyer Concierge (http://127.0.0.1:8080/)
npm run start:concierge

# Terminal 2 — Independent NHTSA Audit Node (http://localhost:8081/)
npm run start:audit
```

To verify cross-origin discovery, bridge, and CORS while both are running:

```sh
npm run check:partner
```

After testing with your own key on `127.0.0.1` / `localhost`, select **Delete setup** under **⚙ AI model settings → Advanced settings (optional)** and close the tab.

## Run Tests

```sh
npm test
```

## Deploy to Vercel (2 Projects, 1 Account)

1. Create **Project 1** on Vercel from this repo with Root Directory = `site-audit-node` → e.g. `https://carproof-audit.vercel.app`.
2. Update `site-concierge` to point to that live HTTPS URL and recompile:
   ```sh
   npm run link:prod -- https://carproof-audit.vercel.app
   ```
3. Commit and create **Project 2** on Vercel from the same repo with Root Directory = `site-concierge` → e.g. `https://carproof.vercel.app`.
4. Ensure Vercel Production **Deployment Protection** is disabled so external browsers can fetch `agent-manifest.json`, `.network.json`, `links.json`, and `bridge/action-bridge.html`.

## Privacy & Data Flow

Chat messages and tool results are sent directly from the visitor's browser to the LLM provider configured in **⚙ AI model settings**. Live VIN lookups query public NHTSA endpoints (`vpic.nhtsa.dot.gov`, `api.nhtsa.gov`). Cached audits, shortlist, and query history stay locally in browser `localStorage`.
