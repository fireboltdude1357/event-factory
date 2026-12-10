// Compile-time checks on pack authoring. Each @ts-expect-error must fail to
// compile; if the type stops catching the mistake, tsc reports the unused directive.

import { defineCatalog } from "@event-factory/engine/author";

const base = {
  belt: { title: "belt", doc: "", ticksPerTile: 2 },
  events: {
    A: { doc: "", fields: { id: "string", n: "number" } },
    B: { doc: "", fields: { id: "string" } },
  },
} as const;

// Fine.
defineCatalog({
  ...base,
  kinds: {
    M: {
      archetype: "machine", title: "", doc: "", workers: 1, outputs: { out: "front" }, unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
      recipes: [{ consume: "A", ticks: 1, emit: [{ port: "out", produce: "B", copy: ["id"] }] }],
    },
  },
});

// Unknown event type consumed.
defineCatalog({
  ...base,
  kinds: {
    M: {
      archetype: "machine", title: "", doc: "", workers: 1, outputs: { out: "front" }, unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
      // @ts-expect-error "Nope" is not a declared event
      recipes: [{ consume: "Nope", ticks: 1, emit: [{ forward: "out" }] }],
    },
  },
});

// Emitting on an undeclared port.
defineCatalog({
  ...base,
  kinds: {
    M: {
      archetype: "machine", title: "", doc: "", workers: 1, outputs: { out: "front" }, unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
      // @ts-expect-error "dlq" is not in outputs
      recipes: [{ consume: "A", ticks: 1, emit: [{ forward: "dlq" }] }],
    },
  },
});

// Copying a field the produced event does not have.
defineCatalog({
  ...base,
  kinds: {
    M: {
      archetype: "machine", title: "", doc: "", workers: 1, outputs: { out: "front" }, unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
      // @ts-expect-error B has no field n
      recipes: [{ consume: "A", ticks: 1, emit: [{ port: "out", produce: "B", copy: ["n"] }] }],
    },
  },
});

// Copying a field whose type differs between the two events.
defineCatalog({
  belt: base.belt,
  events: { A: { doc: "", fields: { n: "number" } }, C: { doc: "", fields: { n: "string" } } },
  kinds: {
    M: {
      archetype: "machine", title: "", doc: "", workers: 1, outputs: { out: "front" }, unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
      // @ts-expect-error n is a number on A but a string on C
      recipes: [{ consume: "A", ticks: 1, emit: [{ port: "out", produce: "C", copy: ["n"] }] }],
    },
  },
});

// A produced event whose fields copy and set cover between them.
defineCatalog({
  ...base,
  kinds: {
    M: {
      archetype: "machine", title: "", doc: "", workers: 1, outputs: { out: "front" }, unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
      recipes: [{ consume: "B", ticks: 1, emit: [{ port: "out", produce: "A", copy: ["id"], set: { n: 1 } }] }],
    },
  },
});

// A produced event missing a field that neither copy nor set supplies.
defineCatalog({
  ...base,
  kinds: {
    M: {
      archetype: "machine", title: "", doc: "", workers: 1, outputs: { out: "front" }, unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
      // @ts-expect-error A needs n, which B cannot copy and set does not supply
      recipes: [{ consume: "B", ticks: 1, emit: [{ port: "out", produce: "A", copy: ["id"] }] }],
    },
  },
});

// An optional set property supplies nothing, so it cannot cover a required field.
const maybeN: { readonly n?: number } = {};
defineCatalog({
  ...base,
  kinds: {
    M: {
      archetype: "machine", title: "", doc: "", workers: 1, outputs: { out: "front" }, unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
      // @ts-expect-error set may leave out n, which A needs
      recipes: [{ consume: "B", ticks: 1, emit: [{ port: "out", produce: "A", copy: ["id"], set: maybeN }] }],
    },
  },
});

// A business key naming a field the event does not have.
defineCatalog({
  belt: base.belt,
  // @ts-expect-error B has no field orderId
  events: { B: { doc: "", fields: { id: "string" }, key: ["orderId"] } },
  kinds: {},
});

// A partition key naming a field the event does not have.
defineCatalog({
  belt: base.belt,
  // @ts-expect-error B has no field conversationId
  events: { B: { doc: "", fields: { id: "string" }, partitionKey: "conversationId" } },
  kinds: {},
});

// A partitioned broker declares its partitions, and only it does.
defineCatalog({ ...base, kinds: { P: { archetype: "broker", title: "", doc: "", delivery: "partitioned", partitions: 3, capacity: 4, whenFull: "block" } } });
// @ts-expect-error delivery "partitioned" needs partitions
defineCatalog({ ...base, kinds: { P: { archetype: "broker", title: "", doc: "", delivery: "partitioned", capacity: 4, whenFull: "block" } } });
// @ts-expect-error only a partitioned broker has partitions
defineCatalog({ ...base, kinds: { Q: { archetype: "broker", title: "", doc: "", delivery: "competing", partitions: 3, capacity: 4, whenFull: "block" } } });

// Source payload of the wrong type.
defineCatalog({
  ...base,
  kinds: {
    S: {
      archetype: "source", title: "", doc: "", whenBlocked: "wait",
      // @ts-expect-error n must be a number
      emits: [{ type: "A", every: 1, payloads: [{ values: { id: { seq: "a-" }, n: "x" } }] }],
    },
  },
});

// ---------- scenarios ----------

import { definePack } from "@event-factory/engine/author";

const catalog = defineCatalog({
  ...base,
  kinds: {
    Src: { archetype: "source", title: "", doc: "", whenBlocked: "wait", emits: [{ type: "B", every: 1, payloads: [{ values: { id: "x" } }] }] },
    Out: { archetype: "sink", title: "", doc: "", ticksPerEvent: 1, role: { kind: "external", dedupe: "none" } },
    Dlq: { archetype: "sink", title: "", doc: "", ticksPerEvent: 1, role: { kind: "deadLetter" } },
  },
});

const level = {
  id: "l", title: "", brief: "", seed: 1, maxTicks: 10,
  map: [".S.O."], legend: { S: { kind: "Src", facing: "east" }, O: { kind: "Out", facing: "east" } },
  unlocked: ["belt"], goals: [{ deliver: 1, at: "Out" }],
  solution: { map: ["..>.."], legend: {} },
} as const;

definePack({ id: "p", title: "", doc: "", catalog, scenarios: [level] });

// @ts-expect-error a goal must name a sink kind
definePack({ id: "p", title: "", doc: "", catalog, scenarios: [{ ...level, goals: [{ deliver: 1, at: "Src" }] }] });

// @ts-expect-error a goal must name an external sink, not a dead-letter sink
definePack({ id: "p", title: "", doc: "", catalog, scenarios: [{ ...level, goals: [{ deliver: 1, at: "Dlq" }] }] });

// @ts-expect-error inOrder watches an external sink, not a dead-letter sink
definePack({ id: "p", title: "", doc: "", catalog, scenarios: [{ ...level, constraints: [{ kind: "inOrder", at: "Dlq" }] }] });

definePack({ id: "p", title: "", doc: "", catalog, scenarios: [{ ...level, constraints: [{ kind: "inOrder", at: "Out", per: "partitionKey" }] }] });

// @ts-expect-error inOrder checks per source or per partition key, nothing else
definePack({ id: "p", title: "", doc: "", catalog, scenarios: [{ ...level, constraints: [{ kind: "inOrder", per: "type" }] }] });

// @ts-expect-error unknown kind in a legend
definePack({ id: "p", title: "", doc: "", catalog, scenarios: [{ ...level, legend: { S: { kind: "Nope", facing: "east" } } }] });

// @ts-expect-error unknown event type in a goal
definePack({ id: "p", title: "", doc: "", catalog, scenarios: [{ ...level, goals: [{ deliver: 1, type: "C" }] }] });

// @ts-expect-error a hint cannot wait for the run's own records
definePack({ id: "p", title: "", doc: "", catalog, scenarios: [{ ...level, hints: [{ text: "", when: { on: "finished" } }] }] });

// @ts-expect-error a pack needs at least one level
definePack({ id: "p", title: "", doc: "", catalog, scenarios: [] });

// ---------- loader schema ----------

import type { AnyCatalog, PackDecl } from "@event-factory/engine/author";
import type { PackSource } from "../src/pack/load.js";

// Every pack the authoring types accept decodes structurally.
type Assert<T extends true> = T;
export type PackDeclDecodes = Assert<PackDecl<AnyCatalog> extends PackSource ? true : false>;

// A range predicate needs at least one bound; either bound alone, or both, is fine.
defineCatalog({
  ...base,
  kinds: {
    M: {
      archetype: "machine", title: "", doc: "", workers: 1, outputs: { out: "front" }, unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
      recipes: [
        { consume: "A", where: { field: "n", above: 1 }, ticks: 1, emit: [{ forward: "out" }] },
        { consume: "A", where: { field: "n", below: 1 }, ticks: 1, emit: [{ forward: "out" }] },
        { consume: "A", where: { field: "n", above: 1, below: 9 }, ticks: 1, emit: [{ forward: "out" }] },
        {
          consume: "A",
          // @ts-expect-error a range with neither bound matches nothing
          where: { field: "n" },
          ticks: 1,
          emit: [{ forward: "out" }],
        },
      ],
    },
  },
});

// ---------- schema versions ----------

// Contact v2 dropped `phone` and added `email`.
const versioned = {
  belt: base.belt,
  events: {
    Contact: { doc: "", version: 2, fields: { id: "string", email: "string" }, versions: { 1: { id: "string", phone: "string" } }, key: ["id"] },
    Texted: { doc: "", fields: { id: "string", phone: "string" } },
  },
} as const;

const consumer = { archetype: "machine", title: "", doc: "", workers: 1, outputs: { out: "front" }, unmatched: "refuse", failures: { maxAttempts: 1, exhausted: "drop" } } as const;

// An old consumer copies and filters on a field only v1 has. It loads, and the machine fails v2 events at run time.
defineCatalog({
  ...versioned,
  kinds: { Old: { ...consumer, recipes: [{ consume: "Contact", where: { field: "phone", oneOf: ["555"] }, ticks: 1, emit: [{ port: "out", produce: "Texted", copy: ["id", "phone"] }] }] } },
});

// An upcaster: v1 in, the same type out at the current version, with `set` filling the new field.
defineCatalog({
  ...versioned,
  kinds: { Up: { ...consumer, recipes: [{ consume: "Contact", where: { version: 1 }, ticks: 1, emit: [{ port: "out", produce: "Contact", copy: ["id"], set: { email: "unknown" } }] }] } },
});

defineCatalog({
  ...versioned,
  kinds: {
    // @ts-expect-error the produced event is checked at the version it is stamped with, and Contact v2 has no phone
    Up: { ...consumer, recipes: [{ consume: "Contact", ticks: 1, emit: [{ port: "out", produce: "Contact", copy: ["id", "phone"], set: { email: "x" } }] }] },
  },
});

defineCatalog({
  ...versioned,
  kinds: {
    // @ts-expect-error no version of Contact has a field "fax"
    Old: { ...consumer, recipes: [{ consume: "Contact", ticks: 1, emit: [{ port: "out", produce: "Texted", copy: ["id", "fax"], set: { phone: "" } }] }] },
  },
});

// A source payload is typed against the version it is stamped with.
const contacts = { archetype: "source", title: "", doc: "", whenBlocked: "wait" } as const;
defineCatalog({
  ...versioned,
  kinds: {
    Crm: {
      ...contacts,
      emits: [{ type: "Contact", every: 1, payloads: [{ values: { id: "a", email: "a@x" } }, { version: 2, values: { id: "b", email: "b@x" } }, { version: 1, values: { id: "c", phone: "555" } }] }],
    },
  },
});

defineCatalog({
  ...versioned,
  kinds: {
    // @ts-expect-error a v1 payload has v1's fields, and v1 has no email
    Crm: { ...contacts, emits: [{ type: "Contact", every: 1, payloads: [{ version: 1, values: { id: "c", email: "c@x" } }] }] },
  },
});

defineCatalog({
  ...versioned,
  kinds: {
    // @ts-expect-error a payload at the current version has the current fields, and v2 dropped phone
    Crm: { ...contacts, emits: [{ type: "Contact", every: 1, payloads: [{ values: { id: "c", phone: "555" } }] }] },
  },
});

// An event with no `versions` keeps `version` as a bare tag over the current fields.
defineCatalog({
  ...base,
  kinds: { S: { ...contacts, emits: [{ type: "B", every: 1, payloads: [{ version: 3, values: { id: "x" } }] }] } },
});

defineCatalog({
  belt: base.belt,
  events: {
    // @ts-expect-error a versioned event needs a key, or its upcast gets a new idempotency key
    Contact: { doc: "", version: 2, fields: { id: "string", email: "string" }, versions: { 1: { id: "string", phone: "string" } } },
  },
  kinds: {},
});

// A version `versions` leaves out is only a tag and carries the current fields. A quoted `versions` key still means a number.
defineCatalog({
  belt: base.belt,
  events: {
    Contact: { doc: "", version: 3, fields: { id: "string", email: "string" }, versions: { "1": { id: "string", phone: "string" } }, key: ["id"] },
  },
  kinds: {
    Crm: {
      ...contacts,
      emits: [{ type: "Contact", every: 1, payloads: [{ version: 2, values: { id: "b", email: "b@x" } }, { version: 1, values: { id: "c", phone: "555" } }] }],
    },
  },
});

defineCatalog({
  belt: base.belt,
  events: {
    Contact: { doc: "", version: 3, fields: { id: "string", email: "string" }, versions: { "1": { id: "string", phone: "string" } }, key: ["id"] },
  },
  kinds: {
    // @ts-expect-error a quoted key declares version 1, and its payloads have v1's fields
    Crm: { ...contacts, emits: [{ type: "Contact", every: 1, payloads: [{ version: 1, values: { id: "c", email: "c@x" } }] }] },
  },
});

defineCatalog({
  belt: base.belt,
  events: {
    Contact: { doc: "", version: 3, fields: { id: "string", email: "string" }, versions: { 1: { id: "string", phone: "string" } }, key: ["id"] },
  },
  kinds: {
    // @ts-expect-error a payload stamps a version from 1 to the current one
    Crm: { ...contacts, emits: [{ type: "Contact", every: 1, payloads: [{ version: 4, values: { id: "c", email: "c@x" } }] }] },
  },
});

// A version far past 64 still types: the older-version range widens instead of recursing.
defineCatalog({
  belt: base.belt,
  events: {
    Contact: { doc: "", version: 5000, fields: { id: "string", email: "string" }, versions: { 1: { id: "string", phone: "string" } }, key: ["id"] },
  },
  kinds: {
    Crm: { ...contacts, emits: [{ type: "Contact", every: 1, payloads: [{ version: 4999, values: { id: "c", email: "c@x" } }, { version: 1, values: { id: "c", phone: "555" } }] }] },
  },
});
