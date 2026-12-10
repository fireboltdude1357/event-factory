import { Effect, Exit } from "effect";
import { describe, expect, it } from "vitest";
import { createSim, loadPack, type EventId, type PackIssue, type Sim } from "../src/index.js";
import { EventTypeId } from "../src/ids.js";
import { inspect } from "../src/inspect.js";
import { trace } from "../src/sim/sim.js";
import { defineCatalog, definePack } from "../src/pack/authoring.js";
import { belt, finish, load, nothing, tagged } from "./helpers.js";

// Contact v2 dropped `phone` and added `email`. The CRM still publishes some v1 contacts, each twice.
const catalog = defineCatalog({
  belt,
  events: {
    Contact: { doc: "", version: 2, fields: { id: "string", email: "string" }, versions: { 1: { id: "string", phone: "string" } }, key: ["id"] },
    Texted: { doc: "", fields: { id: "string", phone: "string" }, key: ["id"] },
    Staged: { doc: "", fields: { id: "string", phone: "string" }, key: ["id"] },
    Mailed: { doc: "", fields: { id: "string", email: "string" }, key: ["id"] },
  },
  kinds: {
    Crm: {
      archetype: "source",
      title: "CRM",
      doc: "",
      whenBlocked: "wait",
      emits: [
        { type: "Contact", every: 4, count: 3, duplicateChance: 1, payloads: [{ version: 1, values: { id: { seq: "old-" }, phone: "555" } }] },
        { type: "Contact", every: 4, count: 1, payloads: [{ values: { id: { seq: "new-" }, email: "a@b" } }] },
      ],
    },
    // Two v1 contacts with one business key, one tick apart or far apart.
    RepeatFast: { archetype: "source", title: "", doc: "", whenBlocked: "wait", emits: [{ type: "Contact", every: 1, count: 2, payloads: [{ version: 1, values: { id: "same", phone: "555" } }] }] },
    RepeatSlow: { archetype: "source", title: "", doc: "", whenBlocked: "wait", emits: [{ type: "Contact", every: 40, count: 2, payloads: [{ version: 1, values: { id: "same", phone: "555" } }] }] },
    // A v2 contact, then a v1 contact with the same business key.
    Mixed: {
      archetype: "source",
      title: "",
      doc: "",
      whenBlocked: "wait",
      emits: [
        { type: "Contact", every: 1, count: 1, payloads: [{ values: { id: "same", email: "a@b" } }] },
        { type: "Contact", every: 1, count: 1, payloads: [{ version: 1, values: { id: "same", phone: "555" } }] },
      ],
    },
    OldTexter: {
      archetype: "machine",
      title: "Old texter",
      doc: "",
      outputs: { out: "front", dlq: "right" },
      workers: 1,
      recipes: [{ consume: "Contact", ticks: 1, emit: [{ port: "out", produce: "Texted", copy: ["id", "phone"] }] }],
      unmatched: "refuse",
      failures: { maxAttempts: 4, backoff: { fixed: 1 }, exhausted: { route: "dlq" } },
    },
    Upcaster: {
      archetype: "machine",
      title: "Upcaster",
      doc: "",
      outputs: { out: "front" },
      workers: 1,
      recipes: [
        { consume: "Contact", where: { version: 1 }, ticks: 1, emit: [{ port: "out", produce: "Contact", copy: ["id"], set: { email: "unknown" } }] },
        { consume: "Contact", ticks: 0, emit: [{ forward: "out" }] },
      ],
      unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
    },
    // Produces the same type with the same key, so a chain of these keeps one key.
    Touch: {
      archetype: "machine",
      title: "Touch",
      doc: "",
      outputs: { out: "front" },
      workers: 1,
      recipes: [{ consume: "Contact", ticks: 1, emit: [{ port: "out", produce: "Contact", copy: ["id", "email"] }] }],
      unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
    },
    // An upcast in two steps, through another type: Contact v1 to Staged, then Staged to Contact v2.
    Stage: {
      archetype: "machine",
      title: "Stage",
      doc: "",
      outputs: { out: "front" },
      workers: 1,
      recipes: [{ consume: "Contact", ticks: 1, emit: [{ port: "out", produce: "Staged", copy: ["id", "phone"] }] }],
      unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
    },
    Finish: {
      archetype: "machine",
      title: "Finish",
      doc: "",
      outputs: { out: "front" },
      workers: 1,
      recipes: [{ consume: "Staged", ticks: 1, emit: [{ port: "out", produce: "Contact", copy: ["id"], set: { email: "unknown" } }] }],
      unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
    },
    Mailer: {
      archetype: "machine",
      title: "Mailer",
      doc: "",
      outputs: { out: "front", dlq: "right" },
      workers: 1,
      recipes: [{ consume: "Contact", ticks: 1, emit: [{ port: "out", produce: "Mailed", copy: ["id", "email"] }] }],
      unmatched: "refuse",
      failures: { maxAttempts: 4, backoff: { fixed: 1 }, exhausted: { route: "dlq" } },
    },
    Phones: { archetype: "sink", title: "Phones", doc: "", accepts: ["Texted"], ticksPerEvent: 1, role: { kind: "external", dedupe: "idempotencyKey" } },
    Mailbox: { archetype: "sink", title: "Mailbox", doc: "", accepts: ["Mailed"], ticksPerEvent: 1, role: { kind: "external", dedupe: "idempotencyKey" } },
    DLQ: { archetype: "sink", title: "DLQ", doc: "", ticksPerEvent: 1, role: { kind: "deadLetter" } },
  },
});

const play = (map: readonly string[], source: "Crm" | "RepeatFast" | "RepeatSlow" | "Mixed" = "Crm") => {
  const pack = load(
    definePack({
      id: "schema-versions",
      title: "",
      doc: "",
      catalog,
      scenarios: [
        {
          id: "level",
          title: "",
          brief: "",
          seed: 3,
          maxTicks: 400,
          map,
          legend: {
            S: { kind: source, facing: "east" },
            T: { kind: "Touch", facing: "east" },
            G: { kind: "Stage", facing: "east" },
            F: { kind: "Finish", facing: "east" },
            O: { kind: "OldTexter", facing: "east" },
            U: { kind: "Upcaster", facing: "east" },
            M: { kind: "Mailer", facing: "east" },
            P: { kind: "Phones", facing: "east" },
            K: { kind: "Mailbox", facing: "east" },
            D: { kind: "DLQ", facing: "south" },
          },
          unlocked: ["belt"],
          // A poison fault on every v2 contact, so a test can see that the schema check runs before fault rolls.
          faults: [{ kinds: ["OldTexter"], event: "Contact", where: { version: 2 }, timing: "afterEffect" }],
          goals: [{ deliver: 1 }],
          solution: nothing(map),
        },
      ],
    }),
  );
  const scenario = pack.scenarios[0];
  if (scenario === undefined) throw new Error("no scenario");
  return finish(createSim(pack, scenario));
};

const idOf = (sim: Sim, event: EventId) => sim.log.get(event).payload.id;

describe("schema versions", () => {
  it("fails a v2 event an old consumer cannot read once, with no retry and nothing minted, and dead-letters it", () => {
    const sim = play(["..........", ".S>>O>>>P.", "....v.....", "....D....."]);
    const poisoned = tagged(sim.history, "emitted").find((t) => sim.log.get(t.event).payload.id === "new-1");
    if (poisoned === undefined) throw new Error("new-1 was never published");

    const failures = tagged(sim.history, "failed").filter((t) => t.event === poisoned.event);
    expect(failures).toEqual([expect.objectContaining({ attempt: 1, reason: "schema", field: "phone", timing: "beforeEffect" })]);
    expect(tagged(sim.history, "retrying").filter((t) => t.event === poisoned.event)).toEqual([]);
    expect(sim.log.children(poisoned.event)).toEqual([]);
    expect(tagged(sim.history, "deadLettered").map((t) => t.event)).toEqual([poisoned.event]);
    // The v1 contacts still get through.
    expect(new Set(tagged(sim.history, "delivered").map((t) => idOf(sim, t.event)))).toEqual(new Set(["old-1", "old-2", "old-3"]));
  });

  it("upcasts v1 to v2 with the new field set, not drawn as a duplicate, and an idempotent sink dedupes the redelivery", () => {
    const sim = play(["...........", ".S>U>>M>>K.", "......v....", "......D...."]);
    const upcasts = tagged(sim.history, "produced").filter((t) => sim.log.get(t.event).type === "Contact");
    expect(upcasts.map((t) => sim.log.get(t.event).payload)).toEqual(
      ["old-1", "old-1", "old-2", "old-2", "old-3", "old-3"].map((id) => ({ id, email: "unknown" })),
    );
    expect(upcasts.every((t) => sim.log.get(t.event).version === 2)).toBe(true);
    // The first upcast of each contact has only its own parent with that key. The publisher's redelivery upcasts again, and that one is a duplicate.
    expect(upcasts.map((t) => sim.duplicates.has(t.parcel))).toEqual([false, true, false, true, false, true]);

    // The two upcasts of old-1 list each other as duplicates, never their shared v1 parent.
    const [first, second] = upcasts;
    if (first === undefined || second === undefined) throw new Error("no upcasts");
    expect(trace(sim, first.event).siblings).toEqual([second.event]);
    expect(trace(sim, second.event).siblings).toEqual([first.event]);

    expect(tagged(sim.history, "failed")).toEqual([]);
    const delivered = tagged(sim.history, "delivered").map((t) => idOf(sim, t.event));
    expect(delivered.toSorted()).toEqual(["new-1", "old-1", "old-2", "old-3"]);
    expect(sim.metrics.duplicateIgnored).toBe(3);
  });

  it.each(["RepeatFast", "RepeatSlow"] as const)("marks only the second chain of a twice-emitted key as duplicates, at every depth (%s)", (source) => {
    const sim = play([".S>U>T>T>M>>K.", ".........v....", ".........D...."], source);
    const roots = tagged(sim.history, "emitted").map((t) => t.event);
    expect(roots).toHaveLength(2);
    const contacts = tagged(sim.history, "produced").filter((t) => sim.log.get(t.event).type === "Contact");
    // An upcast and two touches per root, each one more ancestor deep with the key "same".
    expect(contacts).toHaveLength(6);
    const inSecondChain = contacts.map((t) => sim.log.get(t.event).correlation === roots[1]);
    expect(inSecondChain.filter(Boolean)).toHaveLength(3);
    expect(contacts.map((t) => sim.duplicates.has(t.parcel))).toEqual(inSecondChain);
  });

  it("marks the upcast of a repeated key as a duplicate when the first event needed no upcast", () => {
    const sim = play([".S>U>>M>>K.", "......v....", "......D...."], "Mixed");
    const [v2, v1] = tagged(sim.history, "emitted");
    if (v2 === undefined || v1 === undefined) throw new Error("both contacts were not published");
    expect([sim.log.get(v2.event).version, sim.log.get(v1.event).version]).toEqual([2, 1]);
    const upcasts = tagged(sim.history, "produced").filter((t) => sim.log.get(t.event).type === "Contact");
    expect(upcasts.map((t) => sim.log.get(t.event).correlation)).toEqual([v1.event]);
    expect(upcasts.map((t) => sim.duplicates.has(t.parcel))).toEqual([true]);
  });

  it("continues an operation through a step of another type, so only the second chain's upcast is a duplicate", () => {
    const sim = play([".S>G>F>M>>K.", ".......v....", ".......D...."], "RepeatSlow");
    const contacts = tagged(sim.history, "produced").filter((t) => sim.log.get(t.event).type === "Contact");
    expect(contacts).toHaveLength(2);
    expect(contacts.map((t) => sim.duplicates.has(t.parcel))).toEqual([false, true]);
  });

  it("shows an event type's versions with what each one added and dropped", () => {
    const sim = play(["S>K"]);
    expect(inspect(sim, { kind: "eventType", id: EventTypeId("Contact") })?.facts.filter((f) => f.kind === "versions")).toEqual([
      {
        kind: "versions",
        versions: [
          { version: 1, fields: ["id", "phone"], added: [], dropped: [] },
          { version: 2, fields: ["id", "email"], added: ["email"], dropped: ["phone"] },
        ],
      },
    ]);
  });

  it("without the upcaster, a consumer of v2 dead-letters every v1 contact on its missing field", () => {
    const sim = play(["...........", ".S>>>>M>>K.", "......v....", "......D...."]);
    const failures = tagged(sim.history, "failed");
    expect(failures.every((t) => t.reason === "schema" && t.field === "email" && t.attempt === 1)).toBe(true);
    expect(failures).toHaveLength(6);
    expect(sim.metrics.deadLettered).toBe(6);
  });
});

const issuesOf = (input: unknown): readonly PackIssue[] => {
  const exit = Effect.runSyncExit(Effect.flip(loadPack(input)));
  if (Exit.isFailure(exit)) throw new Error("pack loaded, expected PackInvalid");
  return exit.value.issues;
};

describe("loading schema versions", () => {
  const withEvent = (contact: object, payload: object) => ({
    id: "p",
    title: "",
    doc: "",
    catalog: {
      belt,
      events: { Contact: { doc: "", key: ["id"], ...contact } },
      kinds: {
        Crm: { archetype: "source", title: "", doc: "", whenBlocked: "wait", emits: [{ type: "Contact", every: 1, payloads: [payload] }] },
        K: { archetype: "sink", title: "", doc: "", ticksPerEvent: 1, role: { kind: "external", dedupe: "none" } },
      },
    },
    scenarios: [
      {
        id: "l",
        title: "",
        brief: "",
        seed: 1,
        maxTicks: 10,
        map: ["S>K"],
        legend: { S: { kind: "Crm", facing: "east" }, K: { kind: "K", facing: "east" } },
        unlocked: ["belt"],
        goals: [{ deliver: 1 }],
        solution: { map: ["..."], legend: {} },
      },
    ],
  });
  const v2 = { version: 2, fields: { id: "string", email: "string" }, versions: { 1: { id: "string", phone: "string" } } };

  it("rejects a source payload missing a field of the version it is stamped with", () => {
    expect(issuesOf(withEvent(v2, { version: 1, values: { id: "a", email: "x" } }))).toEqual([
      { path: "catalog.kinds.Crm.emits[0].payloads[0].values", message: 'missing field "phone" of Contact v1' },
      { path: "catalog.kinds.Crm.emits[0].payloads[0].values.email", message: 'Contact v1 has no field "email"' },
    ]);
  });

  it("rejects a field whose type changes between versions", () => {
    const contact = { ...v2, versions: { 1: { id: "string", email: "number" } } };
    expect(issuesOf(withEvent(contact, { values: { id: "a", email: "x" } }))).toEqual([
      { path: "catalog.events.Contact.versions.1.email", message: '"email" is number here but string in Contact v2; a field keeps one type across versions' },
    ]);
  });

  it("rejects an old version without a key field, and a version that is not below the current one", () => {
    const contact = { ...v2, versions: { 1: { phone: "string" }, 2: { id: "string" } } };
    expect(issuesOf(withEvent(contact, { values: { id: "a", email: "x" } }))).toEqual([
      { path: "catalog.events.Contact.versions.1", message: 'missing key field "id"; every version needs the key' },
      { path: "catalog.events.Contact.versions.2", message: "version 2 must be a whole number from 1 to 1, below the current version 2" },
    ]);
  });

  it("rejects versions on an event type without a key, because only a key carries the idempotency key through an upcast", () => {
    const contact = { ...v2, key: [] };
    expect(issuesOf(withEvent(contact, { values: { id: "a", email: "x" } }))).toEqual([
      { path: "catalog.events.Contact.key", message: "Contact declares versions, so it needs a key; an upcast keeps its input's idempotency key only through the key fields" },
    ]);
  });

  it("rejects a second spelling of a version number", () => {
    const contact = { version: 2, fields: { id: "string", email: "string" }, versions: { "1": { id: "string", phone: "string" }, "01": { id: "string", fax: "string" } } };
    expect(issuesOf(withEvent(contact, { values: { id: "a", email: "x" } }))).toEqual([
      { path: "catalog.events.Contact.versions.01", message: "version 01 must be a whole number from 1 to 1, below the current version 2" },
    ]);
  });

  it("rejects an old version without the partition key field", () => {
    const contact = { version: 2, fields: { id: "string", accountId: "string" }, versions: { 1: { id: "string" } }, partitionKey: "accountId" };
    expect(issuesOf(withEvent(contact, { values: { id: "a", accountId: "x" } }))).toEqual([
      { path: "catalog.events.Contact.versions.1", message: 'missing partition key field "accountId"; every version needs the partition key' },
    ]);
  });
});
