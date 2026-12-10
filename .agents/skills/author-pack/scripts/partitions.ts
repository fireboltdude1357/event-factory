// Prints the partition each partition key value lands on, using the engine's own hash, so you can
// choose key values that spread across a partitioned broker. A string value is hashed as its JSON.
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

// The same expression as partitionOf in packages/engine/src/sim/archetypes/broker.ts.
for (const value of values) console.log(`${value}  ->  partition ${Math.floor(roll(0, JSON.stringify(value)) * partitions)}`);
