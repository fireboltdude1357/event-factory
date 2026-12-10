// An invented payment provider that sends webhooks to a merchant. The provider
// signs each event, delivers it at least once, retries when the merchant's
// endpoint is slow or down, and does not promise order. The merchant answers,
// queues the work, and runs fulfillment.

import { defineCatalog, definePack } from "@event-factory/engine/author";

/** A v1 payment, the shape every level sends until the provider's v2 upgrade. */
const paymentV1 = (eventPrefix: string, orderPrefix = "ord-") =>
  ({ version: 1, values: { eventId: { seq: `${eventPrefix}evt-` }, orderId: { seq: orderPrefix }, amount: 4200, receiptEmail: "buyer@example.com" } }) as const;

const catalog = defineCatalog({
  belt: {
    title: "HTTPS request",
    doc: "Carries one event from one service to the next. One event per tile.",
    ticksPerTile: 2,
  },

  events: {
    PaymentSucceeded: {
      doc: "The provider charged the customer for an order. `eventId` is the provider's id for this event, and every delivery of the same event carries the same one. `amount` is in cents. v2 dropped `receiptEmail`, because from v2 on the provider emails the receipt itself.",
      version: 2,
      fields: { eventId: "string", orderId: "string", amount: "number" },
      versions: { 1: { eventId: "string", orderId: "string", amount: "number", receiptEmail: "string" } },
      key: ["eventId"],
      color: "#3b82f6",
    },
    CheckoutCompleted: {
      doc: "The customer finished the provider's checkout page. It carries `shipTo`, the address the merchant ships to. It can arrive before or after the order's `PaymentSucceeded`.",
      fields: { eventId: "string", orderId: "string", shipTo: "string" },
      key: ["eventId"],
      color: "#a855f7",
    },
    WebhookAcknowledged: {
      doc: "The merchant's `200 OK` to one delivery. A real provider waits a few seconds for it, counts a late reply as a failed delivery, and sends the event again later. Here a reply later than the level's limit loses the level on the spot, because that retry is the trouble you are avoiding.",
      fields: { eventId: "string" },
      key: ["eventId"],
      color: "#94a3b8",
    },
    OrderFulfilled: {
      doc: "The merchant's fulfillment ran for one paid order: stock reserved and the parcel booked. Keyed by the webhook's `eventId`.",
      fields: { eventId: "string", orderId: "string" },
      key: ["eventId"],
      color: "#22c55e",
    },
    ShipmentRequested: {
      doc: "The merchant asked the warehouse to ship a paid order to its `shipTo` address. It needs both the payment and the checkout.",
      fields: { orderId: "string", shipTo: "string" },
      key: ["orderId"],
      color: "#f59e0b",
    },
    ReceiptRequested: {
      doc: "The merchant asked its email service to send the customer a receipt. Only v1 payments need one, because from v2 on the provider sends it.",
      fields: { orderId: "string", receiptEmail: "string" },
      key: ["orderId"],
      color: "#ec4899",
    },
  },

  kinds: {
    Provider: {
      archetype: "source",
      title: "Payment provider",
      doc: "Sends a signed `PaymentSucceeded` webhook for each paid order. Delivery is at least once: about one event in four is sent twice. If the merchant's endpoint is busy, the provider waits.",
      glyph: "P",
      emits: [{ type: "PaymentSucceeded", every: 5, count: 12, duplicateChance: 0.25, payloads: [paymentV1("pay-")] }],
      whenBlocked: "wait",
    },

    CheckoutProvider: {
      archetype: "source",
      title: "Provider (2 events)",
      doc: "Sends `CheckoutCompleted` and `PaymentSucceeded` for each order. They travel separately, so the payment often overtakes its checkout. If the endpoint is busy, the provider waits.",
      glyph: "P",
      emits: [
        { type: "CheckoutCompleted", every: 7, count: 10, payloads: [{ values: { eventId: { seq: "chk-evt-" }, orderId: { seq: "ord-" }, shipTo: "12 Elm St" } }] },
        { type: "PaymentSucceeded", every: 4, count: 10, payloads: [paymentV1("pay-")] },
      ],
      whenBlocked: "wait",
    },

    BusyProvider: {
      archetype: "source",
      title: "Provider (busy day)",
      doc: "Sends a `PaymentSucceeded` every few seconds through a sale. If the merchant's queue is full, the provider waits.",
      glyph: "P",
      emits: [{ type: "PaymentSucceeded", every: 4, count: 20, payloads: [paymentV1("pay-")] }],
      whenBlocked: "wait",
    },

    UpgradingProvider: {
      archetype: "source",
      title: "Provider (v1 + v2)",
      doc: "The merchant moved its endpoint to API v2. New events arrive as v2. Events created before the upgrade keep their v1 shape on every retry, so for a while both arrive.",
      glyph: "P",
      emits: [
        { type: "PaymentSucceeded", every: 4, count: 12, payloads: [{ values: { eventId: { seq: "evt-" }, orderId: { seq: "ord-" }, amount: 4200 } }] },
        { type: "PaymentSucceeded", every: 11, count: 4, payloads: [paymentV1("old-", "old-ord-")] },
      ],
      whenBlocked: "wait",
    },

    JobQueue: {
      archetype: "broker",
      delivery: "competing",
      title: "job queue",
      doc: "The merchant's background job queue. Each job goes to one linked worker. It holds 20 jobs.",
      glyph: "Q",
      capacity: 20,
      whenFull: "block",
    },

    Fulfiller: {
      archetype: "machine",
      title: "fulfillment worker",
      doc: "Reserves stock and books the parcel for a paid order, then writes `OrderFulfilled`. It takes 8 ticks, because it calls the warehouse.",
      glyph: "F",
      outputs: { out: "front" },
      workers: 1,
      recipes: [{ consume: "PaymentSucceeded", ticks: 8, emit: [{ port: "out", produce: "OrderFulfilled", copy: ["eventId", "orderId"] }] }],
      unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
    },

    SlowEndpoint: {
      archetype: "machine",
      title: "endpoint (reply last)",
      doc: "Receives the webhook, runs fulfillment right there for 8 ticks, and only then sends `200 OK` out its left side. The provider waits on the reply the whole time.",
      glyph: "E",
      outputs: { out: "front", reply: "left" },
      workers: 1,
      recipes: [
        {
          consume: "PaymentSucceeded",
          ticks: 8,
          emit: [
            { port: "reply", produce: "WebhookAcknowledged", copy: ["eventId"] },
            { port: "out", produce: "OrderFulfilled", copy: ["eventId", "orderId"] },
          ],
        },
      ],
      unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
    },

    FastEndpoint: {
      archetype: "machine",
      title: "endpoint (reply first)",
      doc: "Receives the webhook, sends `200 OK` out its left side, and passes the event out its front for a worker to process. It takes 1 tick. If its front is blocked, it cannot take the next webhook.",
      glyph: "E",
      outputs: { out: "front", reply: "left" },
      workers: 1,
      recipes: [
        {
          consume: "PaymentSucceeded",
          ticks: 1,
          emit: [{ port: "reply", produce: "WebhookAcknowledged", copy: ["eventId"] }, { forward: "out" }],
        },
      ],
      unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
    },

    PatientFulfiller: {
      archetype: "machine",
      title: "fulfillment (waits)",
      doc: "Needs an order's payment and its checkout. Whichever arrives first waits up to 40 ticks for the other, then the two become a `ShipmentRequested`. One still alone after 40 ticks goes out its right side.",
      glyph: "J",
      outputs: { out: "front", late: "right" },
      workers: 1,
      recipes: [
        {
          consume: "PaymentSucceeded",
          join: { type: "CheckoutCompleted", on: "orderId", within: 40, expired: { route: "late" } },
          ticks: 2,
          emit: [{ port: "out", produce: "ShipmentRequested", copy: ["orderId", "shipTo"] }],
        },
      ],
      unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: { route: "late" } },
    },

    EagerFulfiller: {
      archetype: "machine",
      title: "fulfillment (no wait)",
      doc: "Needs an order's payment and its checkout, and assumes they arrive together. An event whose partner is not there within 2 ticks is given up on and goes out its right side.",
      glyph: "J",
      outputs: { out: "front", late: "right" },
      workers: 1,
      recipes: [
        {
          consume: "PaymentSucceeded",
          join: { type: "CheckoutCompleted", on: "orderId", within: 2, expired: { route: "late" } },
          ticks: 2,
          emit: [{ port: "out", produce: "ShipmentRequested", copy: ["orderId", "shipTo"] }],
        },
      ],
      unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: { route: "late" } },
    },

    RetryingClient: {
      archetype: "machine",
      title: "API client",
      doc: "Calls the fulfillment API for each paid order, 4 calls at a time. A failed call is tried again after 1 tick, 4 tries in all, then the order goes to the DLQ on its left side.",
      glyph: "C",
      outputs: { out: "front", dlq: "left" },
      workers: 4,
      recipes: [{ consume: "PaymentSucceeded", ticks: 2, emit: [{ port: "out", produce: "OrderFulfilled", copy: ["eventId", "orderId"] }] }],
      unmatched: "refuse",
      failures: { maxAttempts: 4, backoff: { fixed: 1 }, exhausted: { route: "dlq" } },
    },

    BreakerClient: {
      archetype: "machine",
      title: "API client + breaker",
      doc: "The same client with a circuit breaker. After 2 failed calls in a row it stops calling for 10 ticks and leaves new orders waiting in the queue. Then it tries one call. If that works, it carries on; if not, it waits again.",
      glyph: "C",
      outputs: { out: "front", dlq: "left" },
      workers: 4,
      recipes: [{ consume: "PaymentSucceeded", ticks: 2, emit: [{ port: "out", produce: "OrderFulfilled", copy: ["eventId", "orderId"] }] }],
      unmatched: "refuse",
      failures: { maxAttempts: 4, backoff: { fixed: 1 }, exhausted: { route: "dlq" }, breaker: { opensAfter: 2, cooldown: 10 } },
    },

    VersionRouter: {
      archetype: "machine",
      title: "version router",
      doc: "Reads the API version on each webhook. Sends v1 events out its left side and everything else straight on. It takes no time.",
      glyph: "V",
      outputs: { v1: "left", rest: "front" },
      workers: 1,
      recipes: [
        { consume: "PaymentSucceeded", where: { version: 1 }, ticks: 0, emit: [{ forward: "v1" }] },
        { consume: "PaymentSucceeded", ticks: 0, emit: [{ forward: "rest" }] },
      ],
      unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
    },

    HandlerV1: {
      archetype: "machine",
      title: "handler (v1 code)",
      doc: "The handler written for API v1. It fulfills the order out its right side and emails the receipt to `receiptEmail` out its front. An event without `receiptEmail` fails, and it goes to the DLQ on its left side.",
      glyph: "1",
      outputs: { receipt: "front", out: "right", dlq: "left" },
      workers: 1,
      recipes: [
        {
          consume: "PaymentSucceeded",
          ticks: 2,
          emit: [
            { port: "out", produce: "OrderFulfilled", copy: ["eventId", "orderId"] },
            { port: "receipt", produce: "ReceiptRequested", copy: ["orderId", "receiptEmail"] },
          ],
        },
      ],
      unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: { route: "dlq" } },
    },

    HandlerV2: {
      archetype: "machine",
      title: "handler (v2 code)",
      doc: "The handler written for API v2. It fulfills the order and sends no receipt, because on v2 the provider does. It only understands v2 events. Anything else goes to the DLQ on its right side.",
      glyph: "2",
      outputs: { out: "front", dlq: "right" },
      workers: 1,
      recipes: [
        { consume: "PaymentSucceeded", where: { version: 2 }, ticks: 2, emit: [{ port: "out", produce: "OrderFulfilled", copy: ["eventId", "orderId"] }] },
      ],
      unmatched: { route: "dlq" },
      failures: { maxAttempts: 1, exhausted: { route: "dlq" } },
    },

    PlainOrders: {
      archetype: "sink",
      title: "orders (plain insert)",
      doc: "Inserts a row and ships the order for every `OrderFulfilled` it gets. It never checks `eventId`, so a second delivery of the same event ships the order twice.",
      glyph: "O",
      accepts: ["OrderFulfilled"],
      ticksPerEvent: 1,
      role: { kind: "external", dedupe: "none" },
    },

    Orders: {
      archetype: "sink",
      title: "orders (unique id)",
      doc: "Stores each `OrderFulfilled` with its `eventId` in a unique column. An `eventId` it has already stored is skipped, so a redelivered webhook ships nothing.",
      glyph: "O",
      accepts: ["OrderFulfilled"],
      ticksPerEvent: 1,
      role: { kind: "external", dedupe: "idempotencyKey" },
    },

    Replies: {
      archetype: "sink",
      title: "provider (replies)",
      doc: "The provider's side of the connection, waiting for the merchant's `200 OK`. A real provider counts a late answer as a failed delivery and retries it. In this level a reply later than the limit breaks the rule and ends the run.",
      glyph: "R",
      accepts: ["WebhookAcknowledged"],
      ticksPerEvent: 1,
      role: { kind: "external", dedupe: "idempotencyKey" },
    },

    Warehouse: {
      archetype: "sink",
      title: "warehouse",
      doc: "Picks, packs and ships each `ShipmentRequested` to its `shipTo` address.",
      glyph: "W",
      accepts: ["ShipmentRequested"],
      ticksPerEvent: 1,
      role: { kind: "external", dedupe: "idempotencyKey" },
    },

    FulfillmentApi: {
      archetype: "sink",
      title: "fulfillment API",
      doc: "A third-party warehouse service. It takes the `eventId` as an idempotency key, so a repeated call books nothing new.",
      glyph: "A",
      accepts: ["OrderFulfilled"],
      ticksPerEvent: 1,
      role: { kind: "external", dedupe: "idempotencyKey" },
    },

    Mailer: {
      archetype: "sink",
      title: "email service",
      doc: "Sends each `ReceiptRequested` to the customer. It dedupes on the order id.",
      glyph: "M",
      accepts: ["ReceiptRequested"],
      ticksPerEvent: 1,
      role: { kind: "external", dedupe: "idempotencyKey" },
    },

    DeadLetterQueue: {
      archetype: "sink",
      title: "DLQ",
      doc: "Where an event goes once the merchant has given up on it. Someone on call replays these by hand.",
      glyph: "D",
      ticksPerEvent: 1,
      role: { kind: "deadLetter" },
    },
  },
});

export default definePack({
  id: "payment-webhooks",
  title: "Payment webhooks",
  doc: "An invented payment provider sends webhooks to a merchant: at least once, with retries, in no promised order. The merchant answers, queues the work and ships the orders.",
  catalog,
  scenarios: [
    {
      id: "same-event-twice",
      title: "The same event, twice",
      brief:
        "The payment provider sends a `PaymentSucceeded` webhook for every paid order. It delivers at least once, so some events arrive twice with the same `eventId`. Ship every order exactly once.",
      debrief:
        "A webhook can always arrive again. Keying the orders table on the provider's `eventId` turned every redelivery into a no-op, so each order shipped once however many times its webhook arrived.",
      seed: 1,
      maxTicks: 600,
      map: [
        "............",
        ".P..........",
        "............",
      ],
      legend: { P: { kind: "Provider", facing: "east" } },
      unlocked: ["belt", "Fulfiller", "PlainOrders", "Orders"],
      budget: { Fulfiller: 1, PlainOrders: 1, Orders: 1 },
      goals: [{ deliver: 12, type: "OrderFulfilled" }],
      constraints: [{ kind: "noLoss" }, { kind: "noDuplicateEffects" }],
      hints: [
        { when: { tick: 40 }, text: "Click the provider: about one event in four is sent twice. Click each kind of orders table to see what it does with a repeat." },
        { when: { on: "duplicateIgnored" }, text: "The orders table saw an `eventId` it already had and skipped it. That is the redelivery doing no harm." },
      ],
      solution: {
        map: [
          "............",
          "..>>F>>>>O..",
          "............",
        ],
        legend: { F: { kind: "Fulfiller", facing: "east" }, O: { kind: "Orders", facing: "east" } },
      },
      counterexamples: [
        {
          why: "A plain insert writes a second row for a redelivered event, so that order ships twice.",
          map: [
            "............",
            "..>>F>>>>O..",
            "............",
          ],
          legend: { F: { kind: "Fulfiller", facing: "east" }, O: { kind: "PlainOrders", facing: "east" } },
        },
      ],
    },

    {
      id: "reply-first",
      title: "Reply first, work later",
      brief:
        "It is a busy day: the provider sends a webhook every 4 ticks, waits for your `200 OK`, and gives up on a delivery whose reply takes more than 10 ticks. The fulfillment worker takes 8 ticks per order. Reply to every webhook in time and still fulfill every order.",
      debrief:
        "The endpoint answered in one tick and put the slow work on a queue. The provider never waited, and the worker caught up at its own pace. Replying only after the work makes every webhook wait for the ones in front of it.",
      seed: 2,
      maxTicks: 600,
      map: [
        "...R.........",
        ".P.....F>>>>O",
        ".............",
      ],
      legend: {
        P: { kind: "BusyProvider", facing: "east" },
        R: { kind: "Replies", facing: "north" },
        F: { kind: "Fulfiller", facing: "east" },
        O: { kind: "Orders", facing: "east" },
      },
      unlocked: ["belt", "SlowEndpoint", "FastEndpoint", "JobQueue"],
      budget: { SlowEndpoint: 1, FastEndpoint: 1 },
      goals: [
        { deliver: 20, type: "WebhookAcknowledged", at: "Replies" },
        { deliver: 20, type: "OrderFulfilled", at: "Orders" },
      ],
      constraints: [{ kind: "noLoss" }, { kind: "maxLatency", ticks: 10, type: "WebhookAcknowledged" }],
      hints: [
        { when: { tick: 30 }, text: "An endpoint replies out its left side. The provider waits for the reply in the box above the line." },
        { when: { on: "stalled", kind: "FastEndpoint" }, text: "The endpoint cannot hand off its event, so it cannot take the next webhook. Something between it and the worker could hold the backlog." },
      ],
      solution: {
        map: [
          ".............",
          "..>E>Q>......",
          ".............",
        ],
        legend: {
          E: { kind: "FastEndpoint", facing: "east" },
          Q: { kind: "JobQueue", facing: "east" },
        },
      },
      counterexamples: [
        {
          why: "Fulfilling before replying holds each reply for the 8 ticks of work, plus the work ahead of it, so the replies come too late.",
          map: [
            ".............",
            "..>Ev........",
            "....>>>>>>>^.",
          ],
          legend: { E: { kind: "SlowEndpoint", facing: "east" } },
        },
        {
          why: "Replying first is not enough with no queue: the worker blocks the endpoint, and the next webhook waits for its reply.",
          map: [
            ".............",
            "..>E>>>......",
            ".............",
          ],
          legend: { E: { kind: "FastEndpoint", facing: "east" } },
        },
        {
          why: "A longer belt holds a few more events, but not a busy day's backlog. The endpoint still blocks, and the replies come late.",
          map: [
            "....>v.......",
            "..v^^v>......",
            "..>E^>^......",
          ],
          legend: { E: { kind: "FastEndpoint", facing: "east" } },
        },
        {
          why: "A queue in front of an endpoint that replies last only moves the wait. The provider's clock started when it sent the webhook.",
          map: [
            ".............",
            "..QEv........",
            "....>>>>>>>^.",
          ],
          legend: { Q: { kind: "JobQueue", facing: "east" }, E: { kind: "SlowEndpoint", facing: "east" } },
        },
      ],
    },

    {
      id: "payment-before-checkout",
      title: "Payment before checkout",
      brief:
        "Shipping needs the order's payment and its checkout, which carries the address. The provider does not promise order, and the payment often arrives first. Ship all ten orders and send none to the DLQ.",
      debrief:
        "Webhooks arrive in any order. Holding the first event until its partner came turned a race into a short wait, and every order shipped. Code that assumes the checkout is already there fails whenever the payment wins.",
      seed: 3,
      maxTicks: 600,
      map: [
        "............",
        ".P........W.",
        "......D.....",
      ],
      legend: {
        P: { kind: "CheckoutProvider", facing: "east" },
        W: { kind: "Warehouse", facing: "east" },
        D: { kind: "DeadLetterQueue", facing: "south" },
      },
      unlocked: ["belt", "PatientFulfiller", "EagerFulfiller"],
      budget: { PatientFulfiller: 1, EagerFulfiller: 1 },
      goals: [{ deliver: 10, type: "ShipmentRequested", at: "Warehouse" }],
      constraints: [{ kind: "noLoss" }, { kind: "maxDeadLettered", n: 0 }],
      hints: [
        { when: { tick: 20 }, text: "Click a fulfillment building: its tray shows events waiting for their partner, and the bar shows how long each will wait." },
        { when: { on: "expired" }, text: "An event's partner did not come in time. How long could it have waited?" },
      ],
      solution: {
        map: [
          "............",
          "..>>>>J>>>..",
          "............",
        ],
        legend: { J: { kind: "PatientFulfiller", facing: "east" } },
      },
      counterexamples: [
        {
          why: "Fulfillment that assumes the checkout is already there gives up on every payment that overtook it.",
          map: [
            "............",
            "..>>>>J>>>..",
            "............",
          ],
          legend: { J: { kind: "EagerFulfiller", facing: "east" } },
        },
      ],
    },

    {
      id: "fulfillment-outage",
      title: "When fulfillment goes down",
      brief:
        "The fulfillment API will be down for a while during the sale. Fulfill every order within 55 ticks of its payment, and send no order to the DLQ.",
      debrief:
        "During the outage the breaker stopped calling, so orders waited in the queue instead of using up their retries. When the API came back, they all went through. Without it, the client kept calling a dead API, and every order that ran out of tries landed in the DLQ.",
      seed: 4,
      maxTicks: 900,
      map: [
        ".............",
        ".PQ.........A",
        ".............",
        ".............",
        ".............",
      ],
      legend: {
        P: { kind: "BusyProvider", facing: "east" },
        Q: { kind: "JobQueue", facing: "east" },
        A: { kind: "FulfillmentApi", facing: "east" },
      },
      unlocked: ["belt", "RetryingClient", "BreakerClient", "DeadLetterQueue"],
      budget: { RetryingClient: 1, BreakerClient: 1, DeadLetterQueue: 1 },
      faults: [{ kinds: ["RetryingClient", "BreakerClient"], timing: "beforeEffect", during: { from: 44, until: 68 } }],
      goals: [{ deliver: 20, type: "OrderFulfilled", at: "FulfillmentApi" }],
      constraints: [{ kind: "noLoss" }, { kind: "maxDeadLettered", n: 0 }, { kind: "maxLatency", ticks: 55, type: "OrderFulfilled" }],
      hints: [
        { when: { on: "failed" }, text: "The fulfillment API is down. Every call fails until it comes back." },
        { when: { on: "breakerOpened" }, text: "The breaker is open: the client stopped calling, and new orders wait in the queue." },
      ],
      solution: {
        map: [
          "..........D..",
          "...>>>>>>>C>.",
          ".............",
          ".............",
          ".............",
        ],
        legend: { C: { kind: "BreakerClient", facing: "east" }, D: { kind: "DeadLetterQueue", facing: "north" } },
      },
      counterexamples: [
        {
          why: "Without a breaker, the client keeps calling the dead API. Orders use up their four tries during the outage and go to the DLQ.",
          map: [
            "..........D..",
            "...>>>>>>>C>.",
            ".............",
            ".............",
            ".............",
          ],
          legend: { C: { kind: "RetryingClient", facing: "east" }, D: { kind: "DeadLetterQueue", facing: "north" } },
        },
        {
          why: "A long enough detour holds every order until the API is back, so none runs out of tries, but every order is late.",
          map: [
            "..........D..",
            "...v.....>C>.",
            "...v>>>>>^...",
            "...v^<<<<<<<<",
            "...>>>>>>>>>^",
          ],
          legend: { C: { kind: "RetryingClient", facing: "east" }, D: { kind: "DeadLetterQueue", facing: "north" } },
        },
      ],
    },

    {
      id: "api-upgrade",
      title: "The v2 upgrade",
      brief:
        "You moved your endpoint to the provider's API v2. v2 dropped `receiptEmail`, because the provider now emails receipts itself. Events created before the upgrade still arrive as v1, and those customers still need your receipt. Fulfill all sixteen orders, send the four v1 receipts, and send nothing to the DLQ.",
      debrief:
        "An API upgrade does not happen at one instant. The router sent each event to the code written for its version, so the old handler never saw a payment without `receiptEmail` and the new one never saw a v1 payment.",
      seed: 5,
      maxTicks: 600,
      map: [
        ".............",
        "............M",
        ".............",
        ".P..........O",
        ".............",
      ],
      legend: {
        P: { kind: "UpgradingProvider", facing: "east" },
        M: { kind: "Mailer", facing: "east" },
        O: { kind: "Orders", facing: "east" },
      },
      unlocked: ["belt", "VersionRouter", "HandlerV1", "HandlerV2", "DeadLetterQueue"],
      budget: { VersionRouter: 1, HandlerV1: 1, HandlerV2: 1, DeadLetterQueue: 1 },
      goals: [
        { deliver: 16, type: "OrderFulfilled", at: "Orders" },
        { deliver: 4, type: "ReceiptRequested", at: "Mailer" },
      ],
      constraints: [{ kind: "noLoss" }, { kind: "maxDeadLettered", n: 0 }],
      hints: [
        { when: { on: "deadLettered" }, text: "Click the event in the DLQ. Its version tells you which handler could not read it." },
      ],
      solution: {
        map: [
          ".............",
          "...>>>1>>>>>.",
          "...^..v......",
          "..>V>2>>>>>>.",
          ".............",
        ],
        legend: {
          V: { kind: "VersionRouter", facing: "east" },
          "1": { kind: "HandlerV1", facing: "east" },
          "2": { kind: "HandlerV2", facing: "east" },
        },
      },
      counterexamples: [
        {
          why: "The v1 handler alone copies `receiptEmail`, which v2 events no longer have, so every v2 payment fails and goes to the DLQ.",
          map: [
            "......D......",
            "..>>>>1>>>>>.",
            "..^...v......",
            "..^...>>>>>>.",
            ".............",
          ],
          legend: { "1": { kind: "HandlerV1", facing: "east" }, D: { kind: "DeadLetterQueue", facing: "north" } },
        },
        {
          why: "The v2 handler alone does not understand the v1 events still being redelivered, so it sends them to the DLQ.",
          map: [
            ".............",
            ".............",
            ".............",
            "..>>>2>>>>>>.",
            ".....D.......",
          ],
          legend: { "2": { kind: "HandlerV2", facing: "east" }, D: { kind: "DeadLetterQueue", facing: "south" } },
        },
      ],
    },
  ],
});
