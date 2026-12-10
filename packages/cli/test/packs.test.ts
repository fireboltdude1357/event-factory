// Every pack in packs/ must prove every level the way `pnpm pack:check` does,
// carry a counterexample of its own on every level, and replay identically.

import { existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { Effect, Result } from "effect";
import { describe, expect, it } from "vitest";
import { createSim, loadPack, type Pack, type Scenario } from "@event-factory/engine";
import { checkPack } from "../src/pack-check.js";

const packsDir = resolve(import.meta.dirname, "../../../packs");
const packNames = readdirSync(packsDir).filter((name) => existsSync(resolve(packsDir, name, "pack.ts")));
const packDirs = packNames.map((name) => resolve(packsDir, name));

it("finds the packs", () => expect(packNames).toContain("order-processing"));

const loadDir = async (dir: string): Promise<Pack> => {
  const mod: { readonly default: unknown } = await import(resolve(dir, "pack.ts"));
  return Effect.runSync(loadPack(mod.default));
};

/** Every telemetry record and every event record of one run. */
function replay(pack: Pack, scenario: Scenario, placements: Scenario["solution"]) {
  const sim = createSim(pack, scenario);
  for (const p of placements) {
    expect(Result.isSuccess(sim.apply({ kind: "place", at: p.at, facing: p.facing, build: p.build }))).toBe(true);
  }
  while (sim.status.kind === "running") sim.step();
  // Every minted event has an emitted or produced record.
  const events = sim.history.flatMap((t) => (t.tag === "emitted" || t.tag === "produced" ? [sim.log.get(t.event)] : []));
  expect(events).toHaveLength(sim.log.size);
  return { history: sim.history, events };
}

describe.each(packDirs.map((dir, i) => [packNames[i], dir] as const))("packs/%s", (_name, dir) => {
  it("passes pack:check", async () => {
    const result = await Effect.runPromise(checkPack({ packDir: dir, scenario: null, json: false }));
    expect(result.kind).toBe("checked");
    const failed = result.kind === "checked" ? result.verdicts.filter((v) => v.kind !== "ok").map((v) => `${v.scenario}: ${v.kind}`) : [];
    expect(failed).toEqual([]);
  });

  it("has a counterexample of its own on every level", async () => {
    const pack = await loadDir(dir);
    // Index 0 is the bare map that loadPack adds.
    const bare = pack.scenarios.filter((s) => s.counterexamples.length < 2).map((s) => s.id);
    expect(bare).toEqual([]);
  });

  it("replays every layout of every level to identical telemetry and events from the same seed", async () => {
    const pack = await loadDir(dir);
    for (const scenario of pack.scenarios) {
      for (const placements of [scenario.solution, ...scenario.counterexamples.map((c) => c.placements)]) {
        expect(replay(pack, scenario, placements)).toEqual(replay(pack, scenario, placements));
      }
    }
  });
});
