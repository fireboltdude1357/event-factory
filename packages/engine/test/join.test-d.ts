// Compile-time checks on join recipes. Each @ts-expect-error must fail to
// compile; if the type stops catching the mistake, tsc reports the unused directive.

import { defineCatalog } from "@event-factory/engine/author";

const base = {
  belt: { title: "belt", doc: "", ticksPerTile: 2 },
  events: {
    Capture: { doc: "", fields: { id: "string", amount: "number", code: "number" } },
    Settlement: { doc: "", fields: { id: "string", settled: "number", code: "string" } },
    Reconciled: { doc: "", fields: { id: "string", amount: "number", settled: "number" } },
  },
} as const;

const machine = { archetype: "machine", title: "", doc: "", workers: 1, outputs: { out: "front", x: "right" }, unmatched: "refuse", failures: { maxAttempts: 1, exhausted: "drop" } } as const;

// Fine: `copy` reads amount from the consumed event and settled from the joined one.
defineCatalog({
  ...base,
  kinds: {
    M: {
      ...machine,
      recipes: [
        {
          consume: "Capture",
          join: { type: "Settlement", on: "id", within: 10, expired: { route: "x" } },
          ticks: 1,
          emit: [{ port: "out", produce: "Reconciled", copy: ["id", "amount", "settled"] }],
        },
      ],
    },
  },
});

// Joining a type with itself.
defineCatalog({
  ...base,
  kinds: {
    M: {
      ...machine,
      recipes: [
        {
          consume: "Capture",
          // @ts-expect-error a join pairs two different types
          join: { type: "Capture", on: "id", within: 10, expired: "drop" },
          ticks: 1,
          emit: [{ port: "out", produce: "Reconciled", copy: ["id", "amount"], set: { settled: 0 } }],
        },
      ],
    },
  },
});

// Joining on a field whose type differs between the two events.
defineCatalog({
  ...base,
  kinds: {
    M: {
      ...machine,
      recipes: [
        {
          consume: "Capture",
          // @ts-expect-error code is a number on Capture but a string on Settlement
          join: { type: "Settlement", on: "code", within: 10, expired: "drop" },
          ticks: 1,
          emit: [{ port: "out", produce: "Reconciled", copy: ["id", "amount", "settled"] }],
        },
      ],
    },
  },
});

// Forwarding from a join.
defineCatalog({
  ...base,
  kinds: {
    M: {
      ...machine,
      recipes: [
        {
          consume: "Capture",
          join: { type: "Settlement", on: "id", within: 10, expired: "drop" },
          ticks: 1,
          // @ts-expect-error a join recipe only produces
          emit: [{ forward: "out" }],
        },
      ],
    },
  },
});

// A where on a join.
defineCatalog({
  ...base,
  kinds: {
    M: {
      ...machine,
      recipes: [
        // @ts-expect-error a join recipe has no where
        { consume: "Capture", join: { type: "Settlement", on: "id", within: 10, expired: "drop" }, where: { field: "amount", above: 0 }, ticks: 1, emit: [{ port: "out", produce: "Reconciled", copy: ["id", "amount", "settled"] }] },
      ],
    },
  },
});

// Expiring to a port the machine does not declare.
defineCatalog({
  ...base,
  kinds: {
    M: {
      ...machine,
      recipes: [
        {
          consume: "Capture",
          // @ts-expect-error "dlq" is not in outputs
          join: { type: "Settlement", on: "id", within: 10, expired: { route: "dlq" } },
          ticks: 1,
          emit: [{ port: "out", produce: "Reconciled", copy: ["id", "amount", "settled"] }],
        },
      ],
    },
  },
});
