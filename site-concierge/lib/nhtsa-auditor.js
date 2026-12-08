/**
 * Pure NHTSA (vPIC, Recalls, Complaints, 5-Star SafetyRatings) + EPA FuelEconomy.gov
 * live client and listing filter. Zero DOM access.
 */

import { ClaimDiffEngine } from "./claim-diff.js";

const asArray = (val) => (Array.isArray(val) ? val : val ? [val] : []);

export class NhtsaAuditor {
  static searchListings(listings, criteria = {}, auditCache = null) {
    const maxPrice = criteria.maxPrice ? Number(criteria.maxPrice) : null;
    const maxMileage = criteria.maxMileage ? Number(criteria.maxMileage) : null;
    const minYear = criteria.minYear ? Number(criteria.minYear) : null;
    const driveFilter = criteria.drivetrain ? ClaimDiffEngine.normalizeDrivetrain(criteria.drivetrain) : "";
    const makeFilter = String(criteria.make || "").trim().toLowerCase();
    const bodyFilter = String(criteria.bodyStyle || "").trim().toLowerCase();
    const fuelFilter = criteria.fuelType ? ClaimDiffEngine.normalizeFuel(criteria.fuelType).toLowerCase() : "";
    const queryFilter = String(criteria.query || "").trim().toLowerCase();
    const limit = criteria.limit ? Math.max(1, Math.min(200, Number(criteria.limit))) : 12;

    if (maxPrice !== null && (!Number.isFinite(maxPrice) || maxPrice <= 0)) {
      return { ok: false, reason: "maxPrice must be a positive number.", field: "maxPrice" };
    }
    if (maxMileage !== null && (!Number.isFinite(maxMileage) || maxMileage <= 0)) {
      return { ok: false, reason: "maxMileage must be a positive number.", field: "maxMileage" };
    }
    if (minYear !== null && (!Number.isFinite(minYear) || minYear < 1980)) {
      return { ok: false, reason: "minYear must be >= 1980.", field: "minYear" };
    }

    const fmt = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: 0,
    });

    const allMatches = listings
      .filter((item) => {
        if (maxPrice !== null && item.askingPrice > maxPrice) return false;
        if (maxMileage !== null && item.mileage > maxMileage) return false;
        if (minYear !== null && Number(item.claimed.year) < minYear) return false;
        if (driveFilter && ClaimDiffEngine.normalizeDrivetrain(item.claimed.drivetrain) !== driveFilter) {
          return false;
        }
        if (makeFilter && item.claimed.make.toLowerCase() !== makeFilter) return false;
        if (bodyFilter && String(item.bodyStyle || "").toLowerCase() !== bodyFilter) return false;
        if (fuelFilter && ClaimDiffEngine.normalizeFuel(item.claimed.fuelType).toLowerCase() !== fuelFilter) {
          return false;
        }
        if (queryFilter) {
          const haystack = `${item.vin} ${item.bodyStyle || ""} ${item.sellerHeadline} ${item.sellerNotes} ${item.claimed.make} ${item.claimed.model} ${item.claimed.trim} ${item.city}`.toLowerCase();
          if (!haystack.includes(queryFilter)) return false;
        }
        return true;
      })
      .sort((a, b) => a.askingPrice - b.askingPrice);

    const results = allMatches.slice(0, limit).map((item) => ({
      id: item.id,
      vin: item.vin,
      bodyStyle: item.bodyStyle || "SUV",
      askingPrice: item.askingPrice,
      askingPriceFormatted: fmt.format(item.askingPrice),
      mileage: item.mileage,
      mileageKm: Math.round(item.mileage * 1.60934),
      city: item.city,
      imageUrl: item.imageUrl || "",
      sellerHeadline: item.sellerHeadline,
      claimed: { ...item.claimed },
      cachedAuditVerdict: auditCache?.get(item.vin)?.claimDiff?.verdict || null,
    }));

    return {
      ok: true,
      count: results.length,
      totalMatches: allMatches.length,
      truncated: allMatches.length > results.length,
      results,
    };
  }

  /**
   * Fetch NHTSA 5-Star NCAP crash-test ratings for decoded Year/Make/Model.
   */
  static async fetchSafetyRatings(decoded, onTrace = null, fetchImpl = fetch) {
    const listUrl = `https://api.nhtsa.gov/SafetyRatings/modelyear/${encodeURIComponent(decoded.year)}/make/${encodeURIComponent(decoded.make)}/model/${encodeURIComponent(decoded.model)}?format=json`;
    onTrace?.("NHTSA SafetyRatings", listUrl, `Querying 5-star ratings for ${decoded.year} ${decoded.make} ${decoded.model}`);
    try {
      const listResp = await fetchImpl(listUrl);
      if (!listResp.ok) return null;
      const listJson = await listResp.json();
      const variants = asArray(listJson?.Results);
      if (!variants.length) return null;

      const normDrive = ClaimDiffEngine.normalizeDrivetrain(decoded.drivetrain);
      const match =
        variants.find((v) => {
          const desc = String(v.VehicleDescription || "");
          if (normDrive === "AWD/4WD") return /\b(AWD|4WD|4x4)\b/i.test(desc);
          if (normDrive === "FWD/2WD") return /\b(FWD|2WD|4x2)\b/i.test(desc);
          if (normDrive === "RWD") return /\b(RWD)\b/i.test(desc);
          return false;
        }) || variants[0];

      const detailUrl = `https://api.nhtsa.gov/SafetyRatings/VehicleId/${encodeURIComponent(match.VehicleId)}?format=json`;
      const detailResp = await fetchImpl(detailUrl);
      if (!detailResp.ok) return null;
      const detailJson = await detailResp.json();
      const row = detailJson?.Results?.[0];
      if (!row) return null;

      return {
        vehicleId: match.VehicleId,
        description: row.VehicleDescription || match.VehicleDescription || "",
        overallRating: row.OverallRating || "Not Rated",
        frontCrashRating: row.OverallFrontCrashRating || "Not Rated",
        sideCrashRating: row.OverallSideCrashRating || "Not Rated",
        rolloverRating: row.RolloverRating || "Not Rated",
        electronicStabilityControl: row.NHTSAElectronicStabilityControl || "",
        forwardCollisionWarning: row.NHTSAForwardCollisionWarning || "",
        laneDepartureWarning: row.NHTSALaneDepartureWarning || "",
        sourceUrl: detailUrl,
      };
    } catch {
      return null;
    }
  }

  /**
   * Fetch EPA FuelEconomy.gov MPG, annual fuel cost, and CO2 telemetry.
   */
  static async fetchFuelEconomy(decoded, onTrace = null, fetchImpl = fetch) {
    const hdr = { Accept: "application/json" };
    const modelMenuUrl = `https://www.fueleconomy.gov/ws/rest/vehicle/menu/model?year=${encodeURIComponent(decoded.year)}&make=${encodeURIComponent(decoded.make)}`;
    onTrace?.("FuelEconomy.gov", modelMenuUrl, `Querying EPA MPG & fuel cost for ${decoded.year} ${decoded.make} ${decoded.model}`);
    try {
      const menuResp = await fetchImpl(modelMenuUrl, { headers: hdr });
      if (!menuResp.ok) return null;
      const menuJson = await menuResp.json();
      const models = asArray(menuJson?.menuItem);
      if (!models.length) return null;

      const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
      const baseModel = decoded.model.toLowerCase();
      const rawNorm = norm(decoded.model);
      const makeNorm = norm(decoded.make);
      const shortNorm = makeNorm && rawNorm.startsWith(makeNorm) ? rawNorm.slice(makeNorm.length) : "";
      const shortRe = shortNorm ? new RegExp(`^${shortNorm}(?:\\b|\\s|$)`) : null;
      const candidates = models.filter((m) => {
        const rawVal = String(m.value || "").toLowerCase().trim();
        const valNorm = norm(rawVal);
        return rawVal.includes(baseModel) || (rawNorm && valNorm.includes(rawNorm)) || (shortRe && shortRe.test(rawVal));
      });
      if (!candidates.length) return null;

      const normDrive = ClaimDiffEngine.normalizeDrivetrain(decoded.drivetrain);
      const isHatch = /hatch|liftback|5-door|5 door/i.test(String(decoded.bodyClass || ""));
      const driveMatch = (val) => {
        if (normDrive === "AWD/4WD") return /\b(4WD|AWD)\b/i.test(val);
        if (normDrive === "FWD/2WD" || normDrive === "RWD") return /\b(2WD|FWD|RWD)\b/i.test(val);
        return false;
      };
      const bestModel =
        (isHatch ? candidates.find((m) => driveMatch(String(m.value || "")) && /5-door|hatch/i.test(String(m.value || ""))) : null) ||
        candidates.find((m) => driveMatch(String(m.value || ""))) ||
        candidates[0];

      const optsUrl = `https://www.fueleconomy.gov/ws/rest/vehicle/menu/options?year=${encodeURIComponent(decoded.year)}&make=${encodeURIComponent(decoded.make)}&model=${encodeURIComponent(bestModel.value)}`;
      const optsResp = await fetchImpl(optsUrl, { headers: hdr });
      if (!optsResp.ok) return null;
      const optsJson = await optsResp.json();
      const options = asArray(optsJson?.menuItem);
      if (!options.length) return null;

      const bestOption =
        (decoded.displacementL
          ? options.find((o) => String(o.text || "").includes(`${decoded.displacementL}`))
          : null) || options[0];

      const vehUrl = `https://www.fueleconomy.gov/ws/rest/vehicle/${encodeURIComponent(bestOption.value)}`;
      const vehResp = await fetchImpl(vehUrl, { headers: hdr });
      if (!vehResp.ok) return null;
      const veh = await vehResp.json();
      if (!veh || !veh.id) return null;

      return {
        epaVehicleId: String(veh.id),
        epaModel: veh.model || bestModel.value,
        cityMpg: Number(veh.city08 || 0),
        highwayMpg: Number(veh.highway08 || 0),
        combinedMpg: Number(veh.comb08 || 0),
        annualFuelCostUsd: Number(veh.fuelCost08 || 0),
        fuelType: veh.fuelType1 || decoded.fuelType || "",
        co2GramsPerMile: Number(veh.co2TailpipeGpm || 0),
        sourceUrl: vehUrl,
      };
    } catch {
      return null;
    }
  }

  static async auditVinLive(params = {}, listings = [], onTrace = null, fetchImpl = fetch) {
    const rawVin = params.vin || "";
    const listing = params.listingId
      ? listings.find((item) => item.id === params.listingId)
      : listings.find((item) => item.vin === String(rawVin).trim().toUpperCase());

    const vinToCheck = rawVin || listing?.vin || "";
    const vinCheck = ClaimDiffEngine.validateVin(vinToCheck);
    if (!vinCheck.valid) {
      return { ok: false, reason: vinCheck.reason, field: "vin" };
    }

    const vin = vinCheck.normalized;
    const claimed = params.claimed || listing?.claimed || {};

    const vpicUrl = `https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/${encodeURIComponent(vin)}?format=json`;
    onTrace?.("NHTSA vPIC", vpicUrl, "Fetching factory VIN decode");

    let vpicResp;
    try {
      const r = await fetchImpl(vpicUrl);
      if (!r.ok) {
        return { ok: false, reason: `NHTSA vPIC returned HTTP ${r.status}.`, field: "vin" };
      }
      vpicResp = await r.json();
    } catch (err) {
      return { ok: false, reason: `Could not reach NHTSA vPIC: ${err.message}`, field: "vin" };
    }

    const vpicRow = vpicResp?.Results?.[0];
    if (!vpicRow || !vpicRow.Make || !vpicRow.Model || !vpicRow.ModelYear) {
      return {
        ok: false,
        reason: `NHTSA vPIC could not decode Make/Model/Year for ${vin} (${vpicRow?.ErrorText || "no match"}).`,
        field: "vin",
      };
    }

    const decoded = ClaimDiffEngine.extractVpicSummary(vpicRow);
    const recallsUrl = `https://api.nhtsa.gov/recalls/recallsByVehicle?make=${encodeURIComponent(decoded.make)}&model=${encodeURIComponent(decoded.model)}&modelYear=${encodeURIComponent(decoded.year)}`;
    const complaintsUrl = `https://api.nhtsa.gov/complaints/complaintsByVehicle?make=${encodeURIComponent(decoded.make)}&model=${encodeURIComponent(decoded.model)}&modelYear=${encodeURIComponent(decoded.year)}`;

    onTrace?.("NHTSA Recalls", recallsUrl, `Querying recalls for ${decoded.year} ${decoded.make} ${decoded.model}`);
    onTrace?.("NHTSA Complaints", complaintsUrl, `Querying owner complaints for ${decoded.year} ${decoded.make} ${decoded.model}`);

    const [recallsData, complaintsData, safetyRatings, fuelEconomy] = await Promise.all([
      fetchImpl(recallsUrl).then((r) => (r.ok ? r.json() : { results: [] })).catch(() => ({ results: [], fetchError: true })),
      fetchImpl(complaintsUrl).then((r) => (r.ok ? r.json() : { results: [] })).catch(() => ({ results: [], fetchError: true })),
      NhtsaAuditor.fetchSafetyRatings(decoded, onTrace, fetchImpl),
      NhtsaAuditor.fetchFuelEconomy(decoded, onTrace, fetchImpl),
    ]);

    const recallSummary = ClaimDiffEngine.summarizeRecalls(recallsData?.results || []);
    const complaintSummary = ClaimDiffEngine.aggregateComplaints(complaintsData?.results || []);
    const claimDiff = ClaimDiffEngine.diffVehicleClaims(claimed, decoded, recallSummary, complaintSummary);

    return {
      ok: true,
      vin,
      listingId: listing?.id || null,
      askingPrice: listing?.askingPrice ?? null,
      decoded,
      recallSummary,
      complaintSummary,
      safetyRatings,
      fuelEconomy,
      claimDiff,
      provenance: {
        auditedAt: new Date().toISOString(),
        sources: [
          vpicUrl,
          recallsUrl,
          complaintsUrl,
          safetyRatings?.sourceUrl,
          fuelEconomy?.sourceUrl,
        ].filter(Boolean),
        recallsDegraded: Boolean(recallsData?.fetchError),
        complaintsDegraded: Boolean(complaintsData?.fetchError),
      },
    };
  }

  /**
   * Compactly audit up to 5 VINs in a single call (under 64 KB action cap).
   */
  static async batchAuditVins(items, listings = [], onTrace = null, fetchImpl = fetch) {
    if (!Array.isArray(items) || items.length === 0) {
      return { ok: false, reason: "Provide at least 1 VIN item to audit.", field: "items" };
    }
    if (items.length > 5) {
      return { ok: false, reason: "Batch audit supports at most 5 VINs per request.", field: "items" };
    }

    const audits = await Promise.all(
      items.map(async (item) => {
        const full = await NhtsaAuditor.auditVinLive(item, listings, onTrace, fetchImpl);
        if (!full.ok) {
          return { ok: false, vin: item.vin || "", reason: full.reason };
        }
        return {
          ok: true,
          vin: full.vin,
          decoded: {
            year: full.decoded.year,
            make: full.decoded.make,
            model: full.decoded.model,
            trim: full.decoded.trim,
            drivetrain: full.decoded.drivetrain,
            displacementL: full.decoded.displacementL,
            fuelType: full.decoded.fuelType,
          },
          recallSummary: {
            totalRecalls: full.recallSummary.totalRecalls,
            otaCount: full.recallSummary.otaCount,
            hardwareRecallCount: full.recallSummary.hardwareRecallCount,
            parkItCount: full.recallSummary.parkItCount,
            topCampaigns: full.recallSummary.campaigns.slice(0, 3).map((c) => ({
              campaignNumber: c.campaignNumber,
              component: c.component,
              overTheAirUpdate: c.overTheAirUpdate,
            })),
          },
          complaintSummary: {
            totalComplaints: full.complaintSummary.totalComplaints,
            crashes: full.complaintSummary.crashes,
            fires: full.complaintSummary.fires,
            deaths: full.complaintSummary.deaths,
            topComponents: full.complaintSummary.topComponents.slice(0, 3),
          },
          safetyRatings: full.safetyRatings
            ? {
                overallRating: full.safetyRatings.overallRating,
                frontCrashRating: full.safetyRatings.frontCrashRating,
                sideCrashRating: full.safetyRatings.sideCrashRating,
                rolloverRating: full.safetyRatings.rolloverRating,
              }
            : null,
          fuelEconomy: full.fuelEconomy
            ? {
                epaModel: full.fuelEconomy.epaModel,
                cityMpg: full.fuelEconomy.cityMpg,
                highwayMpg: full.fuelEconomy.highwayMpg,
                combinedMpg: full.fuelEconomy.combinedMpg,
                annualFuelCostUsd: full.fuelEconomy.annualFuelCostUsd,
                co2GramsPerMile: full.fuelEconomy.co2GramsPerMile,
              }
            : null,
          claimDiff: full.claimDiff,
        };
      })
    );

    return {
      ok: true,
      count: audits.length,
      audits,
    };
  }
}
