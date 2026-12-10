// An invented chat backend: connection gateways, a message log partitioned
// by conversation, delivery workers, the recipient's devices and a push
// provider for recipients who are offline.

import { defineCatalog, definePack } from "@event-factory/engine/author";

// A partition is a hash of the conversation id. A 2-partition log puts
// team-chat on partition 0 and book-club on 1. A 3-partition log gives
// team-chat, family and book-club one partition each, while a 2-partition log
// puts team-chat and family together on partition 0.
const twoChats = ["team-chat", "book-club"] as const;
const threeChats = ["team-chat", "family", "book-club"] as const;

/** One payload per chat and body: the chats mix evenly, with about one photo in three messages. */
const chatPayloads = (chats: readonly string[]) =>
  chats.flatMap((conversationId) => [
    { weight: 2, values: { conversationId, messageId: { seq: "m-" }, body: "text", presence: "online" } },
    { weight: 1, values: { conversationId, messageId: { seq: "m-" }, body: "photo", presence: "online" } },
  ] as const);

const catalog = defineCatalog({
  belt: {
    title: "stream",
    doc: "Carries events from one service to the next in the order they were put on it. One event per tile.",
    ticksPerTile: 1,
  },

  events: {
    MessageSent: {
      doc: "Someone pressed send. The gateway publishes it. `body` is `text` or `photo`. `presence` says whether the recipient has the app open right now, as the gateway's presence lookup saw it.",
      fields: { conversationId: "string", messageId: "string", body: ["text", "photo"], presence: ["online", "offline"] },
      key: ["messageId"],
      partitionKey: "conversationId",
      color: "#3b82f6",
    },
    MessageReady: {
      doc: "A message that is saved and ready to show on the recipient's screen.",
      fields: { conversationId: "string", messageId: "string", presence: ["online", "offline"] },
      key: ["messageId"],
      partitionKey: "conversationId",
      color: "#22c55e",
    },
    TypingStarted: {
      doc: "Someone in the chat started typing. It is worth showing for a few seconds and worth nothing after that.",
      fields: { conversationId: "string" },
      partitionKey: "conversationId",
      color: "#a855f7",
    },
  },

  kinds: {
    OneChatGateway: {
      archetype: "source",
      title: "Gateway (one chat)",
      doc: "Holds the sender's open connection and publishes `MessageSent` for each message. If the next service is busy, it waits.",
      glyph: "G",
      emits: [
        {
          type: "MessageSent",
          every: 5,
          count: 10,
          payloads: [
            { weight: 2, values: { conversationId: "alex-sam", messageId: { seq: "m-" }, body: "text", presence: "online" } },
            { weight: 1, values: { conversationId: "alex-sam", messageId: { seq: "m-" }, body: "photo", presence: "online" } },
          ],
        },
      ],
      whenBlocked: "wait",
    },

    GroupGateway: {
      archetype: "source",
      title: "Gateway (two chats)",
      doc: "Publishes `MessageSent` for two busy chats, team-chat and book-club. It holds one message at a time: if the next service cannot take it, the send fails and the message is lost.",
      glyph: "G",
      emits: [{ type: "MessageSent", every: 4, count: 24, payloads: chatPayloads(twoChats) }],
      whenBlocked: "drop",
    },

    EveningGateway: {
      archetype: "source",
      title: "Gateway (evening rush)",
      doc: "Publishes `MessageSent` for three chats, team-chat, family and book-club, in the evening rush. It holds one message at a time: if the next service cannot take it, the send fails and the message is lost.",
      glyph: "G",
      emits: [{ type: "MessageSent", every: 3, count: 48, payloads: chatPayloads(threeChats) }],
      whenBlocked: "drop",
    },

    TypingGateway: {
      archetype: "source",
      title: "Gateway (typing)",
      doc: "The three chats, plus a `TypingStarted` every time someone starts typing, which is far more often than anyone sends. If the next service is busy, it waits.",
      glyph: "G",
      emits: [
        { type: "MessageSent", every: 6, count: 16, payloads: chatPayloads(threeChats) },
        { type: "TypingStarted", every: 2, count: 48, payloads: threeChats.map((conversationId) => ({ values: { conversationId } })) },
      ],
      whenBlocked: "wait",
    },

    PresenceGateway: {
      archetype: "source",
      title: "Gateway (presence)",
      doc: "Publishes `MessageSent` for one chat. The recipient opens and closes the app, so `presence` is sometimes `offline`. If the next service is busy, it waits.",
      glyph: "G",
      emits: [
        {
          type: "MessageSent",
          every: 5,
          count: 12,
          payloads: [
            { weight: 2, values: { conversationId: "alex-sam", messageId: { seq: "m-" }, body: "text", presence: "online" } },
            { weight: 1, values: { conversationId: "alex-sam", messageId: { seq: "m-" }, body: "text", presence: "offline" } },
          ],
        },
      ],
      whenBlocked: "wait",
    },

    WorkQueue: {
      archetype: "broker",
      delivery: "competing",
      title: "work queue",
      doc: "A work queue. Each event goes to whichever linked worker is free next. Fast, but it does not care which chat an event belongs to.",
      glyph: "Q",
      capacity: 8,
      whenFull: "block",
    },

    MessageLog2: {
      archetype: "broker",
      delivery: "partitioned",
      partitions: 2,
      title: "2-partition log",
      doc: "A log split into 2 partitions by `conversationId`. Every event of one chat lands in the same partition, and each partition goes to one linked worker, in order. A worker with no partition sits idle.",
      glyph: "L",
      capacity: 8,
      whenFull: "block",
    },

    MessageLog3: {
      archetype: "broker",
      delivery: "partitioned",
      partitions: 3,
      title: "3-partition log",
      doc: "A log split into 3 partitions by `conversationId`. Every event of one chat lands in the same partition, and each partition goes to one linked worker, in order.",
      glyph: "L",
      capacity: 8,
      whenFull: "block",
    },

    DeviceTopic: {
      archetype: "broker",
      delivery: "fanout",
      title: "device topic",
      doc: "A topic. Every device the recipient is signed in on subscribes, and each one gets its own copy of every event.",
      glyph: "T",
      capacity: 4,
      whenFull: "block",
    },

    DeliveryWorker: {
      archetype: "machine",
      title: "delivery worker",
      doc: "Saves a sent message to its conversation and publishes `MessageReady`. A text takes 3 ticks. A photo takes 12, because the worker makes a thumbnail first. It saves a `TypingStarted` too before passing it on, which takes 3 ticks.",
      glyph: "W",
      outputs: { out: "front" },
      workers: 1,
      recipes: [
        {
          consume: "MessageSent",
          where: { field: "body", is: "photo" },
          ticks: 12,
          emit: [{ port: "out", produce: "MessageReady", copy: ["conversationId", "messageId", "presence"] }],
        },
        { consume: "MessageSent", ticks: 3, emit: [{ port: "out", produce: "MessageReady", copy: ["conversationId", "messageId", "presence"] }] },
        { consume: "TypingStarted", ticks: 3, emit: [{ forward: "out" }] },
      ],
      unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
    },

    TypeRouter: {
      archetype: "machine",
      title: "type router",
      doc: "Sends `TypingStarted` out its right side and everything else straight on. It reads only the event type, so it takes no time.",
      glyph: "R",
      outputs: { rest: "front", typing: "right" },
      workers: 1,
      recipes: [
        { consume: "TypingStarted", ticks: 0, emit: [{ forward: "typing" }] },
        { consume: "MessageSent", ticks: 0, emit: [{ forward: "rest" }] },
      ],
      unmatched: { route: "rest" },
      failures: { maxAttempts: 1, exhausted: "drop" },
    },

    PresenceRouter: {
      archetype: "machine",
      title: "presence router",
      doc: "Reads `presence` on each `MessageReady`. Offline goes out its right side, online goes straight on.",
      glyph: "R",
      outputs: { online: "front", offline: "right" },
      workers: 1,
      recipes: [
        { consume: "MessageReady", where: { field: "presence", is: "offline" }, ticks: 0, emit: [{ forward: "offline" }] },
        { consume: "MessageReady", ticks: 0, emit: [{ forward: "online" }] },
      ],
      unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
    },

    LiveConnection: {
      archetype: "machine",
      title: "live connection",
      doc: "Sends a `MessageReady` down the recipient's open connection. An offline recipient has no open connection, so the send goes nowhere and the message is lost.",
      glyph: "~",
      outputs: { out: "front" },
      workers: 1,
      recipes: [{ consume: "MessageReady", where: { field: "presence", is: "online" }, ticks: 1, emit: [{ forward: "out" }] }],
      unmatched: "drop",
      failures: { maxAttempts: 1, exhausted: "drop" },
    },

    PushSender: {
      archetype: "machine",
      title: "push sender",
      doc: "Asks the push provider to wake the recipient's phone. It only sends a `MessageReady` whose recipient is offline. A recipient with the app open is already looking at the chat, so the push sender throws that message away and it is lost.",
      glyph: "!",
      outputs: { out: "front" },
      workers: 1,
      recipes: [{ consume: "MessageReady", where: { field: "presence", is: "offline" }, ticks: 1, emit: [{ forward: "out" }] }],
      unmatched: "drop",
      failures: { maxAttempts: 1, exhausted: "drop" },
    },

    RecipientPhone: {
      archetype: "sink",
      title: "recipient's phone",
      doc: "The recipient's phone with the app open. It shows each message as it arrives, so messages that arrive out of order show out of order. It ignores a message it already shows.",
      glyph: "P",
      accepts: ["MessageReady", "TypingStarted"],
      ticksPerEvent: 1,
      role: { kind: "external", dedupe: "idempotencyKey" },
    },

    RecipientLaptop: {
      archetype: "sink",
      title: "recipient's laptop",
      doc: "The same recipient, signed in on a laptop too. It needs every message the phone gets.",
      glyph: "C",
      accepts: ["MessageReady", "TypingStarted"],
      ticksPerEvent: 1,
      role: { kind: "external", dedupe: "idempotencyKey" },
    },

    PushProvider: {
      archetype: "sink",
      title: "push provider",
      doc: "The phone maker's push service. It wakes a phone whose app is closed and shows a notification. Each push takes 3 ticks.",
      glyph: "N",
      accepts: ["MessageReady"],
      ticksPerEvent: 3,
      role: { kind: "external", dedupe: "idempotencyKey" },
    },
  },
});

export default definePack({
  id: "realtime-messaging",
  title: "Realtime messaging",
  doc: "An invented chat backend: gateways that hold each user's connection, a message log split by conversation, delivery workers, the recipient's devices, and push notifications for people who are offline.",
  catalog,
  scenarios: [
    {
      id: "every-device",
      title: "Every device gets the message",
      brief:
        "The recipient is signed in on a phone and a laptop. Both must show every message. A delivery worker turns `MessageSent` into `MessageReady`. A queue gives each event to one consumer. A topic gives it to all of them.",
      debrief:
        "A topic gives each device its own copy, so the phone and the laptop both show every message. A queue would have split the messages between them.",
      seed: 1,
      maxTicks: 400,
      map: [
        "..........P.",
        "............",
        ".G..........",
        "............",
        "..........C.",
      ],
      legend: {
        G: { kind: "OneChatGateway", facing: "east" },
        P: { kind: "RecipientPhone", facing: "east" },
        C: { kind: "RecipientLaptop", facing: "east" },
      },
      unlocked: ["belt", "DeliveryWorker", "WorkQueue", "DeviceTopic"],
      budget: { DeliveryWorker: 1 },
      goals: [
        { deliver: 10, type: "MessageReady", at: "RecipientPhone" },
        { deliver: 10, type: "MessageReady", at: "RecipientLaptop" },
      ],
      constraints: [{ kind: "noLoss" }],
      hints: [{ when: { on: "delivered", kind: "RecipientLaptop" }, text: "Count the messages on each device. Did both get all ten?" }],
      solution: {
        map: [
          ".....>>>>>..",
          ".....^......",
          "..>W>T......",
          ".....v......",
          ".....>>>>>..",
        ],
        legend: {
          W: { kind: "DeliveryWorker", facing: "east" },
          T: { kind: "DeviceTopic", facing: "east" },
        },
      },
      counterexamples: [
        {
          why: "A queue gives each message to one device, so the phone and the laptop each miss about half.",
          map: [
            ".....>>>>>..",
            ".....^......",
            "..>W>Q......",
            ".....v......",
            ".....>>>>>..",
          ],
          legend: {
            W: { kind: "DeliveryWorker", facing: "east" },
            Q: { kind: "WorkQueue", facing: "east" },
          },
        },
      ],
    },

    {
      id: "one-chat-in-order",
      title: "Keep each chat in order",
      brief:
        "Two chats are busy now, too busy for one delivery worker, and the gateway cannot hold a message for long. Run two workers in parallel, and get every message to the phone within 50 ticks of being sent. Photos take longer than texts, so watch the order: within a chat, messages must show in the order they were sent. Messages from different chats may interleave.",
      debrief:
        "The log sends every message of one chat to the same worker, in order, so a slow photo holds back only the messages behind it in its own chat. A queue hands the next message to whichever worker is free, so a quick text can overtake a slow photo.",
      seed: 2,
      maxTicks: 600,
      map: [
        ".............",
        ".............",
        ".G.........P.",
        ".............",
        ".............",
      ],
      legend: { G: { kind: "GroupGateway", facing: "east" }, P: { kind: "RecipientPhone", facing: "east" } },
      unlocked: ["belt", "DeliveryWorker", "WorkQueue", "MessageLog2"],
      budget: { DeliveryWorker: 2 },
      goals: [{ deliver: 24, type: "MessageReady", at: "RecipientPhone" }],
      constraints: [{ kind: "noLoss" }, { kind: "inOrder", at: "RecipientPhone", per: "partitionKey" }, { kind: "maxLatency", ticks: 50, type: "MessageReady" }],
      hints: [
        { when: { on: "keyOutOfOrder" }, text: "A text overtook a photo in the same chat. Which worker had each one?" },
        { when: { on: "dropped" }, text: "The gateway had nowhere to put a message, so the send failed. Is one worker keeping up?" },
      ],
      solution: {
        map: [
          "...>>W>>>>v..",
          "...^......v..",
          "..>L>>W>>>>..",
          ".............",
          ".............",
        ],
        legend: {
          L: { kind: "MessageLog2", facing: "east" },
          W: { kind: "DeliveryWorker", facing: "east" },
        },
      },
      counterexamples: [
        {
          why: "A queue hands each message to whichever worker is free, so a text overtakes a photo sent before it in the same chat.",
          map: [
            "...>>W>>>>v..",
            "...^......v..",
            "..>Q>>W>>>>..",
            ".............",
            ".............",
          ],
          legend: {
            Q: { kind: "WorkQueue", facing: "east" },
            W: { kind: "DeliveryWorker", facing: "east" },
          },
        },
        {
          why: "One worker keeps every chat in order but cannot keep up. The line backs up to the gateway and a send fails.",
          map: [
            ".............",
            ".............",
            "..>>>>W>>>>..",
            ".............",
            ".............",
          ],
          legend: { W: { kind: "DeliveryWorker", facing: "east" } },
        },
        {
          why: "A queue in front of one worker soaks up the backlog, so no send fails, but the one worker cannot keep up and messages wait too long.",
          map: [
            ".............",
            ".............",
            "..>Q>>W>>>>..",
            ".............",
            ".............",
          ],
          legend: {
            Q: { kind: "WorkQueue", facing: "east" },
            W: { kind: "DeliveryWorker", facing: "east" },
          },
        },
      ],
    },

    {
      id: "idle-worker",
      title: "The third worker",
      brief:
        "Evening rush: three chats, and messages come in faster than two workers can handle. You can run a third. Keep each chat in order, and get every message to the phone within 50 ticks of being sent.",
      debrief:
        "Each partition goes to one worker. On a 2-partition log a third worker has nothing to do, so more workers only help when the log has at least as many partitions.",
      seed: 3,
      maxTicks: 600,
      map: [
        ".............",
        ".............",
        ".G.........P.",
        ".............",
        ".............",
      ],
      legend: { G: { kind: "EveningGateway", facing: "east" }, P: { kind: "RecipientPhone", facing: "east" } },
      unlocked: ["belt", "DeliveryWorker", "WorkQueue", "MessageLog2", "MessageLog3"],
      budget: { DeliveryWorker: 3 },
      goals: [{ deliver: 48, type: "MessageReady", at: "RecipientPhone" }],
      constraints: [{ kind: "noLoss" }, { kind: "inOrder", at: "RecipientPhone", per: "partitionKey" }, { kind: "maxLatency", ticks: 50, type: "MessageReady" }],
      hints: [{ when: { tick: 60 }, text: "Click each worker. Is one of them never busy? Click the log to see which side owns which partition." }],
      solution: {
        map: [
          "...>>W>>>>v..",
          "...^......v..",
          "..>L>>W>>>>..",
          "...v......^..",
          "...>>W>>>>^..",
        ],
        legend: {
          L: { kind: "MessageLog3", facing: "east" },
          W: { kind: "DeliveryWorker", facing: "east" },
        },
      },
      counterexamples: [
        {
          why: "A 2-partition log gives its partitions to two workers. The third owns nothing and sits idle, so the other two fall behind.",
          map: [
            "...>>W>>>>v..",
            "...^......v..",
            "..>L>>W>>>>..",
            "...v......^..",
            "...>>W>>>>^..",
          ],
          legend: {
            L: { kind: "MessageLog2", facing: "east" },
            W: { kind: "DeliveryWorker", facing: "east" },
          },
        },
        {
          why: "A queue keeps all three workers busy, but a text overtakes a photo in the same chat.",
          map: [
            "...>>W>>>>v..",
            "...^......v..",
            "..>Q>>W>>>>..",
            "...v......^..",
            "...>>W>>>>^..",
          ],
          legend: {
            Q: { kind: "WorkQueue", facing: "east" },
            W: { kind: "DeliveryWorker", facing: "east" },
          },
        },
      ],
    },

    {
      id: "typing-lane",
      title: "Typing in its own lane",
      brief:
        "The app now shows when someone is typing, and there are three `TypingStarted` for every message. The gateway puts everything on one work queue. Every message must still reach the phone within 40 ticks of being sent. Typing indicators do not need saving, and they do not need the log.",
      debrief:
        "Typing indicators are worth nothing a few seconds later. In their own lane they skip the log and the workers, so they never stand in front of a message.",
      seed: 4,
      maxTicks: 600,
      map: [
        ".............",
        ".............",
        ".G>Q.......P.",
        ".............",
        ".............",
      ],
      legend: {
        G: { kind: "TypingGateway", facing: "east" },
        Q: { kind: "WorkQueue", facing: "east" },
        P: { kind: "RecipientPhone", facing: "east" },
      },
      unlocked: ["belt", "DeliveryWorker", "MessageLog3", "TypeRouter"],
      budget: { DeliveryWorker: 2, TypeRouter: 1 },
      goals: [{ deliver: 16, type: "MessageReady", at: "RecipientPhone" }],
      constraints: [{ kind: "noLoss" }, { kind: "maxLatency", ticks: 40, type: "MessageReady" }],
      hints: [{ when: { tick: 60 }, text: "Click a worker. How much of its time goes to typing indicators?" }],
      solution: {
        map: [
          ".......>W>v..",
          ".......^..v..",
          "....>R>L>W>..",
          ".....v....^..",
          ".....>>>>>^..",
        ],
        legend: {
          R: { kind: "TypeRouter", facing: "east" },
          L: { kind: "MessageLog3", facing: "east" },
          W: { kind: "DeliveryWorker", facing: "east" },
        },
      },
      counterexamples: [
        {
          why: "Typing indicators share the log and the workers with messages, so each message waits behind a pile of them.",
          map: [
            ".....>>W>>v..",
            ".....^....v..",
            "....>L>>W>>..",
            ".............",
            ".............",
          ],
          legend: {
            L: { kind: "MessageLog3", facing: "east" },
            W: { kind: "DeliveryWorker", facing: "east" },
          },
        },
        {
          why: "One worker right after the queue spends most of its time saving typing indicators, so messages wait in the queue behind them.",
          map: [
            ".............",
            ".............",
            "....W>>>>>>..",
            ".............",
            ".............",
          ],
          legend: { W: { kind: "DeliveryWorker", facing: "east" } },
        },
        {
          why: "Two workers on the queue still share their time between messages and typing indicators, so messages wait behind them.",
          map: [
            "...>>>>>>>v..",
            "...N......v..",
            "....W>>>>>>..",
            ".............",
            ".............",
          ],
          legend: {
            W: { kind: "DeliveryWorker", facing: "east" },
            N: { kind: "DeliveryWorker", facing: "north" },
          },
        },
      ],
    },

    {
      id: "push-when-offline",
      title: "Push only when offline",
      brief:
        "Sometimes the recipient has the app closed. The live connection can only reach an open app, and the push sender only wakes a closed one. Send online messages down the live connection and offline ones to the push sender. Lose none.",
      debrief:
        "Presence decides the path. An open app gets the message live, and a closed one gets a push. Sending everything one way either loses the offline messages or pushes people who are already looking at the chat.",
      seed: 5,
      maxTicks: 500,
      // The walls stop a stream from joining the phone's or the push provider's
      // input past the live connection or the push sender.
      map: [
        ".........#...",
        ".G......~>P..",
        ".........#...",
        "........S>N..",
      ],
      legend: {
        G: { kind: "PresenceGateway", facing: "east" },
        "~": { kind: "LiveConnection", facing: "east" },
        P: { kind: "RecipientPhone", facing: "east" },
        S: { kind: "PushSender", facing: "east" },
        N: { kind: "PushProvider", facing: "east" },
      },
      unlocked: ["belt", "DeliveryWorker", "PresenceRouter", "DeviceTopic"],
      budget: { DeliveryWorker: 1, PresenceRouter: 1 },
      goals: [
        { deliver: 9, type: "MessageReady", at: "RecipientPhone" },
        { deliver: 3, type: "MessageReady", at: "PushProvider" },
      ],
      constraints: [{ kind: "noLoss" }],
      hints: [
        { when: { on: "dropped", kind: "LiveConnection" }, text: "The live connection dropped a message: the recipient was offline. Click the message and read `presence`." },
        { when: { on: "dropped", kind: "PushSender" }, text: "The push sender threw a message away: the recipient had the app open. Click the message and read `presence`." },
      ],
      solution: {
        map: [
          ".............",
          "..>W>R>>.....",
          ".....v.......",
          ".....>>>.....",
        ],
        legend: {
          W: { kind: "DeliveryWorker", facing: "east" },
          R: { kind: "PresenceRouter", facing: "east" },
        },
      },
      counterexamples: [
        {
          why: "Without a router every message goes down the live connection, and the ones for an offline recipient are lost.",
          map: [
            ".............",
            "..>W>>>>.....",
            ".............",
            ".............",
          ],
          legend: { W: { kind: "DeliveryWorker", facing: "east" } },
        },
        {
          why: "Pushing every message sends the push sender messages for an app that is open, and it throws them away.",
          map: [
            ".............",
            "..>W>v.......",
            ".....v.......",
            ".....>>>.....",
          ],
          legend: { W: { kind: "DeliveryWorker", facing: "east" } },
        },
        {
          why: "A topic copies every message to both paths. The live connection loses the offline ones and the push sender throws away the online ones.",
          map: [
            ".............",
            "..>W>T>>.....",
            ".....v.......",
            ".....>>>.....",
          ],
          legend: {
            W: { kind: "DeliveryWorker", facing: "east" },
            T: { kind: "DeviceTopic", facing: "east" },
          },
        },
        {
          why: "A topic in front of the router pushes every message, so the push sender gets the ones the open app already shows live and throws them away.",
          map: [
            ".............",
            "..>WT>R>.....",
            "....v.v......",
            "....>>>>.....",
          ],
          legend: {
            W: { kind: "DeliveryWorker", facing: "east" },
            T: { kind: "DeviceTopic", facing: "east" },
            R: { kind: "PresenceRouter", facing: "east" },
          },
        },
      ],
    },
  ],
});
