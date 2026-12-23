import { test, expect } from "bun:test";
import { Database } from "bun:sqlite";
import { settings } from "../src/config";
import { Store } from "../src/store";
import { deliver } from "../src/delivery";
import { renderEmbed } from "../src/embeds";
import type { Env, LogRecord } from "../src/types";

const channel = "123456789012345678";
const env = {
  GUILD_ID: channel,
  LOG_CHANNEL_ID: channel,
  DISCORD_TOKEN: "test",
} as Env;
const record: LogRecord = {
  category: "join",
  id: "unique",
  embed: renderEmbed("join", "Example", "Member joined", "example"),
};

test("routing defaults to private metadata and restricts webhook endpoints", () => {
  const config = settings(env);
  expect(config.ignoredChannelIds.has(channel)).toBeTrue();
  expect(config.logMessageContent).toBeFalse();
  expect(() =>
    settings({ ...env, JOIN_WEBHOOK_URL: "https://other.invalid/" }),
  ).toThrow();
  expect(() => settings({ ...env, LOG_CHANNEL_ID: "" })).toThrow();
});

test("webhook overrides channel without exposing bot token; honors rate limit", async () => {
  const config = settings({
    ...env,
    JOIN_WEBHOOK_URL: `https://discord.com/api/webhooks/${channel}/test`,
  });
  let request: Request | undefined;
  const result = await deliver(
    record,
    config.destinations.join,
    "private",
    async (url, init) => {
      request = new Request(url, init);
      return Response.json({ retry_after: 1.2 }, { status: 429 });
    },
  );
  expect(request!.headers.has("authorization")).toBeFalse();
  expect(await request!.json()).toMatchObject({
    username: "Member Join Logs",
    allowed_mentions: { parse: [] },
  });
  expect(result.retryMs).toBe(1200);
});

test("channel posts authenticate and disable mentions", async () => {
  let request: Request | undefined;
  const result = await deliver(
    record,
    { channel },
    "test",
    async (url, init) => {
      request = new Request(url, init);
      return new Response(null, { status: 204 });
    },
  );
  expect(request!.headers.get("authorization")).toBe("Bot test");
  expect(await request!.json()).toEqual({
    embeds: [record.embed],
    allowed_mentions: { parse: [] },
  });
  expect(result.status).toBe(204);
});

test("SQLite cache, recovery, queue deduplication and retention", () => {
  const db = new Database(":memory:");
  const store = new Store(db);
  store.set("message:1", "old", 20);
  store.set("message:2", "new", 60);
  store.set("voice:123", "value");
  store.set("voice:1234", "other");
  store.deletePrefix("voice:123");
  expect(store.get("voice:1234")).toBeUndefined();
  store.maintain(1);
  expect(store.get("message:1")).toBeUndefined();
  expect(store.get("message:2")).toBe("new");
  const session = {
    id: "session",
    resumeUrl: "wss://gateway.discord.gg",
    sequence: 3,
  };
  store.saveDispatch(session, [record, record]);
  const recovered = new Store(db);
  expect(recovered.get("session")).toEqual(session);
  expect(recovered.next()?.record).toEqual(record);
  recovered.retry(record.id, 100, false);
  expect(recovered.next()?.attempts).toBe(1);
  recovered.complete(record.id);
  recovered.saveDispatch(session, [record]);
  expect(recovered.next()).toBeUndefined();
  db.close();
});

test("SQLite transactions roll back cache, sequence and queued logs together", () => {
  const db = new Database(":memory:");
  const store = new Store(db);
  try {
    expect(() =>
      store.transaction(() => {
        store.set("message:1", "cached");
        store.saveDispatch(
          { id: "s", resumeUrl: "wss://gateway.discord.gg", sequence: 1 },
          [record],
        );
        throw new Error("dispatch failed");
      }),
    ).toThrow("dispatch failed");
    expect(store.get("message:1")).toBeUndefined();
    expect(store.get("session")).toBeUndefined();
    expect(store.next()).toBeUndefined();
  } finally {
    db.close();
  }
});
