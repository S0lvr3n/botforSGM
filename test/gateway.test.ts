import { test, expect } from "bun:test";
import { Database } from "bun:sqlite";

import { Store } from "../src/store";
class MockSocket extends EventTarget {
  static current: MockSocket;
  static OPEN = 1;
  readyState = 1;
  sent: { op: number; d: unknown }[] = [];
  constructor(public url: string) {
    super();
    MockSocket.current = this;
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  receive(op: number, d: unknown, t?: string, s?: number) {
    this.dispatchEvent(
      new MessageEvent("message", { data: JSON.stringify({ op, d, t, s }) }),
    );
  }
  close() {}
}

test("Gateway identifies, commits sequence with log, resumes after restart and ignores replays", async () => {
  const { DiscordGateway } = await import("../src/gateway");
  const db = new Database(":memory:");
  const guild = "111111111111111111";
  const env = {
    GUILD_ID: guild,
    LOG_CHANNEL_ID: guild,
    DISCORD_TOKEN: "test",
  } as import("../src/types").Env;
  const original = {
    WebSocket: globalThis.WebSocket,
    fetch: globalThis.fetch,
  };
  const posts: string[] = [];
  Object.assign(globalThis, {
    WebSocket: MockSocket,
    fetch: async (_: string, init: RequestInit) => {
      posts.push(String(init.body));
      return new Response(null, { status: 204 });
    },
  });
  const gateways: InstanceType<typeof DiscordGateway>[] = [];
  try {
    const start = async () => {
      const gateway = new DiscordGateway(env, new Store(db));
      gateways.push(gateway);
      await gateway.tick();
      const socket = MockSocket.current;
      socket.receive(10, { heartbeat_interval: 41250 });
      return socket;
    };
    const first = await start();
    expect(first.sent[0]).toMatchObject({ op: 2, d: { intents: 647 } });
    first.receive(
      0,
      { session_id: "a", resume_gateway_url: "wss://gateway.discord.gg" },
      "READY",
      1,
    );
    const member = { guild_id: guild, user: { id: "user", username: "Alice" } };
    first.receive(0, member, "GUILD_MEMBER_REMOVE", 2);
    await gateways.at(-1)!.tick();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toContain("Member left");
    await gateways[0]!.stop();
    const second = await start();
    expect(second.sent[0]).toMatchObject({
      op: 6,
      d: { session_id: "a", seq: 2 },
    });
    second.receive(0, member, "GUILD_MEMBER_REMOVE", 2);
    second.receive(0, {}, "RESUMED", 3);
    second.receive(1, null);
    expect(second.sent[1]).toEqual({ op: 1, d: 3 });
    second.receive(11, null);
    await gateways.at(-1)!.tick();
    expect(posts).toHaveLength(1);
  } finally {
    await Promise.all(gateways.map((gateway) => gateway.stop()));
    Object.assign(globalThis, original);
    db.close();
  }
});

test("shutdown interrupts a pending retry and preserves it for restart", async () => {
  const { DiscordGateway } = await import("../src/gateway");
  const db = new Database(":memory:");
  const store = new Store(db);
  const env = {
    GUILD_ID: "111111111111111111",
    LOG_CHANNEL_ID: "111111111111111111",
    DISCORD_TOKEN: "test",
  };
  const original = { WebSocket: globalThis.WebSocket, fetch: globalThis.fetch };
  Object.assign(globalThis, {
    WebSocket: MockSocket,
    fetch: async () => Response.json({ retry_after: 60 }, { status: 429 }),
  });
  const bot = new DiscordGateway(env, store);
  try {
    await bot.tick();
    const socket = MockSocket.current;
    socket.receive(
      0,
      { session_id: "s", resume_gateway_url: "wss://gateway.discord.gg" },
      "READY",
      1,
    );
    socket.receive(
      0,
      { guild_id: env.GUILD_ID, user: { id: "user" } },
      "GUILD_MEMBER_REMOVE",
      2,
    );
    // Allow the rate-limit response to schedule its retry.
    await Bun.sleep(10);
    expect(store.next()!.due).toBeGreaterThan(Date.now() + 50000);
    const started = Date.now();
    await bot.stop();
    expect(Date.now() - started).toBeLessThan(1000);
    expect(new Store(db).next()!.record.embed.title).toBe("Member left");
    expect(store.get<{ sequence: number }>("session")!.sequence).toBe(2);
  } finally {
    await bot.stop();
    Object.assign(globalThis, original);
    db.close();
  }
});
