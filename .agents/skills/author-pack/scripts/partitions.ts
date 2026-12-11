// Prints the partition each partition key value lands on, using the engine's own hash, so you can
// choose key values that spread across a partitioned broker. An argument that parses as a JSON
// number, boolean or quoted string is that value. Anything else is a string. So `42` is the number
// and `'"42"'` the string.
//
// From the repo root:
//   pnpm exec tsx .agents/skills/author-pack/scripts/partitions.ts <partitions> <value>...
//   pnpm exec tsx .agents/skills/author-pack/scripts/partitions.ts 2 team-chat family book-club
// Partition p belongs to linked out side p mod (number of linked sides), counted front, left, right.

import { roll } from "../../../../packages/engine/src/sim/rng.ts";

const [count, ...values] = process.argv.slice(2);
const partitions = Number(count);
if (!Number.isInteger(partitions) || partitions < 1 || values.length === 0) {
  console.error("usage: pnpm exec tsx .agents/skills/author-pack/scripts/partitions.ts <partitions> <value>...");
  process.exit(2);
}

const asFieldValue = (arg: string): string | number | boolean => {
  try {
    const parsed: unknown = JSON.parse(arg);
    return typeof parsed === "string" || typeof parsed === "number" || typeof parsed === "boolean" ? parsed : arg;
  } catch {
    return arg;
  }
};

// The same expression as partitionOf in packages/engine/src/sim/archetypes/broker.ts.
for (const arg of values) {
  const json = JSON.stringify(asFieldValue(arg));
  console.log(`${json}  ->  partition ${Math.floor(roll(0, json) * partitions)}`);
}
