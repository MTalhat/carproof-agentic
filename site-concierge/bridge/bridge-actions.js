// Public read-only showcase actions shared with external Open Agentic Web sites.
import { SHOWCASE_LISTINGS, SHOWCASE_META } from "../data/showcase.js";
import { NhtsaAuditor } from "../lib/nhtsa-auditor.js";

class ConciergeBridgeActions {
  static EVERY_SITE = ["*"];

  static registerActions(actions) {
    actions.register({
      name: "get_showcase_state",
      description: "Read public showcase vehicle catalog summary, preview listings, and capabilities.",
      effect: "read",
      availability: "bridge",
      callerOrigins: ConciergeBridgeActions.EVERY_SITE,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => ({
        catalogVersion: SHOWCASE_META.catalogVersion,
        totalListings: SHOWCASE_LISTINGS.length,
        listingsPreview: NhtsaAuditor.searchListings(SHOWCASE_LISTINGS, { limit: 12 }).results,
        publicDataSources: SHOWCASE_META.publicDataSources,
        unsupportedCapabilities: SHOWCASE_META.unsupportedCapabilities,
      }),
    });

    actions.register({
      name: "search_listings",
      description: "Filter public showcase vehicle listings by body style, budget, drivetrain, make, mileage, or keyword.",
      effect: "read",
      availability: "bridge",
      callerOrigins: ConciergeBridgeActions.EVERY_SITE,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          bodyStyle: { type: "string", enum: ["SUV", "Sedan", "Coupe", "Truck", "Hatchback"] },
          maxPrice: { type: "integer", minimum: 1000, maximum: 200000 },
          drivetrain: { type: "string", enum: ["AWD", "4WD", "FWD", "RWD"] },
          make: { type: "string", maxLength: 40 },
          fuelType: { type: "string", enum: ["Gasoline", "Electric", "Hybrid"] },
          minYear: { type: "integer", minimum: 1990, maximum: 2030 },
          maxMileage: { type: "integer", minimum: 1000, maximum: 500000 },
          query: { type: "string", maxLength: 80 },
          limit: { type: "integer", minimum: 1, maximum: 25 },
        },
      },
      execute: (args) => NhtsaAuditor.searchListings(SHOWCASE_LISTINGS, args),
    });
  }
}

export const registerActions = ConciergeBridgeActions.registerActions;

