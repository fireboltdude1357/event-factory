// The proof a level owes: its reference solution wins, and every
// counterexample, the bare map included, loses. `pack:check` runs it for each
// scenario of a pack, and the web editor runs it for one draft level.

import { Result } from "effect";
import type { PackIssue } from "./pack/load.js";
import type { Pack, Scenario } from "./pack/model.js";
import { runScenario, type RunReport } from "./sim/sim.js";
import type { Command } from "./sim/world.js";

export type ScenarioVerdict =
  | { readonly kind: "ok"; readonly scenario: string; readonly solution: RunReport; readonly counterexamples: readonly RunReport[] }
  | { readonly kind: "solutionLost"; readonly scenario: string; readonly report: RunReport }
  | {
      readonly kind: "counterexampleWon";
      readonly scenario: string;
      /** The first counterexample that won, as an index into `scenario.counterexamples` (0 is the bare map). */
      readonly index: number;
      readonly why: string;
      readonly report: RunReport;
      readonly solution: RunReport;
      readonly counterexamples: readonly RunReport[];
    };

const commandText = (command: Command): string =>
  command.kind === "place" ? `placing "${command.build.kind === "belt" ? "belt" : command.build.id}"` : `${command.kind} command`;

/**
 * loadPack validates every overlay, so the engine should accept every
 * placement. If it does not, the overlay at `path` is reported as a pack
 * error rather than crashing the check.
 */
function run(pack: Pack, scenario: Scenario, layout: RunReport["layout"], path: string): Result.Result<RunReport, PackIssue> {
  return Result.mapError(runScenario(pack, scenario, layout), ({ command, reason }) => ({
    path: `${path}.map[${command.at.y}]`,
    message: `${commandText(command)} at column ${command.at.x} was rejected after load (${reason.kind})`,
  }));
}

/**
 * Runs one scenario of `pack`: the solution first, then every counterexample.
 * Fails with the issue, at its path under `scenarios[i]`, when the engine
 * refuses a placement the loader accepted.
 */
export function checkScenario(pack: Pack, scenario: Scenario): Result.Result<ScenarioVerdict, PackIssue> {
  const path = `scenarios[${pack.scenarios.indexOf(scenario)}]`;
  return Result.gen(function* () {
    const solution = yield* run(pack, scenario, { kind: "solution" }, `${path}.solution`);
    if (solution.status.outcome.kind !== "won") return { kind: "solutionLost", scenario: scenario.id, report: solution } as const;
    const counterexamples: RunReport[] = [];
    // Index 0 is the bare map loadPack adds; the pack's own counterexamples follow.
    for (const index of scenario.counterexamples.keys()) {
      counterexamples.push(yield* run(pack, scenario, { kind: "counterexample", index }, `${path}.counterexamples[${index - 1}]`));
    }
    const index = counterexamples.findIndex((r) => r.status.outcome.kind === "won");
    const report = counterexamples[index];
    if (report !== undefined) return { kind: "counterexampleWon", scenario: scenario.id, index, why: scenario.counterexamples[index]?.why ?? "", report, solution, counterexamples } as const;
    return { kind: "ok", scenario: scenario.id, solution, counterexamples } as const;
  });
}
