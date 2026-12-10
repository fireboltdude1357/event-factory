// An invented ledger database whose changes leave through change data capture:
// a connector reads the write-ahead log and publishes one event per row change.

import { defineCatalog, definePack } from "@event-factory/engine/author";

// One stream per account, so every account changes several times and each
// account's changes have their own log positions.
const accountStream = (account: string, every: number, count: number) =>
  ({
    type: "AccountChanged",
    every,
    count,
    payloads: [
      { weight: 2, values: { accountId: account, lsn: { seq: `${account}/` }, balance: 1200, currency: "USD" } },
      { weight: 1, values: { accountId: account, lsn: { seq: `${account}/` }, balance: 98000, currency: "USD" } },
    ],
  }) as const;

const catalog = defineCatalog({
  belt: {
    title: "Stream",
    doc: "Changes on a stream arrive in the order they were written. One change per tile.",
    ticksPerTile: 2,
  },

  events: {
    AccountChanged: {
      doc: "A row in the `accounts` table was inserted or updated. `lsn` is the change's position in the write-ahead log. Version 2 came with a migration that added `currency` (existing rows got `USD`) and dropped `branch`.",
      version: 2,
      fields: { accountId: "string", lsn: "string", balance: "number", currency: "string" },
      versions: { 1: { accountId: "string", lsn: "string", balance: "number", branch: "string" } },
      key: ["lsn"],
      partitionKey: "accountId",
      color: "#3b82f6",
    },
    AccountDeleted: {
      doc: "A row in the `accounts` table was deleted. This is a tombstone: it carries the row's primary key and nothing else.",
      fields: { accountId: "string", lsn: "string" },
      key: ["lsn"],
      partitionKey: "accountId",
      color: "#ef4444",
    },
    TransactionInserted: {
      doc: "A row was inserted into the `transactions` table. `amount` is in cents and moves the account's balance by that much.",
      fields: { txnId: "string", accountId: "string", amount: "number" },
      key: ["txnId"],
      partitionKey: "accountId",
      color: "#22c55e",
    },
    BalanceUpdated: {
      doc: "The balance cache's new value for one account.",
      fields: { accountId: "string", lsn: "string", balance: "number" },
      key: ["lsn"],
      partitionKey: "accountId",
      color: "#14b8a6",
    },
    BalanceAdjusted: {
      doc: "Adds one transaction's `amount` to an account's cached balance.",
      fields: { txnId: "string", accountId: "string", amount: "number" },
      key: ["txnId"],
      partitionKey: "accountId",
      color: "#84cc16",
    },
    Statement: {
      doc: "One line on a customer's monthly statement, in the current layout with `currency`.",
      fields: { accountId: "string", lsn: "string", balance: "number", currency: "string" },
      key: ["lsn"],
      color: "#a855f7",
    },
    LegacyStatement: {
      doc: "One statement line in the layout from before the migration, with the account's `branch`.",
      fields: { accountId: "string", lsn: "string", balance: "number", branch: "string" },
      key: ["lsn"],
      color: "#f59e0b",
    },
    TransferRequested: {
      doc: "A customer asked to move money. The transfer service books it.",
      fields: { transferId: "string", accountId: "string", amount: "number" },
      key: ["transferId"],
      color: "#0ea5e9",
    },
    OutboxRow: {
      doc: "A row in the `outbox` table: an event the service owes the world, written in the same transaction as the transfer itself.",
      fields: { transferId: "string", accountId: "string", amount: "number" },
      key: ["transferId"],
      color: "#64748b",
    },
    TransferPosted: {
      doc: "A transfer is booked. Fraud monitoring and notifications read it.",
      fields: { transferId: "string", accountId: "string", amount: "number" },
      key: ["transferId"],
      color: "#f97316",
    },
    SearchDocUpserted: {
      doc: "Writes an account's document into the search index.",
      fields: { accountId: "string", lsn: "string", balance: "number" },
      key: ["lsn"],
      color: "#8b5cf6",
    },
    SearchDocRemoved: {
      doc: "Removes an account's document from the search index.",
      fields: { accountId: "string", lsn: "string" },
      key: ["lsn"],
      color: "#be123c",
    },
  },

  kinds: {
    AccountsConnector: {
      archetype: "source",
      title: "Accounts connector",
      doc: "Reads the database's write-ahead log and publishes an `AccountChanged` for every insert or update of an `accounts` row, in commit order. Two accounts are busy today.",
      glyph: "C",
      emits: [accountStream("acct-1", 2, 12), accountStream("acct-2", 2, 12)],
      whenBlocked: "wait",
    },

    TransactionsConnector: {
      archetype: "source",
      title: "Txn connector",
      doc: "Reads the write-ahead log and publishes a `TransactionInserted` for every new `transactions` row. When it restarts it re-reads from the last position it saved, so some rows go out a second time.",
      glyph: "C",
      emits: [
        {
          type: "TransactionInserted",
          every: 4,
          count: 16,
          duplicateChance: 0.25,
          payloads: [
            { weight: 3, values: { txnId: { seq: "txn-" }, accountId: "acct-1", amount: 2500 } },
            { weight: 2, values: { txnId: { seq: "txn-" }, accountId: "acct-2", amount: -900 } },
          ],
        },
      ],
      whenBlocked: "wait",
    },

    MigratedAccountsConnector: {
      archetype: "source",
      title: "Accounts connector",
      doc: "Publishes `AccountChanged` from the write-ahead log. Changes written before the migration are still being read, and they are version 1, with `branch` and no `currency`. Changes written since are version 2.",
      glyph: "C",
      emits: [
        {
          type: "AccountChanged",
          every: 6,
          count: 6,
          payloads: [{ version: 1, values: { accountId: "acct-7", lsn: { seq: "old/" }, balance: 4100, branch: "downtown" } }],
        },
        {
          type: "AccountChanged",
          every: 5,
          count: 10,
          payloads: [{ values: { accountId: "acct-9", lsn: { seq: "new/" }, balance: 5300, currency: "EUR" } }],
        },
      ],
      whenBlocked: "wait",
    },

    TransferApi: {
      archetype: "source",
      title: "Transfer API",
      doc: "Customers asking to move money. Publishes `TransferRequested`.",
      glyph: "A",
      emits: [
        {
          type: "TransferRequested",
          every: 5,
          count: 16,
          payloads: [
            { weight: 1, values: { transferId: { seq: "tr-" }, accountId: "acct-1", amount: 5000 } },
            { weight: 1, values: { transferId: { seq: "tr-" }, accountId: "acct-3", amount: 12000 } },
          ],
        },
      ],
      whenBlocked: "wait",
    },

    ChurningAccountsConnector: {
      archetype: "source",
      title: "Accounts connector",
      doc: "Publishes `AccountChanged` for inserts and updates, and an `AccountDeleted` tombstone when an account is closed and its row deleted.",
      glyph: "C",
      emits: [
        {
          type: "AccountChanged",
          every: 4,
          count: 12,
          payloads: [{ values: { accountId: { seq: "acct-" }, lsn: { seq: "up/" }, balance: 700, currency: "USD" } }],
        },
        { type: "AccountDeleted", every: 12, count: 4, payloads: [{ values: { accountId: { seq: "acct-" }, lsn: { seq: "del/" } } }] },
      ],
      whenBlocked: "wait",
    },

    WorkQueue: {
      archetype: "broker",
      delivery: "competing",
      title: "work queue",
      doc: "A work queue. Each change goes to whichever consumer is free next. Fast, but it pays no attention to which row a change belongs to.",
      glyph: "Q",
      capacity: 8,
      whenFull: "block",
    },

    ChangeTopic: {
      archetype: "broker",
      delivery: "partitioned",
      partitions: 4,
      title: "change topic",
      doc: "A topic split into 4 partitions by the row's primary key. Every change to one row lands in the same partition, and each partition goes to one consumer, in order.",
      glyph: "P",
      capacity: 8,
      whenFull: "block",
    },

    BalanceProjector: {
      archetype: "machine",
      title: "Balance projector",
      doc: "Copies an account's new `balance` into the balance cache. Large balances take longer, because it also refreshes the account's interest tier. It reads `accountId`, `lsn` and `balance`, which every version has.",
      glyph: "B",
      outputs: { out: "front" },
      workers: 1,
      recipes: [
        {
          consume: "AccountChanged",
          where: { field: "balance", above: 50000 },
          ticks: 9,
          emit: [{ port: "out", produce: "BalanceUpdated", copy: ["accountId", "lsn", "balance"] }],
        },
        { consume: "AccountChanged", ticks: 3, emit: [{ port: "out", produce: "BalanceUpdated", copy: ["accountId", "lsn", "balance"] }] },
      ],
      unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
    },

    TransactionProjector: {
      archetype: "machine",
      title: "Transaction projector",
      doc: "Turns each new transaction into a `BalanceAdjusted` for the balance cache.",
      glyph: "T",
      outputs: { out: "front" },
      workers: 1,
      recipes: [{ consume: "TransactionInserted", ticks: 2, emit: [{ port: "out", produce: "BalanceAdjusted", copy: ["txnId", "accountId", "amount"] }] }],
      unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
    },

    StatementWriter: {
      archetype: "machine",
      title: "Statement writer",
      doc: "Builds a statement line from an account change. It was rebuilt for the migration and copies `currency`, so it needs version 2. A version 1 change has no `currency`, and the writer parks it on its `dlq` side.",
      glyph: "W",
      outputs: { out: "front", dlq: "right" },
      workers: 1,
      recipes: [{ consume: "AccountChanged", ticks: 2, emit: [{ port: "out", produce: "Statement", copy: ["accountId", "lsn", "balance", "currency"] }] }],
      unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: { route: "dlq" } },
    },

    LegacyStatementWriter: {
      archetype: "machine",
      title: "Old statement writer",
      doc: "The statement writer as it was before the migration. It copies `branch` onto every line. Version 2 dropped `branch`, so the writer parks every version 2 change on its `dlq` side.",
      glyph: "L",
      outputs: { out: "front", dlq: "right" },
      workers: 1,
      recipes: [
        { consume: "AccountChanged", ticks: 2, emit: [{ port: "out", produce: "LegacyStatement", copy: ["accountId", "lsn", "balance", "branch"] }] },
      ],
      unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: { route: "dlq" } },
    },

    AccountUpcaster: {
      archetype: "machine",
      title: "Upcaster",
      doc: "Turns a version 1 `AccountChanged` into version 2. It fills `currency` with `USD`, the same default the migration gave existing rows. Version 2 changes pass straight through.",
      glyph: "U",
      outputs: { out: "front" },
      workers: 1,
      recipes: [
        {
          consume: "AccountChanged",
          where: { version: 1 },
          ticks: 1,
          emit: [{ port: "out", produce: "AccountChanged", copy: ["accountId", "lsn", "balance"], set: { currency: "USD" } }],
        },
        { consume: "AccountChanged", ticks: 0, emit: [{ forward: "out" }] },
      ],
      unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
    },

    DualWriteService: {
      archetype: "machine",
      title: "Dual-write service",
      doc: "Books the transfer in the ledger database, then publishes `TransferPosted` from memory as a second, separate write. If the process restarts between the two, the booking stays and the event is gone. Nothing durable remembers that it still owes a publish, so there is nothing to retry.",
      glyph: "D",
      outputs: { out: "front" },
      workers: 1,
      recipes: [{ consume: "TransferRequested", ticks: 3, emit: [{ port: "out", produce: "TransferPosted", copy: ["transferId", "accountId", "amount"] }] }],
      unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
    },

    OutboxService: {
      archetype: "machine",
      title: "Outbox service",
      doc: "Books the transfer and writes an `OutboxRow` in the same database transaction. Both commit or neither does. It never talks to the topic itself.",
      glyph: "O",
      outputs: { out: "front" },
      workers: 1,
      recipes: [{ consume: "TransferRequested", ticks: 3, emit: [{ port: "out", produce: "OutboxRow", copy: ["transferId", "accountId", "amount"] }] }],
      unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
    },

    OutboxRelay: {
      archetype: "machine",
      title: "Outbox connector",
      doc: "Reads `outbox` rows from the write-ahead log and publishes each as `TransferPosted`. A row stays in the log until the connector saves its position past it, so after a restart it reads the row again and publishes it again.",
      glyph: "R",
      outputs: { out: "front" },
      workers: 1,
      recipes: [{ consume: "OutboxRow", ticks: 2, emit: [{ port: "out", produce: "TransferPosted", copy: ["transferId", "accountId", "amount"] }] }],
      unmatched: "refuse",
      failures: { maxAttempts: 6, backoff: { fixed: 2 }, exhausted: "drop" },
    },

    SearchIndexer: {
      archetype: "machine",
      title: "Search indexer",
      doc: "Writes each changed account into the search index. It only knows `AccountChanged`. Anything else stops it at its door.",
      glyph: "I",
      outputs: { out: "front" },
      workers: 1,
      recipes: [{ consume: "AccountChanged", ticks: 2, emit: [{ port: "out", produce: "SearchDocUpserted", copy: ["accountId", "lsn", "balance"] }] }],
      unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
    },

    TombstoneRouter: {
      archetype: "machine",
      title: "tombstone router",
      doc: "Sends `AccountDeleted` tombstones out its left side and every other change straight on.",
      glyph: "Y",
      outputs: { deleted: "left", rest: "front" },
      workers: 1,
      recipes: [
        { consume: "AccountDeleted", ticks: 0, emit: [{ forward: "deleted" }] },
        { consume: "AccountChanged", ticks: 0, emit: [{ forward: "rest" }] },
      ],
      unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
    },

    IndexRemover: {
      archetype: "machine",
      title: "Index remover",
      doc: "Removes a deleted account's document from the search index.",
      glyph: "X",
      outputs: { out: "front" },
      workers: 1,
      recipes: [{ consume: "AccountDeleted", ticks: 2, emit: [{ port: "out", produce: "SearchDocRemoved", copy: ["accountId", "lsn"] }] }],
      unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
    },

    BalanceCache: {
      archetype: "sink",
      title: "Balance cache",
      doc: "A key-value cache of each account's current balance, read by the mobile app. Writing the same `lsn` twice is harmless.",
      glyph: "K",
      accepts: ["BalanceUpdated"],
      ticksPerEvent: 1,
      role: { kind: "external", dedupe: "idempotencyKey" },
    },

    InsertBalanceCache: {
      archetype: "sink",
      title: "Insert cache",
      doc: "Adds each `BalanceAdjusted` amount to the cached balance with a plain insert into its `adjustments` table. It does not check whether it has seen the transaction before.",
      glyph: "K",
      accepts: ["BalanceAdjusted"],
      ticksPerEvent: 1,
      role: { kind: "external", dedupe: "none" },
    },

    UpsertBalanceCache: {
      archetype: "sink",
      title: "Upsert cache",
      doc: "Adds each `BalanceAdjusted` amount with an upsert keyed on `txnId`. A transaction it has already applied changes nothing.",
      glyph: "K",
      accepts: ["BalanceAdjusted"],
      ticksPerEvent: 1,
      role: { kind: "external", dedupe: "idempotencyKey" },
    },

    StatementStore: {
      archetype: "sink",
      title: "Statement store",
      doc: "Keeps statement lines for the monthly statement run.",
      glyph: "S",
      accepts: ["Statement", "LegacyStatement"],
      ticksPerEvent: 1,
      role: { kind: "external", dedupe: "idempotencyKey" },
    },

    FraudMonitor: {
      archetype: "sink",
      title: "Fraud monitor",
      doc: "Scores every posted transfer. It skips a `transferId` it has already scored. A transfer it never hears about is never checked.",
      glyph: "F",
      accepts: ["TransferPosted"],
      ticksPerEvent: 1,
      role: { kind: "external", dedupe: "idempotencyKey" },
    },

    SearchIndex: {
      archetype: "sink",
      title: "Search index",
      doc: "The account search behind the support tool. Upserts and removals are keyed by `lsn`.",
      glyph: "S",
      accepts: ["SearchDocUpserted", "SearchDocRemoved"],
      ticksPerEvent: 1,
      role: { kind: "external", dedupe: "idempotencyKey" },
    },

    DeadLetterQueue: {
      archetype: "sink",
      title: "change DLQ",
      doc: "Where changes go when a consumer cannot read them. Each one is a row the downstream system never saw.",
      glyph: "D",
      ticksPerEvent: 1,
      role: { kind: "deadLetter" },
    },
  },
});

export default definePack({
  id: "cdc-ledger",
  title: "Ledger change capture",
  doc: "An invented bank ledger. Its database's write-ahead log feeds a balance cache, statements, fraud monitoring and search through change data capture.",
  catalog,
  scenarios: [
    {
      id: "one-row-in-order",
      title: "One row, in order",
      brief:
        "The connector publishes every change to the `accounts` table. The balance cache must see each account's changes in the order they were committed, or it ends up showing an old balance. One projector is too slow on its own, so use two.",
      debrief:
        "Partitioning by the row's primary key sent every change to one account through one projector, in order. A work queue hands each change to whichever projector is free, so one account's changes can finish out of order.",
      seed: 7,
      maxTicks: 130,
      map: [
        ".............",
        ".............",
        ".C.........K.",
        ".............",
        ".............",
      ],
      legend: { C: { kind: "AccountsConnector", facing: "east" }, K: { kind: "BalanceCache", facing: "east" } },
      unlocked: ["belt", "WorkQueue", "ChangeTopic", "BalanceProjector"],
      budget: { BalanceProjector: 2 },
      goals: [{ deliver: 24, type: "BalanceUpdated", at: "BalanceCache" }],
      constraints: [{ kind: "noLoss" }, { kind: "inOrder", at: "BalanceCache", per: "partitionKey" }],
      hints: [
        { when: { tick: 40 }, text: "Click the projector: large balances take it three times as long. Two projectors share the work." },
        { when: { on: "keyOutOfOrder" }, text: "An account's older balance arrived after a newer one. Which broker keeps one account's changes on one projector?" },
      ],
      solution: {
        map: [
          "....>B>>>v...",
          "....^....v...",
          "..>>P....>>..",
          "....v....^...",
          "....>B>>>^...",
        ],
        legend: { P: { kind: "ChangeTopic", facing: "east" }, B: { kind: "BalanceProjector", facing: "east" } },
      },
      counterexamples: [
        {
          why: "A work queue gives each change to whichever projector is free. A large balance keeps one projector busy while the account's next change finishes on the other, so the cache applies them out of order.",
          map: [
            "....>B>>>v...",
            "....^....v...",
            "..>>Q....>>..",
            "....v....^...",
            "....>B>>>^...",
          ],
          legend: { Q: { kind: "WorkQueue", facing: "east" }, B: { kind: "BalanceProjector", facing: "east" } },
        },
        {
          why: "One projector keeps every account in order but cannot keep up, so the connector falls behind and the cache is not caught up in time.",
          map: [
            ".............",
            ".............",
            "..>>>B>>>>>..",
            ".............",
            ".............",
          ],
          legend: { B: { kind: "BalanceProjector", facing: "east" } },
        },
      ],
    },

    {
      id: "apply-once",
      title: "Apply each transaction once",
      brief:
        "The transactions connector restarts now and then and publishes some rows a second time. Every transaction must move the cached balance exactly once. Pick how the balance cache writes.",
      debrief:
        "A connector that reads a log delivers at least once. The upsert keyed on `txnId` turned the second copy into a no-op. A plain insert would have moved the balance twice.",
      seed: 4,
      maxTicks: 400,
      map: [
        "............",
        ".C..........",
        "............",
      ],
      legend: { C: { kind: "TransactionsConnector", facing: "east" } },
      unlocked: ["belt", "TransactionProjector", "InsertBalanceCache", "UpsertBalanceCache"],
      budget: { TransactionProjector: 1, InsertBalanceCache: 1, UpsertBalanceCache: 1 },
      goals: [{ deliver: 16, type: "BalanceAdjusted" }],
      constraints: [{ kind: "noLoss" }, { kind: "noDuplicateEffects" }],
      hints: [
        { when: { tick: 30 }, text: "A cache is a building too. Place it at the end of the line, facing the way the changes flow." },
        { when: { on: "duplicateIgnored" }, text: "The cache saw a `txnId` it had already applied and skipped it. Click the transaction to see both copies." },
      ],
      solution: {
        map: [
          "............",
          "..>>T>>>>>K.",
          "............",
        ],
        legend: { T: { kind: "TransactionProjector", facing: "east" }, K: { kind: "UpsertBalanceCache", facing: "east" } },
      },
      counterexamples: [
        {
          why: "A plain insert applies the connector's second copy of a transaction again, so the account's balance moves twice.",
          map: [
            "............",
            "..>>T>>>>>K.",
            "............",
          ],
          legend: { T: { kind: "TransactionProjector", facing: "east" }, K: { kind: "InsertBalanceCache", facing: "east" } },
        },
      ],
    },

    {
      id: "new-column-old-rows",
      title: "A column comes, a column goes",
      brief:
        "A migration added `currency` to `accounts` and dropped `branch`. The connector is still publishing changes from before the migration (version 1) alongside new ones (version 2). Every change must reach the statement store as a line in the current layout, with `currency`, and the DLQ must stay empty.",
      debrief:
        "Adding a column broke no one who did not read it. Dropping `branch` broke the writer that copied it. The upcaster turned old changes into the new shape, with the same default the migration gave old rows, so one writer reads both versions. Keeping the old writer for old changes would have printed them in a layout that no longer exists.",
      seed: 6,
      maxTicks: 400,
      map: [
        "............",
        ".C........S.",
        "............",
        "............",
      ],
      legend: { C: { kind: "MigratedAccountsConnector", facing: "east" }, S: { kind: "StatementStore", facing: "east" } },
      unlocked: ["belt", "LegacyStatementWriter", "StatementWriter", "AccountUpcaster", "DeadLetterQueue"],
      budget: { LegacyStatementWriter: 1, StatementWriter: 1, AccountUpcaster: 1 },
      goals: [{ deliver: 16, type: "Statement", at: "StatementStore" }],
      constraints: [{ kind: "noLoss" }, { kind: "maxDeadLettered", n: 0 }],
      hints: [
        { when: { on: "failed" }, text: "Click the failed change: it names the field the writer copies and the change's version lacks. Open the event type to compare versions." },
        { when: { on: "stalled", kind: "StatementWriter" }, text: "A writer that cannot read a change sends it out its right side. With nothing there, it stops." },
      ],
      solution: {
        map: [
          "............",
          "..>U>>W>>>..",
          "............",
          "............",
        ],
        legend: { U: { kind: "AccountUpcaster", facing: "east" }, W: { kind: "StatementWriter", facing: "east" } },
      },
      counterexamples: [
        {
          why: "The old writer copies `branch`, which version 2 dropped, so every new change fails to read and lands in the DLQ.",
          map: [
            "............",
            "..>>>>L>>>..",
            "......v.....",
            "......D.....",
          ],
          legend: { L: { kind: "LegacyStatementWriter", facing: "east" }, D: { kind: "DeadLetterQueue", facing: "south" } },
        },
        {
          why: "The new writer copies `currency`, which version 1 changes do not have yet, so the old changes land in the DLQ.",
          map: [
            "............",
            "..>>>>W>>>..",
            "......v.....",
            "......D.....",
          ],
          legend: { W: { kind: "StatementWriter", facing: "east" }, D: { kind: "DeadLetterQueue", facing: "south" } },
        },
        {
          why: "Keeping the old writer for version 1 changes puts lines in the old layout on statements, with the dropped `branch` and no `currency`. Only version 2 changes become current statement lines.",
          map: [
            "............",
            "..>L>>>>>>..",
            "...>W>>>>^..",
            "............",
          ],
          legend: { L: { kind: "LegacyStatementWriter", facing: "east" }, W: { kind: "StatementWriter", facing: "east" } },
        },
        {
          why: "Sending version 1 changes from the new writer's DLQ side to the old writer still prints them in the old layout. Only version 2 changes become current statement lines.",
          map: [
            "............",
            "..>W>>>>>>..",
            "...>L>>>>^..",
            "............",
          ],
          legend: { W: { kind: "StatementWriter", facing: "east" }, L: { kind: "LegacyStatementWriter", facing: "east" } },
        },
      ],
    },

    {
      id: "outbox",
      title: "Publish from the log",
      brief:
        "The transfer service restarts now and then. Every transfer it books must reach fraud monitoring. One version of the service publishes the event itself after booking. The other writes an outbox row in the same transaction and lets a connector publish it.",
      debrief:
        "A dual write has a gap between the commit and the publish, and a restart in that gap loses the event. The outbox row commits with the transfer, so the connector can always read it again. Reading it again can publish twice, which is why fraud monitoring dedupes on `transferId`.",
      seed: 1,
      maxTicks: 500,
      map: [
        "............",
        ".A........F.",
        "............",
      ],
      legend: { A: { kind: "TransferApi", facing: "east" }, F: { kind: "FraudMonitor", facing: "east" } },
      unlocked: ["belt", "DualWriteService", "OutboxService", "OutboxRelay"],
      budget: { DualWriteService: 1, OutboxService: 1, OutboxRelay: 1 },
      faults: [
        // A restart between the commit and the publish. The dual write has nothing left to retry.
        { kinds: ["DualWriteService"], chance: 0.2, timing: "beforeEffect" },
        // A restart after publishing but before saving the log position: the connector publishes the row again.
        { kinds: ["OutboxRelay"], chance: 0.2, timing: "afterEffect" },
      ],
      goals: [{ deliver: 16, type: "TransferPosted", at: "FraudMonitor" }],
      constraints: [{ kind: "noLoss" }, { kind: "noDuplicateEffects" }],
      hints: [
        { when: { on: "dropped" }, text: "A transfer was booked but its event was lost. Click the transfer service to see why it cannot retry." },
        { when: { on: "duplicateIgnored" }, text: "The outbox connector published a row twice after a restart, and fraud monitoring skipped the copy." },
      ],
      solution: {
        map: [
          "............",
          "..>O>>R>>>..",
          "............",
        ],
        legend: { O: { kind: "OutboxService", facing: "east" }, R: { kind: "OutboxRelay", facing: "east" } },
      },
      counterexamples: [
        {
          why: "The dual-write service loses the event when it restarts between booking a transfer and publishing it, so fraud monitoring never sees that transfer.",
          map: [
            "............",
            "..>>>D>>>>..",
            "............",
          ],
          legend: { D: { kind: "DualWriteService", facing: "east" } },
        },
      ],
    },

    {
      id: "tombstones",
      title: "Closed accounts",
      brief:
        "Accounts are being closed. When a row is deleted, the connector publishes an `AccountDeleted` tombstone. The search indexer only understands `AccountChanged`. Keep the search index current, closed accounts included. A closed account must stay out of search, so its removal has to arrive after its last upsert.",
      debrief:
        "A tombstone is a change too, just without a row. Routing tombstones to their own handler removed closed accounts from search, and kept the indexer from stopping at the first one. Both branches still had to keep each account's changes in order, because an upsert that lands after its removal puts the closed account back.",
      seed: 2,
      maxTicks: 400,
      map: [
        "............",
        "............",
        ".C........S.",
        "............",
      ],
      legend: { C: { kind: "ChurningAccountsConnector", facing: "east" }, S: { kind: "SearchIndex", facing: "east" } },
      unlocked: ["belt", "SearchIndexer", "TombstoneRouter", "IndexRemover"],
      budget: { SearchIndexer: 1, TombstoneRouter: 1, IndexRemover: 1 },
      goals: [
        { deliver: 12, type: "SearchDocUpserted", at: "SearchIndex" },
        { deliver: 4, type: "SearchDocRemoved", at: "SearchIndex" },
      ],
      constraints: [{ kind: "noLoss" }, { kind: "inOrder", at: "SearchIndex", per: "partitionKey" }],
      hints: [
        { when: { tick: 60 }, text: "If the line stops, click the change waiting at the indexer's door. A tombstone is not an `AccountChanged`." },
      ],
      solution: {
        map: [
          "............",
          "...>>X>>v...",
          "..>Y>>I>>>..",
          "............",
        ],
        legend: {
          Y: { kind: "TombstoneRouter", facing: "east" },
          X: { kind: "IndexRemover", facing: "east" },
          I: { kind: "SearchIndexer", facing: "east" },
        },
      },
      counterexamples: [
        {
          why: "The indexer refuses the first tombstone, which blocks the line, so no change after it reaches the search index.",
          map: [
            "............",
            "............",
            "..>>>I>>>>..",
            "............",
          ],
          legend: { I: { kind: "SearchIndexer", facing: "east" } },
        },
        {
          why: "The indexer's branch is far longer than the remover's, so a closed account's removal reaches search before its upsert, and the upsert puts the closed account back.",
          map: [
            ">>>>>I>>>v..",
            "^.>>X>>>>v..",
            "^.Yv.....>..",
            "^<<<........",
          ],
          legend: {
            Y: { kind: "TombstoneRouter", facing: "east" },
            X: { kind: "IndexRemover", facing: "east" },
            I: { kind: "SearchIndexer", facing: "east" },
          },
        },
      ],
    },
  ],
});
