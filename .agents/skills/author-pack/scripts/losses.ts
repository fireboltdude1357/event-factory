// Prints how every layout of every level ended, with each counterexample's `why` under it.
// `pack:check` proves that a counterexample loses. This shows what it lost to, so you can see
// whether the level's constraint did the work the `why` claims.
//
// Under a loss that ran out of time it prints the run's last record. A line that stalled ends early
// on `stalled`. A line that was only slow keeps delivering until the time limit.
//
// From the repo root:
//   pnpm exec tsx .agents/skills/author-pack/scripts/losses.ts packs/<name> [--scenario <id>]
// Exits with pack:check's code: 0 all proved, 1 a level failed, 2 the pack did not load.

import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

type Constraint = { readonly kind: string; readonly n?: number; readonly ticks?: number; readonly type?: string; readonly at?: string; readonly per?: string };
type LossReason = { readonly kind: "outOfTime" } | { readonly kind: "constraint"; readonly index: number };
type Report = {
  readonly ticks: number;
  readonly tailText: readonly string[];
  readonly status: {
    readonly outcome: { readonly kind: "won" } | { readonly kind: "lost"; readonly reason: LossReason };
    readonly constraints: readonly { readonly constraint: Constraint }[];
  };
};
type Verdict =
  | { readonly kind: "ok"; readonly scenario: string; readonly solution: Report; readonly counterexamples: readonly Report[] }
  | { readonly kind: "solutionLost"; readonly scenario: string; readonly report: Report }
  | { readonly kind: "counterexampleWon"; readonly scenario: string; readonly why: string; readonly report: Report };
type CheckJson =
  | { readonly kind: "invalid"; readonly issues: readonly { readonly path: string; readonly message: string }[] }
  | { readonly kind: "checked"; readonly verdicts: readonly Verdict[] };
type RawPack = { readonly scenarios: readonly { readonly id: string; readonly counterexamples?: readonly { readonly why: string }[] }[] };

const [dir, ...flags] = process.argv.slice(2);
if (dir === undefined) {
  console.error("usage: pnpm exec tsx .agents/skills/author-pack/scripts/losses.ts <pack-dir> [--scenario <id>]");
  process.exit(2);
}

// The CLI behind `pnpm pack:check`, run without pnpm, which prints a banner to stdout when it exits nonzero.
const run = spawnSync("node_modules/.bin/tsx", ["packages/cli/src/main.ts", dir, ...flags, "--json"], { encoding: "utf8", maxBuffer: 1 << 30 });
if (run.error !== undefined) {
  console.error(`could not run pack:check (${run.error.message}). Run this script from the repo root after pnpm install.`);
  process.exit(2);
}
let result: CheckJson;
try {
  result = JSON.parse(run.stdout);
} catch {
  // The CLI crashed or printed something else, such as a pack.ts that throws on import.
  process.stdout.write(run.stdout);
  process.stderr.write(run.stderr);
  process.exit(run.status ?? 2);
}
if (result.kind === "invalid") {
  for (const issue of result.issues) console.log(`${issue.path}: ${issue.message}`);
  process.exit(run.status ?? 2);
}

const raw: RawPack = (await import(pathToFileURL(resolve(dir, "pack.ts")).href)).default;
const whys = new Map(raw.scenarios.map((s) => [s.id, (s.counterexamples ?? []).map((c) => c.why)]));

const describe = (report: Report): string => {
  const { outcome, constraints } = report.status;
  if (outcome.kind === "won") return `won at tick ${report.ticks}`;
  if (outcome.reason.kind === "outOfTime") {
    // Tail lines read "t=69 stalled  PaymentService@5,1". The run's own records say nothing about the line.
    const last = report.tailText.findLast((line) => !/^t=\d+ +(hint|objectiveProgress|finished)\b/.test(line));
    return `lost at tick ${report.ticks}: out of time, goals short${last === undefined ? "" : `\n            last record: ${last.replace(/ {2,}/g, " ")}`}`;
  }
  const { kind, ...params } = constraints[outcome.reason.index]?.constraint ?? { kind: "unknown constraint" };
  const detail = Object.entries(params).map(([k, v]) => `${k}=${v}`).join(" ");
  return `lost at tick ${report.ticks}: ${kind}${detail === "" ? "" : ` (${detail})`}`;
};

for (const verdict of result.verdicts) {
  console.log(verdict.scenario);
  switch (verdict.kind) {
    case "ok":
      console.log(`  solution  ${describe(verdict.solution)}`);
      verdict.counterexamples.forEach((report, i) => {
        console.log(`  ${i === 0 ? "bare map" : `#${i}`.padEnd(8)}  ${describe(report)}`);
        if (i > 0) console.log(`            why: ${whys.get(verdict.scenario)?.[i - 1] ?? "?"}`);
      });
      break;
    case "solutionLost":
      console.log(`  ✗ solution ${describe(verdict.report)}`);
      break;
    case "counterexampleWon":
      console.log(`  ✗ a counterexample ${describe(verdict.report)}, but it should lose`);
      console.log(`            why: ${verdict.why}`);
      break;
  }
}
process.exit(run.status ?? 1);
