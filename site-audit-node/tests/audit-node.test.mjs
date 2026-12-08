import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { ActionRegistry } from "../runtime/actions.js";
import { AgentNetwork, validateNetwork } from "../runtime/kernel.js";
import { buildToolTable, runAgent } from "../runtime/runner.js";
import { TraceBus } from "../runtime/trace.js";
import { NhtsaAuditor } from "../lib/nhtsa-auditor.js";
import { StubDocument } from "./stub_document.mjs";
import { StubOption } from "./stub_option.mjs";
import { ScriptedModel } from "./scripted_model.mjs";

const NETWORK_NAME = "carproof_audit_node";
const BASE = "http://localhost:8081";
const CALL_BUDGET = 16000;

globalThis.document = StubDocument.fromHtml(
  await readFile(new URL("../index.html", import.meta.url), "utf8"),
  `${BASE}/`
);
globalThis.Option = StubOption;

const { registerActions } = await import("../site-actions.js");
const { registerActions: registerBridgeActions } = await import("../bridge/bridge-actions.js");
const { AssistantMount } = await import("../site.js");

function scope() {
  return { base: BASE, network: NETWORK_NAME };
}

async function loadNetwork() {
  const config = JSON.parse(await readFile(new URL(`../${NETWORK_NAME}.network.json`, import.meta.url), "utf8"));
  const manifest = JSON.parse(await readFile(new URL("../agent-manifest.json", import.meta.url), "utf8"));
  return { config, manifest, network: new AgentNetwork(config, NETWORK_NAME) };
}

test("audit-node network is valid, grounded, and matches manifest", async () => {
  const { config, manifest, network } = await loadNetwork();
  const validation = validateNetwork(network);
  assert.deepEqual(validation.errors, []);
  assert.deepEqual(manifest.networks[0].sample_queries, config.metadata.sample_queries);
  assert.equal(network.findFrontMan(), "vin_audit_specialist");
  assert.deepEqual(manifest.actions.agentTools, ["audit_vin_live", "batch_audit_vins"]);
});

test("audit-node local actions fit within CALL_BUDGET and bridge shares reads with '*'", async () => {
  const loaded = await loadNetwork();
  const localReg = new ActionRegistry();
  await registerActions({ register: localReg.register.bind(localReg, scope()) });
  const spec = loaded.network.getAgentSpec("vin_audit_specialist");
  const table = await buildToolTable(
    {
      network: loaded.network,
      manifest: loaded.manifest,
      actions: localReg,
      baseOrigin: BASE,
      displayOrigin: new URL(BASE).host,
      trace: new TraceBus(),
      isTop: true,
      frontMan: "vin_audit_specialist",
      history: [],
      llm: new ScriptedModel([]),
    },
    spec,
    [],
    null
  );
  const totalChars = spec.instructions.length + JSON.stringify(Array.from(table.toolByName.values())).length;
  assert.ok(totalChars <= CALL_BUDGET, `Budget exceeded: ${totalChars}`);

  const bridgeReg = new ActionRegistry();
  await registerBridgeActions({ register: bridgeReg.register.bind(bridgeReg, scope()) });
  const bridgeCatalog = bridgeReg.catalog(scope());
  assert.equal(bridgeCatalog.length, 2);
  for (const item of bridgeCatalog) {
    assert.equal(item.effect, "read");
    assert.equal(item.availability, "bridge");
    assert.deepEqual(bridgeReg.entries.get(item.ref).callerOrigins, ["*"]);
  }
});

test("batchAuditVins enforces <= 5 items and catches mismatch deterministically", async () => {
  const tooMany = await NhtsaAuditor.batchAuditVins(
    Array.from({ length: 6 }, () => ({ vin: "WA1FVAF13MD011794" }))
  );
  assert.equal(tooMany.ok, false);

  const mockFetch = async (url) => {
    if (url.includes("DecodeVinValues")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          Results: [
            {
              VIN: "2HKRW1H50JH000001",
              ErrorCode: "0",
              ModelYear: "2018",
              Make: "HONDA",
              Model: "CR-V",
              Trim: "EX",
              DriveType: "4x2",
              DisplacementL: "1.5",
              FuelTypePrimary: "Gasoline",
            },
          ],
        }),
      };
    }
    if (url.includes("SafetyRatings/modelyear")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ Results: [{ VehicleDescription: "2018 Honda CR-V SUV FWD", VehicleId: 12345 }] }),
      };
    }
    if (url.includes("SafetyRatings/VehicleId")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          Results: [{ OverallRating: "5", OverallFrontCrashRating: "5", OverallSideCrashRating: "5", RolloverRating: "4" }],
        }),
      };
    }
    if (url.includes("fueleconomy.gov/ws/rest/vehicle/menu/model")) {
      return { ok: true, status: 200, json: async () => ({ menuItem: [{ value: "CR-V 2WD" }, { value: "CR-V 4WD" }] }) };
    }
    if (url.includes("fueleconomy.gov/ws/rest/vehicle/menu/options")) {
      // Test single-object menuItem normalization from XML-to-JSON conversion
      return { ok: true, status: 200, json: async () => ({ menuItem: { text: "Auto, 1.5 L", value: "39999" } }) };
    }
    if (url.includes("fueleconomy.gov/ws/rest/vehicle/39999")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: "39999",
          model: "CR-V 2WD",
          city08: "28",
          highway08: "34",
          comb08: "30",
          fuelCost08: "1850",
          fuelType1: "Regular Gasoline",
          co2TailpipeGpm: "294",
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ results: [] }) };
  };

  const batch = await NhtsaAuditor.batchAuditVins(
    [{ vin: "2HKRW1H50JH000001", claimed: { drivetrain: "AWD", trim: "Touring" } }],
    [],
    null,
    mockFetch
  );
  assert.equal(batch.ok, true);
  assert.equal(batch.audits[0].claimDiff.verdict, "CLAIM_MISMATCH");
  assert.equal(batch.audits[0].safetyRatings.overallRating, "5");
  assert.equal(batch.audits[0].fuelEconomy.epaModel, "CR-V 2WD");
  assert.equal(batch.audits[0].fuelEconomy.combinedMpg, 30);
  assert.equal(batch.audits[0].fuelEconomy.annualFuelCostUsd, 1850);
});

test("vin_audit_specialist calls website_audit_vin_live via ScriptedModel", async () => {
  const loaded = await loadNetwork();
  const reg = new ActionRegistry();
  await registerActions({ register: reg.register.bind(reg, scope()) });
  const res = await runAgent(
    {
      network: loaded.network,
      manifest: loaded.manifest,
      actions: reg,
      baseOrigin: BASE,
      displayOrigin: new URL(BASE).host,
      trace: new TraceBus(),
      isTop: true,
      frontMan: "vin_audit_specialist",
      history: [],
      llm: new ScriptedModel([
        { tool: "website_audit_vin_live", arguments: { vin: "INVALID" } },
        { text: "Invalid VIN: must be 17 characters." },
      ]),
    },
    "vin_audit_specialist",
    "Audit VIN INVALID"
  );
  assert.match(res.text, /17 characters/);
  assert.ok(AssistantMount.GREETING.length > 20);
});

