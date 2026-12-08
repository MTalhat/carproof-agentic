import { SHOWCASE_LISTINGS, SHOWCASE_META } from "./data/showcase.js";
import { ClaimDiffEngine } from "./lib/claim-diff.js";
import { DynamicPeerResolver } from "./lib/dynamic-peer-resolver.js";
import { NhtsaAuditor } from "./lib/nhtsa-auditor.js";
import { ORIGINS } from "./lib/origins.config.js";
import { OfflineStore } from "./lib/store.js";
import { VinScanner } from "./lib/vin-scanner.js";

const FORMAT_CURRENCY = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

const FORMAT_INT = new Intl.NumberFormat("en-US");

export class CarProofConciergePage {
  constructor() {
    this.listings = SHOWCASE_LISTINGS.map((item) => ({ ...item, claimed: { ...item.claimed } }));
    this.activeFilters = { maxPrice: null, drivetrain: "", bodyStyle: "", make: "", maxMileage: null, query: "" };
    this.distanceUnit = "mi";
    this.shortlistIds = [];
    this.shortlistVersion = 0;
    this.auditCache = new Map();
    this.latestAudit = null;
    this.latestPeerInspection = null;
    this.traceLog = [];
    this.queryHistory = [];
    this.bound = false;
    this.hydrateFromStorage();
  }

  hydrateFromStorage() {
    const saved = OfflineStore.load();
    if (!saved) return;

    if (Array.isArray(saved.shortlistIds)) {
      const validIds = new Set(this.listings.map((l) => l.id));
      this.shortlistIds = saved.shortlistIds.filter((id) => validIds.has(id));
    }
    if (Number.isInteger(saved.shortlistVersion) && saved.shortlistVersion >= 0) {
      this.shortlistVersion = saved.shortlistVersion;
    }
    if (Array.isArray(saved.auditEntries)) {
      for (const [vin, report] of saved.auditEntries) {
        if (vin && report) this.auditCache.set(vin, report);
      }
      if (saved.latestAuditVin && this.auditCache.has(saved.latestAuditVin)) {
        this.latestAudit = this.auditCache.get(saved.latestAuditVin);
      }
    }
    if (Array.isArray(saved.traceLog)) {
      this.traceLog = saved.traceLog.slice(0, 18);
    }
    if (Array.isArray(saved.queryHistory)) {
      this.queryHistory = saved.queryHistory.slice(0, 15);
    }
  }

  persistToStorage() {
    OfflineStore.save({
      shortlistIds: this.shortlistIds,
      shortlistVersion: this.shortlistVersion,
      auditEntries: Array.from(this.auditCache.entries()).slice(0, 25),
      latestAuditVin: this.latestAudit?.vin || null,
      traceLog: this.traceLog,
      queryHistory: this.queryHistory,
    });
  }

  init() {
    if (this.bound) return;
    this.bound = true;

    const auditLink = this.el("audit-node-link");
    if (auditLink) {
      auditLink.href = ORIGINS.auditNodePageUrl;
      auditLink.textContent = ORIGINS.auditNodeNetworkUrl;
    }

    this.populateMakeFilter();
    this.bindEvents();
    this.renderListings();
    this.renderShortlist();
    this.renderAuditDrawer();
    this.renderPeerPanel();
    this.renderTraceLog();
    this.renderQueryHistory();
  }

  populateMakeFilter() {
    const makeEl = this.el("filter-make");
    if (!makeEl) return;
    const makes = Array.from(new Set(this.listings.map((l) => l.claimed.make))).sort();
    const first = document.createElement("option");
    first.value = "";
    first.textContent = "All Makes";
    makeEl.replaceChildren(first, ...makes.map((m) => new Option(m, m)));
  }

  bindEvents() {
    const filterPrice = this.el("filter-max-price");
    const filterDrive = this.el("filter-drivetrain");
    const filterBody = this.el("filter-body-style");
    const filterMake = this.el("filter-make");
    const filterReset = this.el("filter-reset");
    const unitToggle = this.el("unit-toggle");
    const openForm = this.el("open-input-form");
    const photoBtn = this.el("vin-photo-btn");
    const photoInput = this.el("vin-photo-input");
    const demoChip1 = this.el("demo-chip-1");
    const demoChip2 = this.el("demo-chip-2");
    const demoChip3 = this.el("demo-chip-3");
    const clearShortlistBtn = this.el("shortlist-clear");
    const clearHistoryBtn = this.el("history-clear");

    if (filterPrice) filterPrice.addEventListener("change", () => this.applyFiltersFromUi());
    if (filterDrive) filterDrive.addEventListener("change", () => this.applyFiltersFromUi());
    if (filterBody) filterBody.addEventListener("change", () => this.applyFiltersFromUi());
    if (filterMake) filterMake.addEventListener("change", () => this.applyFiltersFromUi());
    if (filterReset) filterReset.addEventListener("click", () => this.resetFiltersFromUi());
    if (unitToggle) {
      unitToggle.addEventListener("click", () => {
        this.distanceUnit = this.distanceUnit === "mi" ? "km" : "mi";
        unitToggle.textContent = this.distanceUnit === "mi" ? "Unit: Miles" : "Unit: km";
        this.renderListings();
      });
    }

    if (openForm) {
      openForm.addEventListener("submit", (event) => {
        event.preventDefault();
        void this.handleOpenBarSubmit();
      });
    }

    if (photoBtn && photoInput) {
      photoBtn.addEventListener("click", () => photoInput.click());
      photoInput.addEventListener("change", () => {
        const file = photoInput.files?.[0];
        if (file) void this.handlePhotoUpload(file);
        photoInput.value = "";
      });
    }

    if (demoChip1) demoChip1.addEventListener("click", () => void this.runDemoScenario("awd-budget"));
    if (demoChip2) demoChip2.addEventListener("click", () => void this.runDemoScenario("crv-trap"));
    if (demoChip3) demoChip3.addEventListener("click", () => void this.runDemoScenario("audit-node-peer"));
    if (clearShortlistBtn) clearShortlistBtn.addEventListener("click", () => this.manageShortlist({ action: "clear" }));
    if (clearHistoryBtn) clearHistoryBtn.addEventListener("click", () => this.clearQueryHistory());
  }

  el(id) {
    try {
      return document.getElementById(id);
    } catch {
      return null;
    }
  }

  catalogIds() {
    return this.listings.map((item) => item.id);
  }

  getState() {
    const filtered = this.searchListings({ ...this.activeFilters, limit: 10 });
    const auditLink = this.el("audit-node-link");
    const bodyStyleCounts = {};
    let minPrice = Infinity;
    let maxPrice = 0;
    for (const item of this.listings) {
      const style = item.bodyStyle || "SUV";
      bodyStyleCounts[style] = (bodyStyleCounts[style] || 0) + 1;
      if (item.askingPrice < minPrice) minPrice = item.askingPrice;
      if (item.askingPrice > maxPrice) maxPrice = item.askingPrice;
    }
    return {
      catalogVersion: SHOWCASE_META.catalogVersion,
      totalListings: this.listings.length,
      matchingListings: filtered.totalMatches,
      bodyStyleCounts,
      makes: Array.from(new Set(this.listings.map((l) => l.claimed.make))).sort(),
      priceRangeUsd: { min: minPrice, max: maxPrice },
      listingsPreview: filtered.results,
      note: "Use website_search_listings to filter and retrieve up to 20 matches across all 60+ vehicles.",
      activeFilters: { ...this.activeFilters },
      shortlistIds: [...this.shortlistIds],
      shortlistVersion: this.shortlistVersion,
      cachedAuditVins: Array.from(this.auditCache.keys()),
      partnerNodes: [
        {
          name: "CarProof NHTSA Audit Node",
          pageUrl: auditLink?.getAttribute("href") || ORIGINS.auditNodePageUrl,
          networkUrl: ORIGINS.auditNodeNetworkUrl,
        },
      ],
      publicDataSources: SHOWCASE_META.publicDataSources,
      unsupportedCapabilities: SHOWCASE_META.unsupportedCapabilities,
    };
  }

  searchListings(criteria = {}) {
    return NhtsaAuditor.searchListings(this.listings, criteria, this.auditCache);
  }

  getCachedAudit(vinOrId = "") {
    const raw = String(vinOrId || "").trim();
    const byId = this.listings.find((l) => l.id === raw);
    const vin = (byId ? byId.vin : raw).toUpperCase();
    if (!vin) {
      return { ok: false, reason: "Provide a VIN or showcase listingId.", field: "vin" };
    }
    const cached = this.auditCache.get(vin);
    if (!cached) {
      return { ok: false, reason: `No cached local audit found for ${vin}. Ask CarProof NHTSA Audit Node to verify it live.` };
    }
    return { ...cached, fromOfflineCache: true };
  }

  /**
   * Direct NHTSA audit used by manual UI buttons & offline cache fallback (no LLM needed).
   */
  async auditVinLive(params = {}, updateUi = false) {
    const rawVin = String(params.vin || "").trim().toUpperCase();
    const listing = params.listingId
      ? this.listings.find((item) => item.id === params.listingId)
      : this.listings.find((item) => item.vin === rawVin);
    const targetVin = rawVin || listing?.vin || "";

    const report = await NhtsaAuditor.auditVinLive(
      params,
      this.listings,
      (stage, target, detail) => this.recordTrace(stage, target, detail)
    );

    if (!report.ok) {
      // Offline / Wi-Fi cutoff fallback when a cached audit exists for this VIN
      if (targetVin && this.auditCache.has(targetVin) && /Could not reach|HTTP/.test(report.reason || "")) {
        const cached = { ...this.auditCache.get(targetVin), fromOfflineCache: true };
        if (updateUi) {
          this.latestAudit = cached;
          this.renderAuditDrawer();
          this.renderTraceLog();
        }
        return cached;
      }
      return report;
    }

    if (updateUi) {
      this.auditCache.set(report.vin, report);
      this.latestAudit = report;
      this.persistToStorage();
      this.renderListings();
      this.renderAuditDrawer();
      this.renderTraceLog();
    }

    return report;
  }

  async inspectPeerAgent(url, updateUi = false) {
    let targetUrl;
    try {
      targetUrl = DynamicPeerResolver.parseTarget(url);
    } catch (err) {
      return { ok: false, reason: err.message, field: "url" };
    }

    this.recordTrace("Dynamic Peer Resolver", targetUrl.manifestUrl, `Inspecting manifest on ${targetUrl.origin}`);
    const report = await DynamicPeerResolver.inspect(url);

    if (!report.ok) {
      const failure = { ok: false, reason: report.error, field: "url", origin: report.origin };
      if (updateUi) {
        this.latestPeerInspection = failure;
        this.persistToStorage();
        this.renderPeerPanel();
        this.renderTraceLog();
      }
      return failure;
    }

    if (updateUi) {
      this.latestPeerInspection = report;
      this.persistToStorage();
      this.renderPeerPanel();
      this.renderTraceLog();
    }
    return report;
  }

  manageShortlist(params = {}) {
    const action = params.action;
    if (action !== "add" && action !== "remove" && action !== "clear") {
      return { ok: false, reason: 'action must be "add", "remove", or "clear".', field: "action" };
    }

    if (action === "clear") {
      this.shortlistIds = [];
      this.shortlistVersion += 1;
      this.persistToStorage();
      this.renderShortlist();
      this.renderListings();
      return { ok: true, shortlistIds: [], shortlistVersion: this.shortlistVersion };
    }

    const listingId = String(params.listingId || "").trim();
    if (!this.listings.some((item) => item.id === listingId)) {
      return { ok: false, reason: `Unknown listingId "${listingId}".`, field: "listingId" };
    }

    if (action === "add" && !this.shortlistIds.includes(listingId)) {
      this.shortlistIds = [...this.shortlistIds, listingId];
      this.shortlistVersion += 1;
    } else if (action === "remove" && this.shortlistIds.includes(listingId)) {
      this.shortlistIds = this.shortlistIds.filter((id) => id !== listingId);
      this.shortlistVersion += 1;
    }

    this.persistToStorage();
    this.renderShortlist();
    this.renderListings();
    return { ok: true, shortlistIds: [...this.shortlistIds], shortlistVersion: this.shortlistVersion };
  }

  appendQueryHistory(query, reply, provenance = null) {
    const entry = {
      at: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      query: String(query || "").slice(0, 200),
      reply: String(reply || "").slice(0, 500),
      provenanceStatus: provenance?.status || "UNKNOWN",
    };
    this.queryHistory = [entry, ...this.queryHistory].slice(0, 15);
    this.persistToStorage();
    this.renderQueryHistory();
  }

  clearQueryHistory() {
    this.queryHistory = [];
    this.persistToStorage();
    this.renderQueryHistory();
  }

  recordTrace(stage, target, detail) {
    this.traceLog = [{ at: new Date().toISOString().slice(11, 19), stage, target, detail }, ...this.traceLog].slice(0, 18);
  }

  applyFiltersFromUi() {
    const maxPriceVal = this.el("filter-max-price")?.value || "";
    const driveVal = this.el("filter-drivetrain")?.value || "";
    const bodyVal = this.el("filter-body-style")?.value || "";
    const makeVal = this.el("filter-make")?.value || "";
    this.activeFilters = {
      ...this.activeFilters,
      maxPrice: maxPriceVal ? Number(maxPriceVal) : null,
      drivetrain: driveVal,
      bodyStyle: bodyVal,
      make: makeVal,
    };
    this.renderListings();
  }

  resetFiltersFromUi() {
    const maxPriceEl = this.el("filter-max-price");
    const driveEl = this.el("filter-drivetrain");
    const bodyEl = this.el("filter-body-style");
    const makeEl = this.el("filter-make");
    if (maxPriceEl) maxPriceEl.value = "";
    if (driveEl) driveEl.value = "";
    if (bodyEl) bodyEl.value = "";
    if (makeEl) makeEl.value = "";
    this.activeFilters = { maxPrice: null, drivetrain: "", bodyStyle: "", make: "", maxMileage: null, query: "" };
    this.renderListings();
  }

  async handlePhotoUpload(file) {
    const feedback = this.el("open-input-feedback");
    const input = this.el("open-input");
    if (feedback) feedback.textContent = `Scanning "${file.name}" for a VIN barcode...`;

    const scan = await VinScanner.scanImageFile(file);
    if (!scan.ok) {
      if (feedback) feedback.textContent = scan.reason;
      return;
    }

    if (input) input.value = scan.vin;
    if (feedback) feedback.textContent = `Detected VIN ${scan.vin} (${scan.format}). Running live NHTSA audit...`;
    const result = await this.auditVinLive({ vin: scan.vin }, true);
    if (feedback) {
      feedback.textContent = result.ok
        ? `Audit complete: ${result.decoded.year} ${result.decoded.make} ${result.decoded.model} — ${result.claimDiff.verdict}.`
        : result.reason;
    }
  }

  async handleOpenBarSubmit() {
    const input = this.el("open-input");
    const feedback = this.el("open-input-feedback");
    const raw = String(input?.value || "").trim();
    if (!raw) {
      if (feedback) feedback.textContent = "Paste a 17-character VIN, raw listing text, or an agentic website URL.";
      return;
    }

    if (/^https?:\/\//i.test(raw) || /\.[a-z]{2,}(\/|$)/i.test(raw)) {
      if (feedback) feedback.textContent = `Inspecting agentic manifest at ${raw}...`;
      const result = await this.inspectPeerAgent(raw, true);
      if (feedback) {
        feedback.textContent = result.ok
          ? `Connected: ${result.brand} (${result.primaryNetwork?.agents?.length || 0} agent(s), ${result.actions?.agentTools?.length || 0} tools).`
          : result.reason;
      }
      return;
    }

    const extracted = VinScanner.extractFromText(raw);
    if (extracted.found && extracted.vin) {
      const claimed = this.parseQuickListingClaims(raw);
      if (feedback) feedback.textContent = `Running live NHTSA VIN, Recall & Complaint audit for ${extracted.vin}...`;
      const result = await this.auditVinLive({ vin: extracted.vin, claimed }, true);
      if (feedback) {
        feedback.textContent = result.ok
          ? `Audit complete: ${result.decoded.year} ${result.decoded.make} ${result.decoded.model} — ${result.claimDiff.verdict}${result.fromOfflineCache ? " (offline cache)" : ""}.`
          : result.reason;
      }
      return;
    }

    this.activeFilters = { ...this.activeFilters, query: raw };
    this.renderListings();
    if (feedback) feedback.textContent = `Filtered showcase for "${raw}".`;
  }

  parseQuickListingClaims(text) {
    const claims = {};
    if (/\bawd\b|all[- ]wheel/i.test(text)) claims.drivetrain = "AWD";
    else if (/\b4wd\b|4x4/i.test(text)) claims.drivetrain = "4WD";
    else if (/\bfwd\b|front[- ]wheel|4x2/i.test(text)) claims.drivetrain = "FWD";
    const yearMatch = text.match(/\b(199\d|20[0-2]\d)\b/);
    if (yearMatch) claims.year = Number(yearMatch[1]);
    return claims;
  }

  async runDemoScenario(scenario) {
    const feedback = this.el("open-input-feedback");
    if (scenario === "awd-budget") {
      const maxPriceEl = this.el("filter-max-price");
      const driveEl = this.el("filter-drivetrain");
      if (maxPriceEl) maxPriceEl.value = "22000";
      if (driveEl) driveEl.value = "AWD";
      this.applyFiltersFromUi();
      if (feedback) feedback.textContent = "Auditing top AWD listings under $22,000 live against NHTSA...";
      await this.auditVinLive({ listingId: "car-crv-2018-trap" }, true);
      await this.auditVinLive({ listingId: "car-cx5-2019" }, true);
      if (feedback) feedback.textContent = "Audited 2018 CR-V (mismatch caught!) and 2019 Mazda CX-5 (clean winner).";
    } else if (scenario === "crv-trap") {
      if (feedback) feedback.textContent = "Auditing 2018 Honda CR-V (VIN 2HKRW1H50JH000001) live...";
      await this.auditVinLive({ listingId: "car-crv-2018-trap" }, true);
      if (feedback) feedback.textContent = "Audit complete: AWD Touring claim flagged as FWD EX + NHTSA recalls/complaints.";
    } else if (scenario === "audit-node-peer") {
      if (feedback) feedback.textContent = `Inspecting partner Audit Node at ${ORIGINS.auditNodeNetworkUrl}...`;
      const res = await this.inspectPeerAgent(ORIGINS.auditNodeNetworkUrl, true);
      if (feedback) {
        feedback.textContent = res.ok
          ? `Partner node online: ${res.brand} (${res.actions.agentTools.join(", ")}).`
          : res.reason;
      }
    }
  }

  renderListings() {
    const grid = this.el("showcase-grid");
    const countEl = this.el("showcase-count");
    if (!grid) return;

    const search = this.searchListings({ ...this.activeFilters, limit: 200 });
    const items = search.ok ? search.results : [];
    if (countEl) countEl.textContent = `${items.length} of ${this.listings.length} vehicles`;

    const cards = items.map((item) => {
      const card = document.createElement("article");
      card.className = "car-card";
      if (item.imageUrl) {
        const img = document.createElement("img");
        img.className = "car-photo";
        img.src = item.imageUrl;
        img.alt = `${item.claimed.year} ${item.claimed.make} ${item.claimed.model}`;
        img.loading = "lazy";
        img.addEventListener("error", () => {
          img.hidden = true;
        });
        card.append(img);
      }
      const cached = this.auditCache.get(item.vin);
      const verdict = cached?.claimDiff?.verdict || "UNAUDITED";
      const badge = document.createElement("span");
      badge.className = `verdict-badge verdict-${verdict.toLowerCase()}`;
      badge.textContent =
        verdict === "VERIFIED_CLEAN"
          ? "NHTSA Verified Clean"
          : verdict === "CLAIM_MISMATCH"
            ? `Claim Mismatch (${cached.claimDiff.mismatchCount})`
            : verdict === "CAUTION_TELEMETRY"
              ? "Telemetry Caution"
              : "Awaiting Live VIN Audit";

      const title = document.createElement("h3");
      title.textContent = item.sellerHeadline;
      const distText =
        this.distanceUnit === "km"
          ? `${FORMAT_INT.format(item.mileageKm)} km`
          : `${FORMAT_INT.format(item.mileage)} mi`;
      const meta = document.createElement("p");
      meta.className = "car-meta";
      meta.textContent = `${item.askingPriceFormatted} · ${distText} · ${item.bodyStyle} · ${item.city}`;
      const vinLine = document.createElement("p");
      vinLine.className = "car-vin";
      vinLine.textContent = `VIN: ${item.vin} · Claimed: ${item.claimed.drivetrain} · ${item.claimed.trim}`;
      const fullListing = this.listings.find((l) => l.id === item.id);
      const notes = document.createElement("p");
      notes.className = "car-notes";
      notes.textContent = fullListing?.sellerNotes || "";

      const actionsRow = document.createElement("div");
      actionsRow.className = "car-actions";
      const auditBtn = document.createElement("button");
      auditBtn.type = "button";
      auditBtn.className = "btn-primary";
      auditBtn.textContent = cached ? "Re-run Live Audit" : "Audit VIN Live";
      auditBtn.addEventListener("click", () => {
        auditBtn.disabled = true;
        auditBtn.textContent = "Querying NHTSA...";
        void this.auditVinLive({ listingId: item.id }, true).finally(() => {
          auditBtn.disabled = false;
        });
      });

      const inShortlist = this.shortlistIds.includes(item.id);
      const shortBtn = document.createElement("button");
      shortBtn.type = "button";
      shortBtn.className = inShortlist ? "btn-secondary active" : "btn-secondary";
      shortBtn.textContent = inShortlist ? "Shortlisted ✓" : "Shortlist";
      shortBtn.addEventListener("click", () => {
        this.manageShortlist({ action: inShortlist ? "remove" : "add", listingId: item.id });
      });

      actionsRow.append(auditBtn, shortBtn);
      card.append(badge, title, meta, vinLine, notes, actionsRow);
      return card;
    });

    if (!cards.length) {
      const empty = document.createElement("p");
      empty.className = "empty-state";
      empty.textContent = "No showcase vehicles match these filters.";
      grid.replaceChildren(empty);
      return;
    }
    grid.replaceChildren(...cards);
  }

  renderShortlist() {
    const listEl = this.el("shortlist-list");
    const countEl = this.el("shortlist-count");
    if (countEl) countEl.textContent = `${this.shortlistIds.length} saved (v${this.shortlistVersion})`;
    if (!listEl) return;

    if (!this.shortlistIds.length) {
      const li = document.createElement("li");
      li.className = "empty-shortlist";
      li.textContent = "No vehicles shortlisted yet.";
      listEl.replaceChildren(li);
      return;
    }

    const items = this.shortlistIds.map((id) => {
      const car = this.listings.find((l) => l.id === id);
      const li = document.createElement("li");
      li.className = "shortlist-item";
      const label = document.createElement("span");
      label.textContent = car ? `${car.claimed.year} ${car.claimed.make} ${car.claimed.model} (${FORMAT_CURRENCY.format(car.askingPrice)})` : id;
      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "btn-link";
      removeBtn.textContent = "Remove";
      removeBtn.addEventListener("click", () => this.manageShortlist({ action: "remove", listingId: id }));
      li.append(label, removeBtn);
      return li;
    });
    listEl.replaceChildren(...items);
  }

  renderAuditDrawer() {
    const body = this.el("audit-drawer-body");
    if (!body) return;
    if (!this.latestAudit) {
      const p = document.createElement("p");
      p.className = "muted";
      p.textContent = "Click 'Audit VIN Live', upload a VIN barcode image, or ask the cross-origin assistant below.";
      body.replaceChildren(p);
      return;
    }

    const r = this.latestAudit;
    const header = document.createElement("div");
    const h3 = document.createElement("h3");
    h3.textContent = `${r.decoded.year} ${r.decoded.make} ${r.decoded.model} (${r.vin})${r.fromOfflineCache ? " [Offline Cache]" : ""}`;
    const verdict = document.createElement("span");
    verdict.className = `verdict-badge verdict-${r.claimDiff.verdict.toLowerCase()}`;
    verdict.textContent = `${r.claimDiff.verdict} · ${r.recallSummary.totalRecalls} Recalls · ${FORMAT_INT.format(r.complaintSummary.totalComplaints)} Complaints`;
    header.append(h3, verdict);

    const diffList = document.createElement("ul");
    diffList.className = "diff-list";
    for (const f of r.claimDiff.fields) {
      const li = document.createElement("li");
      li.className = `diff-row diff-${f.status}`;
      li.textContent = `[${f.status.toUpperCase()}] ${f.label}: ${f.detail}`;
      diffList.append(li);
    }

    const alertsBox = document.createElement("div");
    for (const a of r.claimDiff.alerts) {
      const p = document.createElement("p");
      p.className = "alert-line";
      p.textContent = a;
      alertsBox.append(p);
    }

    const telemetry = document.createElement("p");
    telemetry.className = "telemetry-line";
    const topComp = r.complaintSummary.topComponents.slice(0, 3).map((c) => `${c.component} (${c.count})`).join(", ");
    telemetry.textContent = `NHTSA Recalls: ${r.recallSummary.totalRecalls} (${r.recallSummary.otaCount} OTA) · Top Complaints: ${topComp || "None"}`;

    const safetyLine = document.createElement("p");
    safetyLine.className = "telemetry-line";
    safetyLine.textContent = r.safetyRatings
      ? `NHTSA 5-Star Safety: Overall ${r.safetyRatings.overallRating}/5 · Front ${r.safetyRatings.frontCrashRating}/5 · Side ${r.safetyRatings.sideCrashRating}/5 · Rollover ${r.safetyRatings.rolloverRating}/5`
      : "NHTSA 5-Star Safety: Not rated for this exact model/year.";

    const fuelLine = document.createElement("p");
    fuelLine.className = "telemetry-line";
    fuelLine.textContent = r.fuelEconomy
      ? `EPA Fuel Economy (${r.fuelEconomy.epaModel}): ${r.fuelEconomy.combinedMpg} combined MPG (${r.fuelEconomy.cityMpg} city / ${r.fuelEconomy.highwayMpg} hwy) · Est. ${FORMAT_CURRENCY.format(r.fuelEconomy.annualFuelCostUsd)}/yr · ${Math.round(r.fuelEconomy.co2GramsPerMile)} g CO2/mi`
      : "EPA Fuel Economy: No FuelEconomy.gov record matched.";

    body.replaceChildren(header, diffList, alertsBox, telemetry, safetyLine, fuelLine);
  }

  renderPeerPanel() {
    const body = this.el("peer-panel-body");
    if (!body) return;
    if (!this.latestPeerInspection) {
      const p = document.createElement("p");
      p.className = "muted";
      p.textContent = `Linked partner: ${ORIGINS.auditNodeNetworkUrl}. Click 'Inspect Audit Node' or paste any agentic URL above.`;
      body.replaceChildren(p);
      return;
    }

    const p = this.latestPeerInspection;
    if (!p.ok) {
      const err = document.createElement("p");
      err.className = "alert-line";
      err.textContent = `Peer check failed: ${p.reason}`;
      body.replaceChildren(err);
      return;
    }

    const summary = document.createElement("p");
    summary.textContent = `${p.brand} · Network: ${p.primaryNetwork?.name || "N/A"} · Front Agent: ${p.primaryNetwork?.frontMan || "N/A"} · CORS: ${p.corsHeaderObserved || "same-origin"} · Bridge: ${p.actions?.bridgePath || "none"}`;
    const tools = document.createElement("p");
    tools.className = "telemetry-line";
    tools.textContent = `Declared Tools: ${(p.actions?.agentTools || []).join(", ") || "None"}`;
    body.replaceChildren(summary, tools);
  }

  renderTraceLog() {
    const list = this.el("trace-log");
    if (!list) return;
    if (!this.traceLog.length) {
      const li = document.createElement("li");
      li.className = "muted";
      li.textContent = "No live network calls recorded yet.";
      list.replaceChildren(li);
      return;
    }
    list.replaceChildren(
      ...this.traceLog.map((entry) => {
        const li = document.createElement("li");
        li.textContent = `[${entry.at}] ${entry.stage}: ${entry.detail} (${entry.target})`;
        return li;
      })
    );
  }

  renderQueryHistory() {
    const list = this.el("history-list");
    if (!list) return;
    if (!this.queryHistory.length) {
      const li = document.createElement("li");
      li.className = "muted";
      li.textContent = "Saved locally in this browser for offline/Wi-Fi recovery.";
      list.replaceChildren(li);
      return;
    }
    list.replaceChildren(
      ...this.queryHistory.map((item) => {
        const li = document.createElement("li");
        li.className = "history-item";
        li.textContent = `[${item.at}] [${item.provenanceStatus}] Q: ${item.query} → ${item.reply}`;
        return li;
      })
    );
  }
}

export class App {
  static page = new CarProofConciergePage();
}

if (typeof document !== "undefined" && typeof window !== "undefined") {
  App.page.init();
}

