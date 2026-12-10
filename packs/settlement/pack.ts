// Card payment settlement: captures from a card network, settlement lines from an
// acquiring bank, a reconciler that joins them by payment id, an exceptions queue
// for the finance team, and a double-entry ledger kept per merchant account.

import { defineCatalog, definePack } from "@event-factory/engine/author";

// Captures pick a merchant by weight. The same three merchants appear in every level.
const merchants = [
  { weight: 2, values: { paymentId: { seq: "pay-" }, merchantAccount: "m-bakery", amount: 2400 } },
  { weight: 1, values: { paymentId: { seq: "pay-" }, merchantAccount: "m-florist", amount: 3600 } },
  { weight: 1, values: { paymentId: { seq: "pay-" }, merchantAccount: "m-pharmacy", amount: 5200 } },
] as const;

const settlementLine = [{ values: { paymentId: { seq: "pay-" }, settledAmount: 2350 } }] as const;

const catalog = defineCatalog({
  belt: {
    title: "Message link",
    doc: "Carries events one way, in the order they were sent. One event per tile.",
    ticksPerTile: 1,
  },

  events: {
    CardCapture: {
      doc: "The card network says a cardholder's payment was captured for a merchant. It is a promise that money will come, not money in the bank yet.",
      fields: { paymentId: "string", merchantAccount: "string", amount: "number" },
      key: ["paymentId"],
      partitionKey: "paymentId",
      color: "#3b82f6",
    },
    SettlementLine: {
      doc: "One line of the acquiring bank's settlement file: the bank paid out this payment. `settledAmount` is what arrived after fees.",
      fields: { paymentId: "string", settledAmount: "number" },
      key: ["paymentId"],
      partitionKey: "paymentId",
      color: "#a855f7",
    },
    PaymentMatched: {
      doc: "A capture and its settlement line agree on the payment id. This money has really arrived.",
      fields: { paymentId: "string", merchantAccount: "string", amount: "number", settledAmount: "number" },
      key: ["paymentId"],
      partitionKey: "merchantAccount",
      color: "#22c55e",
    },
    LedgerPosting: {
      doc: "A balanced pair of ledger entries for one matched payment: debit the bank clearing account, credit the merchant's account by `settledAmount`.",
      fields: { paymentId: "string", merchantAccount: "string", settledAmount: "number" },
      key: ["paymentId"],
      partitionKey: "merchantAccount",
      color: "#f59e0b",
    },
  },

  kinds: {
    CardNetwork: {
      archetype: "source",
      title: "Card network",
      doc: "Sends a `CardCapture` for each card payment through the day. If the link is full it waits.",
      glyph: "C",
      emits: [{ type: "CardCapture", every: 4, count: 12, payloads: [...merchants] }],
      whenBlocked: "wait",
    },

    CardNetworkWithGaps: {
      archetype: "source",
      title: "Card network",
      doc: "Sends a `CardCapture` for each card payment through the day. Two of today's payments, `pay-901` and `pay-902`, were captured but the bank will never settle them.",
      glyph: "C",
      emits: [
        { type: "CardCapture", every: 4, count: 12, payloads: [...merchants] },
        { type: "CardCapture", every: 14, count: 2, payloads: [{ values: { paymentId: { seq: "pay-90" }, merchantAccount: "m-florist", amount: 3600 } }] },
      ],
      whenBlocked: "wait",
    },

    BusyCardNetwork: {
      archetype: "source",
      title: "Card network (sale day)",
      doc: "A sale day: a `CardCapture` twice as often as usual.",
      glyph: "C",
      emits: [{ type: "CardCapture", every: 2, count: 35, payloads: [...merchants] }],
      whenBlocked: "wait",
    },

    SteadyCardNetwork: {
      archetype: "source",
      title: "Card network",
      doc: "Sends a `CardCapture` for each card payment through a long day.",
      glyph: "C",
      emits: [{ type: "CardCapture", every: 3, count: 48, payloads: [...merchants] }],
      whenBlocked: "wait",
    },

    AcquiringBank: {
      archetype: "source",
      title: "Acquiring bank",
      doc: "Writes a `SettlementLine` for each payment it pays out to the merchant. Its lines go into a settlement file, which sends them on later.",
      glyph: "B",
      emits: [{ type: "SettlementLine", every: 4, count: 12, payloads: [...settlementLine] }],
      whenBlocked: "wait",
    },

    BusyAcquiringBank: {
      archetype: "source",
      title: "Acquiring bank (sale day)",
      doc: "Writes a `SettlementLine` for each payment of the sale day.",
      glyph: "B",
      emits: [{ type: "SettlementLine", every: 2, count: 35, payloads: [...settlementLine] }],
      whenBlocked: "wait",
    },

    SteadyAcquiringBank: {
      archetype: "source",
      title: "Acquiring bank",
      doc: "Writes a `SettlementLine` for each payment of the long day.",
      glyph: "B",
      emits: [{ type: "SettlementLine", every: 3, count: 48, payloads: [...settlementLine] }],
      whenBlocked: "wait",
    },

    // A batch job is a machine with long ticks and many workers: every line leaves the same delay after it arrived.
    HourlyFile: {
      archetype: "machine",
      title: "Settlement file (hourly)",
      doc: "The bank collects settlement lines into a file and sends it every hour. Each line reaches you about 20 ticks after the bank wrote it.",
      glyph: "H",
      outputs: { out: "front" },
      workers: 12,
      recipes: [{ consume: "SettlementLine", ticks: 20, emit: [{ forward: "out" }] }],
      unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
    },

    NightlyFile: {
      archetype: "machine",
      title: "Settlement file (nightly)",
      doc: "The bank sends its settlement file once a night. Each line reaches you about 60 ticks after the bank wrote it.",
      glyph: "N",
      outputs: { out: "front" },
      workers: 32,
      recipes: [{ consume: "SettlementLine", ticks: 60, emit: [{ forward: "out" }] }],
      unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
    },

    Reconciler: {
      archetype: "machine",
      title: "Reconciler (30-tick window)",
      doc: "Matches each `CardCapture` with the `SettlementLine` that has the same `paymentId` and publishes `PaymentMatched`. Either half waits up to 30 ticks for its partner, then goes out the `exceptions` side on the right.",
      glyph: "R",
      outputs: { out: "front", exceptions: "right" },
      workers: 1,
      recipes: [
        {
          consume: "CardCapture",
          join: { type: "SettlementLine", on: "paymentId", within: 30, expired: { route: "exceptions" } },
          ticks: 3,
          emit: [{ port: "out", produce: "PaymentMatched", copy: ["paymentId", "merchantAccount", "amount", "settledAmount"] }],
        },
      ],
      unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: { route: "exceptions" } },
    },

    PatientReconciler: {
      archetype: "machine",
      title: "Reconciler (90-tick window)",
      doc: "Matches each `CardCapture` with the `SettlementLine` that has the same `paymentId` and publishes `PaymentMatched`. Either half waits up to 90 ticks for its partner, then goes out the `exceptions` side on the right.",
      glyph: "R",
      outputs: { out: "front", exceptions: "right" },
      workers: 1,
      recipes: [
        {
          consume: "CardCapture",
          join: { type: "SettlementLine", on: "paymentId", within: 90, expired: { route: "exceptions" } },
          ticks: 3,
          emit: [{ port: "out", produce: "PaymentMatched", copy: ["paymentId", "merchantAccount", "amount", "settledAmount"] }],
        },
      ],
      unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: { route: "exceptions" } },
    },

    ForgetfulReconciler: {
      archetype: "machine",
      title: "Reconciler (drops unmatched)",
      doc: "Same matching and the same 90-tick window, but when a half's window runs out it logs a warning and throws the half away. It needs no exceptions queue.",
      glyph: "R",
      outputs: { out: "front" },
      workers: 1,
      recipes: [
        {
          consume: "CardCapture",
          join: { type: "SettlementLine", on: "paymentId", within: 90, expired: "drop" },
          ticks: 3,
          emit: [{ port: "out", produce: "PaymentMatched", copy: ["paymentId", "merchantAccount", "amount", "settledAmount"] }],
        },
      ],
      unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
    },

    WorkQueue: {
      archetype: "broker",
      delivery: "competing",
      title: "work queue",
      doc: "Gives each event to one consumer, taking turns. Add consumers to go faster. It knows nothing about which events belong together.",
      glyph: "Q",
      capacity: 8,
      whenFull: "block",
    },

    PartitionedLog: {
      archetype: "broker",
      delivery: "partitioned",
      partitions: 4,
      title: "partitioned log",
      doc: "Splits events into 4 partitions by each event type's partition key. Every event with the same key value lands in the same partition, and each partition goes to one consumer, in order.",
      glyph: "P",
      capacity: 8,
      whenFull: "block",
    },

    PostingService: {
      archetype: "machine",
      title: "Posting service",
      doc: "Turns a `PaymentMatched` into a `LedgerPosting`: debit bank clearing, credit the merchant. If the ledger database times out it waits 4 ticks and tries again, up to 8 tries.",
      glyph: "$",
      outputs: { out: "front" },
      workers: 1,
      recipes: [{ consume: "PaymentMatched", ticks: 2, emit: [{ port: "out", produce: "LedgerPosting", copy: ["paymentId", "merchantAccount", "settledAmount"] }] }],
      unmatched: "refuse",
      failures: { maxAttempts: 8, backoff: { fixed: 4 }, exhausted: "drop" },
    },

    Ledger: {
      archetype: "sink",
      title: "Double-entry ledger",
      doc: "Books each `LedgerPosting` into the merchant's account. Each account's balance is a running total, so its postings must arrive in the order the payments happened. Posting the same payment twice is a no-op.",
      glyph: "L",
      accepts: ["LedgerPosting"],
      ticksPerEvent: 1,
      role: { kind: "external", dedupe: "idempotencyKey" },
    },

    Exceptions: {
      archetype: "sink",
      title: "Exceptions queue",
      doc: "The finance team's case list. Every event here becomes a case someone works by hand: a capture the bank never paid, or a settlement line with no capture.",
      glyph: "X",
      ticksPerEvent: 1,
      role: { kind: "external", dedupe: "idempotencyKey" },
    },
  },
});

export default definePack({
  id: "settlement",
  title: "Card settlement",
  doc: "An invented payments team: captures from a card network, a bank's settlement file, a reconciler that matches them, and a ledger per merchant.",
  catalog,
  scenarios: [
    {
      id: "capture-is-a-promise",
      title: "A capture is a promise",
      brief:
        "The card network says payments were captured. The bank says which ones it paid. The ledger only books money that really arrived, so match each `CardCapture` with its `SettlementLine` first.",
      debrief:
        "Reconciliation is a join. A capture alone is a promise. The reconciler held each half until its partner with the same `paymentId` came, and only then published `PaymentMatched`.",
      seed: 1,
      maxTicks: 400,
      map: [
        "C............",
        ".............",
        "BH.........$L",
      ],
      legend: {
        C: { kind: "CardNetwork", facing: "east" },
        B: { kind: "AcquiringBank", facing: "east" },
        H: { kind: "HourlyFile", facing: "east" },
        $: { kind: "PostingService", facing: "east" },
        L: { kind: "Ledger", facing: "east" },
      },
      unlocked: ["belt", "Reconciler"],
      budget: { Reconciler: 1 },
      goals: [{ deliver: 12, type: "LedgerPosting", at: "Ledger" }],
      constraints: [{ kind: "noLoss" }],
      hints: [
        { when: { tick: 40 }, text: "A building has one input. Merge both streams onto one link before the reconciler." },
        { when: { on: "joined" }, text: "A capture met its settlement line. Click the reconciler to see the halves still waiting." },
      ],
      solution: {
        map: [
          ".>>>v........",
          "....v........",
          "..>>>R>>>>>..",
        ],
        legend: { R: { kind: "Reconciler", facing: "east" } },
      },
      counterexamples: [
        {
          why: "Sending captures straight to the posting service books money that has not arrived. It only posts matched payments, so it refuses the first capture and the line stops.",
          map: [
            ".>>>v........",
            "....v........",
            "....>>>>>>>..",
          ],
          legend: {},
        },
        {
          why: "A reconciler that only gets captures has nothing to match them with. Each capture waits out its window and nothing reaches the ledger.",
          map: [
            ".>>>v........",
            "....v........",
            "....>R>>>>>..",
          ],
          legend: { R: { kind: "Reconciler", facing: "east" } },
        },
      ],
    },

    {
      id: "nightly-file",
      title: "The nightly file",
      brief:
        "The bank moved to a nightly settlement file, so its lines now come about 60 ticks after the capture. Pick a reconciler whose window is long enough to wait for them.",
      debrief:
        "The window has to cover the bank's slowest delay. A window shorter than the batch sends good payments to the exceptions queue, and the finance team chases money that was on its way.",
      seed: 2,
      maxTicks: 500,
      map: [
        "C............",
        ".............",
        "BN.........$L",
        ".....X.......",
      ],
      legend: {
        C: { kind: "CardNetwork", facing: "east" },
        B: { kind: "AcquiringBank", facing: "east" },
        N: { kind: "NightlyFile", facing: "east" },
        $: { kind: "PostingService", facing: "east" },
        L: { kind: "Ledger", facing: "east" },
        X: { kind: "Exceptions", facing: "south" },
      },
      unlocked: ["belt", "Reconciler", "PatientReconciler"],
      budget: { Reconciler: 1, PatientReconciler: 1 },
      goals: [{ deliver: 12, type: "LedgerPosting", at: "Ledger" }],
      constraints: [{ kind: "noLoss" }],
      hints: [
        { when: { on: "expired" }, text: "A half's window ran out before its partner came. How long does the nightly file take? Click it." },
      ],
      solution: {
        map: [
          ".>>>v........",
          "....v........",
          "..>>>R>>>>>..",
          ".............",
        ],
        legend: { R: { kind: "PatientReconciler", facing: "east" } },
      },
      counterexamples: [
        {
          why: "The 30-tick reconciler from the last level gives up before the nightly file arrives. Every capture goes to exceptions, then every settlement line follows it, and the ledger books nothing.",
          map: [
            ".>>>v........",
            "....v........",
            "..>>>R>>>>>..",
            ".............",
          ],
          legend: { R: { kind: "Reconciler", facing: "east" } },
        },
      ],
    },

    {
      id: "exceptions",
      title: "Money that never came",
      brief:
        "Two of today's captures will never settle. Match the rest, and make sure the finance team hears about the two that did not: they belong in the exceptions queue, not lost and not stuck.",
      debrief:
        "Some captures never settle. The window decides when to stop waiting, and the exceptions queue turns each one into a case for a person. Dropping them would hide missing money.",
      seed: 3,
      maxTicks: 500,
      map: [
        "C............",
        ".............",
        "BN.........$L",
        ".............",
      ],
      legend: {
        C: { kind: "CardNetworkWithGaps", facing: "east" },
        B: { kind: "AcquiringBank", facing: "east" },
        N: { kind: "NightlyFile", facing: "east" },
        $: { kind: "PostingService", facing: "east" },
        L: { kind: "Ledger", facing: "east" },
      },
      unlocked: ["belt", "PatientReconciler", "ForgetfulReconciler", "Exceptions"],
      budget: { PatientReconciler: 1, ForgetfulReconciler: 1, Exceptions: 1 },
      goals: [
        { deliver: 12, type: "LedgerPosting", at: "Ledger" },
        { deliver: 2, type: "CardCapture", at: "Exceptions" },
      ],
      constraints: [{ kind: "noLoss" }],
      hints: [
        { when: { on: "stalled", kind: "PatientReconciler" }, text: "The reconciler gave up on a capture and has nowhere to send it. What is on its right side?" },
      ],
      solution: {
        map: [
          ".>>>v........",
          "....v........",
          "..>>>R>>>>>..",
          ".....X.......",
        ],
        legend: { R: { kind: "PatientReconciler", facing: "east" }, X: { kind: "Exceptions", facing: "south" } },
      },
      counterexamples: [
        {
          why: "With nothing on the reconciler's exceptions side, the two unsettled captures sit inside it forever. The ledger is right, but finance never learns that two payments are missing.",
          map: [
            ".>>>v........",
            "....v........",
            "..>>>R>>>>>..",
            ".............",
          ],
          legend: { R: { kind: "PatientReconciler", facing: "east" } },
        },
        {
          why: "The reconciler that drops unmatched halves loses the two unsettled captures. Nobody chases money that vanished without a trace.",
          map: [
            ".>>>v........",
            "....v........",
            "..>>>R>>>>>..",
            ".............",
          ],
          legend: { R: { kind: "ForgetfulReconciler", facing: "east" } },
        },
      ],
    },

    {
      id: "halves-must-meet",
      title: "Halves must meet",
      brief:
        "Sale day: twice the payments, and one reconciler cannot keep up. Two are ready. Put a broker in front of them so each capture meets its own settlement line, and post every payment within 95 ticks of its capture.",
      debrief:
        "Co-partitioning. Both event types use `paymentId` as their partition key, so the partitioned log sends a capture and its settlement line to the same reconciler. A work queue hands out events by turns and splits the pairs.",
      seed: 4,
      maxTicks: 500,
      map: [
        "C............",
        "......R>>>v..",
        "BN....X...>$L",
        "......R>>>^..",
        "......X......",
      ],
      legend: {
        C: { kind: "BusyCardNetwork", facing: "east" },
        B: { kind: "BusyAcquiringBank", facing: "east" },
        N: { kind: "NightlyFile", facing: "east" },
        R: { kind: "PatientReconciler", facing: "east" },
        X: { kind: "Exceptions", facing: "south" },
        $: { kind: "PostingService", facing: "east" },
        L: { kind: "Ledger", facing: "east" },
      },
      unlocked: ["belt", "WorkQueue", "PartitionedLog"],
      budget: { WorkQueue: 1, PartitionedLog: 1 },
      goals: [{ deliver: 35, type: "LedgerPosting", at: "Ledger" }],
      constraints: [{ kind: "noLoss" }, { kind: "maxLatency", ticks: 95, type: "LedgerPosting" }],
      hints: [
        { when: { on: "expired" }, text: "A capture and its settlement line went to different reconcilers, so neither found its partner. Click the partitioned log." },
      ],
      solution: {
        map: [
          ".>>v.........",
          "...v>>.......",
          "..>>K........",
          "....>>.......",
          ".............",
        ],
        legend: { K: { kind: "PartitionedLog", facing: "east" } },
      },
      counterexamples: [
        {
          why: "A work queue gives each event to the next reconciler in turn. A capture and its settlement line often land on different reconcilers, wait out their windows, and go to exceptions.",
          map: [
            ".>>v.........",
            "...v>>.......",
            "..>>Q........",
            "....>>.......",
            ".............",
          ],
          legend: { Q: { kind: "WorkQueue", facing: "east" } },
        },
        {
          why: "Feeding one reconciler keeps every pair together, but on a sale day it falls behind and the last payments post too late.",
          map: [
            ".>>v.........",
            "...>>>.......",
            "..>^.........",
            ".............",
            ".............",
          ],
          legend: {},
        },
      ],
    },

    {
      id: "post-in-account-order",
      title: "One account, one order",
      brief:
        "The ledger database times out now and then, and one posting service is too slow for a long day. Use two, post every payment within 140 ticks of its capture, and keep each merchant account's postings in the order its payments happened.",
      debrief:
        "Order matters per merchant account, not across all of them. `PaymentMatched` uses `merchantAccount` as its partition key, so the partitioned log gives each account to one posting service, which posts its payments one at a time, retries included.",
      seed: 10,
      maxTicks: 600,
      map: [
        "C>>v.........",
        "...v.........",
        "BN>>R.......L",
        "....X........",
        ".............",
      ],
      legend: {
        C: { kind: "SteadyCardNetwork", facing: "east" },
        B: { kind: "SteadyAcquiringBank", facing: "east" },
        N: { kind: "NightlyFile", facing: "east" },
        R: { kind: "PatientReconciler", facing: "east" },
        X: { kind: "Exceptions", facing: "south" },
        L: { kind: "Ledger", facing: "east" },
      },
      unlocked: ["belt", "WorkQueue", "PartitionedLog", "PostingService"],
      budget: { WorkQueue: 1, PartitionedLog: 1, PostingService: 2 },
      faults: [{ kinds: ["PostingService"], chance: 0.3, timing: "beforeEffect" }],
      goals: [{ deliver: 48, type: "LedgerPosting", at: "Ledger" }],
      constraints: [
        { kind: "noLoss" },
        { kind: "inOrder", at: "Ledger", per: "partitionKey" },
        { kind: "maxLatency", ticks: 140, type: "LedgerPosting" },
      ],
      hints: [
        { when: { on: "retrying", kind: "PostingService" }, text: "A posting is waiting to retry. What happens to the same merchant's next payment meanwhile?" },
        { when: { on: "keyOutOfOrder" }, text: "A merchant's later payment was booked before an earlier one. Click the partitioned log." },
      ],
      solution: {
        map: [
          ".............",
          "......>$>>v..",
          ".....>K...>>.",
          "......>$>>^..",
          ".............",
        ],
        legend: { K: { kind: "PartitionedLog", facing: "east" }, $: { kind: "PostingService", facing: "east" } },
      },
      counterexamples: [
        {
          why: "A work queue spreads one merchant's payments over both posting services. While one retries a payment, the other books the merchant's next one first, and the account's running balance is wrong.",
          map: [
            ".............",
            "......>$>>v..",
            ".....>Q...>>.",
            "......>$>>^..",
            ".............",
          ],
          legend: { Q: { kind: "WorkQueue", facing: "east" }, $: { kind: "PostingService", facing: "east" } },
        },
        {
          why: "One posting service keeps every account in order, but with the database timing out it cannot keep up, and payments post too late.",
          map: [
            ".............",
            ".............",
            ".....>>$>>>>.",
            ".............",
            ".............",
          ],
          legend: { $: { kind: "PostingService", facing: "east" } },
        },
      ],
    },
  ],
});
