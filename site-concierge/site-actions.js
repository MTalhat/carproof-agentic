// Registers CarProof Buyer Concierge operations with the browser agent runtime.
// Note: live NHTSA VIN auditing is intentionally NOT a local agent tool here so
// the agent delegates cross-origin to CarProof NHTSA Audit Node via links.json.
import { App } from "./script.js";

let receiptRecorder = null;

export function setReceiptRecorder(fn) {
  receiptRecorder = fn;
}

function wrapAction(name, fn) {
  return async (args) => {
    const result = await fn(args);
    try {
      receiptRecorder?.(name, args, result);
    } catch {
      // Recorder errors must not break action execution.
    }
    return result;
  };
}

class ConciergeActions {
  static registerActions(actions) {
    actions.register({
      name: "get_showcase_state",
      description:
        "Read showcase listings, active filters, shortlist with version, cached offline audit VINs, partner node links, and unsupported capabilities. Call before answering about listings, partner links, or shortlist state, and again each turn.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: wrapAction("website_get_showcase_state", () => App.page.getState()),
    });

    actions.register({
      name: "search_listings",
      description:
        "Filter the 60+ showcase vehicle listings by body style, budget, drivetrain, make, fuel type, year, mileage, or keyword without modifying the page. Returns up to limit matches (default 12).",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          bodyStyle: { type: "string", enum: ["SUV", "Sedan", "Coupe", "Truck", "Hatchback"], description: "Vehicle body style." },
          maxPrice: { type: "integer", minimum: 1000, maximum: 200000, description: "Maximum price in USD." },
          drivetrain: { type: "string", enum: ["AWD", "4WD", "FWD", "RWD"], description: "Requested drivetrain." },
          make: { type: "string", maxLength: 40, description: "Vehicle make." },
          fuelType: { type: "string", enum: ["Gasoline", "Electric", "Hybrid"], description: "Fuel type." },
          minYear: { type: "integer", minimum: 1990, maximum: 2030, description: "Minimum model year." },
          maxMileage: { type: "integer", minimum: 1000, maximum: 500000, description: "Maximum odometer mileage." },
          query: { type: "string", maxLength: 80, description: "Keyword filter." },
          limit: { type: "integer", minimum: 1, maximum: 25, description: "Max results to return (default 12)." },
        },
      },
      execute: wrapAction("website_search_listings", (args) => App.page.searchListings(args)),
    });

    actions.register({
      name: "manage_shortlist",
      description:
        "Call only when the visitor asks to add, remove, or clear vehicles in the visible comparison shortlist.",
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["action"],
        properties: {
          action: { type: "string", enum: ["add", "remove", "clear"] },
          listingId: {
            type: "string",
            enum: App.page.catalogIds(),
            description: "Listing id from website_get_showcase_state (required for add/remove).",
          },
        },
      },
      execute: wrapAction("website_manage_shortlist", (args) => App.page.manageShortlist(args)),
    });

    actions.register({
      name: "inspect_peer_agent",
      description:
        "Inspect an external Open Agentic Web site's agent-manifest.json, .network.json, links.json, CORS headers, and bridge readiness.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["url"],
        properties: {
          url: { type: "string", minLength: 8, maxLength: 300, description: "Public http(s) URL of the peer site." },
        },
      },
      execute: wrapAction("website_inspect_peer_agent", (args) => App.page.inspectPeerAgent(args.url, false)),
    });

    actions.register({
      name: "get_cached_audit",
      description:
        "Read an offline cached NHTSA VIN audit stored locally in this browser if available.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["vinOrId"],
        properties: {
          vinOrId: { type: "string", minLength: 1, maxLength: 40, description: "17-character VIN or listingId." },
        },
      },
      execute: wrapAction("website_get_cached_audit", (args) => App.page.getCachedAudit(args.vinOrId)),
    });
  }
}

export const registerActions = ConciergeActions.registerActions;

