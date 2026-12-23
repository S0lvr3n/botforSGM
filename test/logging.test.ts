import { describe, expect, test } from "bun:test";
import {
  categoryColors,
  escapeMarkdown,
  renderEmbed,
  truncate,
} from "../src/embeds";
import { handleDispatch } from "../src/logging";
import { categories } from "../src/types";
import type { Cache, Embed, LoggerConfig, LogRecord } from "../src/types";

class MemoryCache implements Cache {
  entries = new Map<string, { value: unknown; expiresAt?: number }>();
  now = Date.parse("2026-01-01T00:00:00Z");

  get<T>(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt !== undefined && entry.expiresAt <= this.now) {
      this.entries.delete(key);
      return undefined;
    }
    return structuredClone(entry.value) as T;
  }
  set<T>(key: string, value: T, ttlSeconds?: number): void {
    this.entries.set(key, {
      value: structuredClone(value),
      ...(ttlSeconds === undefined
        ? {}
        : { expiresAt: this.now + ttlSeconds * 1000 }),
    });
  }
  delete(key: string): void {
    this.entries.delete(key);
  }
  deletePrefix(prefix: string): void {
    for (const key of this.entries.keys())
      if (key.startsWith(prefix)) this.entries.delete(key);
  }
  advance(seconds: number): void {
    this.now += seconds * 1000;
  }
  dump(): string {
    return JSON.stringify([...this.entries]);
  }
}

function setup(overrides: Partial<LoggerConfig> = {}) {
  const cache = new MemoryCache();
  const config: LoggerConfig = {
    guildId: "guild",
    guildName: "Configured guild",
    messageCacheTtlSeconds: 60,
    logMessageContent: false,
    ignoredChannelIds: new Set(["log", "ignored"]),
    ...overrides,
  };
  const send = (event: string, payload: Record<string, unknown> = {}) =>
    handleDispatch(event, { guild_id: "guild", ...payload }, cache, config);
  const bootstrap = (payload: Record<string, unknown> = {}) =>
    send("GUILD_CREATE", {
      id: "guild",
      name: "My guild",
      channels: [
        { id: "text", name: "general", type: 0 },
        { id: "a", name: "Lounge", type: 2 },
        { id: "b", name: "Gaming", type: 2 },
        { id: "parent", name: "Category", type: 4 },
      ],
      roles: [{ id: "r", name: "Regular" }],
      voice_states: [],
      ...payload,
    });
  const audit = (action_type: number, payload: Record<string, unknown> = {}) =>
    send("GUILD_AUDIT_LOG_ENTRY_CREATE", {
      id: "1750000000000000000",
      action_type,
      user_id: "moderator",
      target_id: "user",
      ...payload,
    });
  return { cache, config, send, bootstrap, audit };
}

function only(records: LogRecord[]): LogRecord {
  expect(records).toHaveLength(1);
  expect(records).not.toBeInstanceOf(Promise);
  return records[0]!;
}

function expectLimits(embed: Embed): void {
  expect(embed.title.length).toBeLessThanOrEqual(256);
  expect(embed.description.length).toBeLessThanOrEqual(4096);
  expect(embed.footer.text.length).toBeLessThanOrEqual(2048);
  expect(embed.fields?.length ?? 0).toBeLessThanOrEqual(25);
  let total =
    embed.title.length + embed.description.length + embed.footer.text.length;
  for (const field of embed.fields ?? []) {
    expect(field.name.length).toBeGreaterThan(0);
    expect(field.name.length).toBeLessThanOrEqual(256);
    expect(field.value.length).toBeGreaterThan(0);
    expect(field.value.length).toBeLessThanOrEqual(1024);
    total += field.name.length + field.value.length;
  }
  expect(total).toBeLessThanOrEqual(6000);
  expect(Number.isFinite(Date.parse(embed.timestamp))).toBe(true);
}

const message = {
  id: "m",
  channel_id: "text",
  author: { id: "author", username: "Alice" },
  content: "original body",
  attachments: [
    {
      id: "file",
      filename: "photo.png",
      size: 123,
      content_type: "image/png",
      url: "https://cdn.example/file",
    },
  ],
};
const editedAt = "2026-01-01T01:00:00.000Z";

describe("guild bootstrap and membership", () => {
  test("bootstraps metadata, channel names, roles and voice without join logs", () => {
    const { bootstrap, send, cache } = setup();
    cache.set("channel:guild:stale", { id: "stale" });
    cache.set("voice:guild:stale", { channel_id: "b" });
    cache.set("role:guild:stale", { id: "stale" });
    cache.set("channel:other:keep", { id: "keep" });
    expect(
      bootstrap({
        members: [{ user: { id: "user" } }],
        voice_states: [{ user_id: "user", channel_id: "a", session_id: "s" }],
      }),
    ).toEqual([]);
    expect(cache.get("channel:guild:stale")).toBeUndefined();
    expect(cache.get("role:guild:stale")).toBeUndefined();
    expect(cache.get("voice:guild:stale")).toBeUndefined();
    expect(cache.get("channel:other:keep")).toEqual({ id: "keep" });
    expect(cache.get("role:guild:r")).toEqual({ id: "r", name: "Regular" });
    const moved = only(
      send("VOICE_STATE_UPDATE", {
        user_id: "user",
        channel_id: "b",
        session_id: "s",
      }),
    );
    expect(moved.embed.title).toBe("Moved voice");
    expect(moved.embed.description).toContain("Lounge");
    expect(moved.embed.description).toContain("Gaming");
    expect(moved.embed.footer.text).toBe("My guild • Discord / Voice");
  });

  test("ignores all events from other guilds, including bootstrap", () => {
    const { send, cache } = setup({ logMessageContent: true });
    const events = [
      "GUILD_MEMBER_ADD",
      "GUILD_MEMBER_REMOVE",
      "MESSAGE_CREATE",
      "MESSAGE_UPDATE",
      "MESSAGE_DELETE",
      "MESSAGE_DELETE_BULK",
      "VOICE_STATE_UPDATE",
      "CHANNEL_CREATE",
      "CHANNEL_DELETE",
      "GUILD_ROLE_CREATE",
      "GUILD_AUDIT_LOG_ENTRY_CREATE",
    ];
    for (const event of events)
      expect(
        send(event, {
          ...message,
          guild_id: "other",
          user: { id: "user" },
          user_id: "user",
          role: { id: "r" },
          action_type: 22,
          ids: ["m"],
        }),
      ).toEqual([]);
    expect(
      send("GUILD_CREATE", {
        id: "other",
        channels: [{ id: "text", name: "bad" }],
      }),
    ).toEqual([]);
    expect(cache.entries.size).toBe(0);
  });

  test("join identifiers are stable for a membership, not across rejoins", () => {
    const { send, bootstrap } = setup();
    bootstrap();
    const payload = {
      user: { id: "user", username: "**Eve** `x` @everyone <@123>" },
      joined_at: editedAt,
    };
    const joined = only(send("GUILD_MEMBER_ADD", payload));
    expect(joined.id).toBe(only(send("GUILD_MEMBER_ADD", payload)).id);
    expect(joined.id).not.toBe(
      only(
        send("GUILD_MEMBER_ADD", {
          ...payload,
          joined_at: "2026-01-02T00:00:00Z",
        }),
      ).id,
    );
    expect(joined.category).toBe("join");
    expect(joined.embed.title).toBe("Member joined");
    expect(joined.embed.timestamp).toBe(editedAt);
    expect(joined.embed.description).toContain("\\*\\*Eve\\*\\*");
    expect(joined.embed.description).toContain("\\`x\\`");
    expect(joined.embed.description).not.toContain("@everyone");
    expect(joined.embed.description).not.toContain("<@123>");
  });

  test("leaves do not infer executor or reason and repeated leaves remain unique", () => {
    const { send } = setup();
    const first = only(
      send("GUILD_MEMBER_REMOVE", { user: { id: "user", username: "Alice" } }),
    );
    const second = only(send("GUILD_MEMBER_REMOVE", { user: { id: "user" } }));
    expect(first.category).toBe("leave");
    expect(first.embed.title).toBe("Member left");
    expect(first.embed.description).not.toMatch(
      /Actor ID|Reason|kicked|banned/,
    );
    expect(first.id).not.toBe(second.id);
  });

  test("guild rename uses its actual id field and unavailable payloads do not erase caches", () => {
    const { bootstrap, send, cache } = setup();
    bootstrap();
    send("GUILD_UPDATE", { id: "guild", name: "Renamed" });
    send("GUILD_CREATE", { id: "guild", unavailable: true });
    expect(cache.get("channel:guild:a")).toBeDefined();
    const entry = only(send("GUILD_MEMBER_ADD", { user: { id: "user" } }));
    expect(entry.embed.footer.text).toBe("Renamed • Discord / MemberJoin");
  });
});

describe("message cache, edits and deletes", () => {
  test("creates cache only, applies TTL and whitelists attachment metadata", () => {
    const { send, cache } = setup({ logMessageContent: true });
    expect(
      send("MESSAGE_CREATE", {
        ...message,
        secret: "do not store",
        embeds: [{ description: "unfurl" }],
      }),
    ).toEqual([]);
    const cached = cache.get<Record<string, unknown>>("message:guild:text:m")!;
    expect(cached.content).toBe("original body");
    expect(cached.author).toEqual(message.author);
    expect(cached.attachments).toEqual(message.attachments);
    expect(cached).not.toHaveProperty("secret");
    expect(cached).not.toHaveProperty("embeds");
    expect(cache.entries.get("message:guild:text:m")?.expiresAt).toBe(
      cache.now + 60000,
    );
  });

  test("merges partial edits, preserving author and attachments, with stable source timestamp", () => {
    const { send, cache, bootstrap } = setup({ logMessageContent: true });
    bootstrap();
    send("MESSAGE_CREATE", message);
    const edit = only(
      send("MESSAGE_UPDATE", {
        id: "m",
        channel_id: "text",
        content: "revised body",
        edited_timestamp: editedAt,
      }),
    );
    expect(edit.category).toBe("message");
    expect(edit.id).toContain(`m:${editedAt}`);
    expect(edit.embed.title).toBe("Message edited");
    expect(edit.embed.description).toContain("Alice (author)");
    expect(edit.embed.description).toContain("#general (text)");
    expect(edit.embed.description).toContain("**Before** original body");
    expect(edit.embed.description).toContain("**After** revised body");
    expect(edit.embed.timestamp).toBe(editedAt);
    expect(
      cache.get<Record<string, unknown>>("message:guild:text:m")?.attachments,
    ).toEqual(message.attachments);
    expect(
      send("MESSAGE_UPDATE", {
        id: "m",
        channel_id: "text",
        content: "revised body",
        edited_timestamp: editedAt,
      }),
    ).toEqual([]);
  });

  test("embed-only updates never create false content edits or lose cached content", () => {
    for (const logMessageContent of [true, false]) {
      const { send, cache } = setup({ logMessageContent });
      send("MESSAGE_CREATE", message);
      expect(
        send("MESSAGE_UPDATE", {
          id: "m",
          channel_id: "text",
          embeds: [{ title: "Link preview" }],
          edited_timestamp: editedAt,
        }),
      ).toEqual([]);
      expect(
        send("MESSAGE_UPDATE", {
          id: "m",
          channel_id: "text",
          pinned: true,
          flags: 4,
        }),
      ).toEqual([]);
      const cached = cache.get<Record<string, unknown>>("message:guild:text:m");
      expect(cached?.author).toEqual(message.author);
      if (logMessageContent) expect(cached?.content).toBe(message.content);
    }
  });

  test("attachment-only edits show before and after metadata and preserve body", () => {
    const { send, cache } = setup({ logMessageContent: true });
    send("MESSAGE_CREATE", message);
    const edit = only(
      send("MESSAGE_UPDATE", {
        id: "m",
        channel_id: "text",
        attachments: [],
        edited_timestamp: editedAt,
      }),
    );
    expect(edit.embed.description).toContain(
      "**Attachments before** photo.png (123 bytes, image/png)",
    );
    expect(edit.embed.description).toContain("**Attachments after** None");
    expect(
      cache.get<Record<string, unknown>>("message:guild:text:m")?.content,
    ).toBe(message.content);
  });

  test("partial edit with no cache explicitly marks unknown previous body and author", () => {
    const { send } = setup({ logMessageContent: true });
    const edit = only(
      send("MESSAGE_UPDATE", {
        id: "m",
        channel_id: "text",
        content: "new",
        edited_timestamp: editedAt,
      }),
    );
    expect(edit.embed.description).toContain("**Author** Unknown (not cached)");
    expect(edit.embed.description).toContain("**Before** Unknown (not cached)");
    expect(edit.embed.description).toContain("**After** new");
    expect(edit.embed.description).toContain("not cached or expired");
  });

  test("cached delete includes author, content and attachments, never inventing an executor", () => {
    const { send, cache } = setup({ logMessageContent: true });
    send("MESSAGE_CREATE", message);
    const deleted = only(
      send("MESSAGE_DELETE", { id: "m", channel_id: "text" }),
    );
    expect(deleted.embed.title).toBe("Message deleted");
    expect(deleted.embed.description).toContain("Alice (author)");
    expect(deleted.embed.description).toContain("original body");
    expect(deleted.embed.description).toContain(
      "photo.png (123 bytes, image/png)",
    );
    expect(deleted.embed.description).toContain("https://cdn.example/file");
    expect(deleted.embed.description).not.toContain("Actor ID");
    expect(cache.get("message:guild:text:m")).toBeUndefined();
    expect(
      only(send("MESSAGE_DELETE", { id: "m", channel_id: "text" })).id,
    ).toBe(deleted.id);
  });

  test("bulk deletes use one stable record per message, including unknown cache", () => {
    const { send, cache } = setup({ logMessageContent: true });
    send("MESSAGE_CREATE", message);
    const deleted = send("MESSAGE_DELETE_BULK", {
      channel_id: "text",
      ids: ["m", "missing", "m", null, 7],
    });
    expect(deleted).toHaveLength(2);
    expect(deleted[0]?.embed.description).toContain("Alice");
    expect(deleted[0]?.embed.description).toContain("Bulk delete");
    expect(deleted[1]?.embed.description).toContain("Unknown (not cached)");
    expect(deleted[1]?.id).toBe(
      only(send("MESSAGE_DELETE", { channel_id: "text", id: "missing" })).id,
    );
    expect(cache.get("message:guild:text:m")).toBeUndefined();
  });

  test("expired entries and disabled cache report unknown metadata", () => {
    const { send, cache } = setup({
      logMessageContent: true,
      messageCacheTtlSeconds: 2,
    });
    send("MESSAGE_CREATE", message);
    cache.advance(3);
    const entry = only(send("MESSAGE_DELETE", { id: "m", channel_id: "text" }));
    expect(entry.embed.description).toContain("Unknown (not cached)");
    expect(entry.embed.description).not.toContain("original body");
    const disabled = setup({ messageCacheTtlSeconds: 0 });
    disabled.send("MESSAGE_CREATE", message);
    expect(disabled.cache.entries.size).toBe(0);
  });

  test("default mode never caches or renders bodies, attachments, previews or arbitrary payload data", () => {
    const { send, cache } = setup();
    send("MESSAGE_CREATE", {
      ...message,
      author: { ...message.author, content: "nested-secret" },
      embeds: [{ description: "embed-secret" }],
    });
    const cached = cache.get<Record<string, unknown>>("message:guild:text:m")!;
    expect(cached).not.toHaveProperty("content");
    expect(cached).not.toHaveProperty("attachments");
    const edit = only(
      send("MESSAGE_UPDATE", {
        id: "m",
        channel_id: "text",
        content: "replacement-secret",
        attachments: [{ id: "new", filename: "private-file" }],
        edited_timestamp: editedAt,
      }),
    );
    expect(cache.dump()).not.toMatch(
      /original body|photo\.png|replacement-secret|private-file|nested-secret|embed-secret/,
    );
    const deleted = only(
      send("MESSAGE_DELETE", { id: "m", channel_id: "text" }),
    );
    for (const entry of [edit, deleted]) {
      expect(entry.embed.description).toContain("Alice (author)");
      expect(entry.embed.description).not.toMatch(
        /original body|replacement-secret|photo\.png|private-file|\*\*Before|\*\*After|\*\*Attachments/,
      );
    }
  });

  test("redacted message updates distinguish previews from timestamp-only edits", () => {
    const { send } = setup();
    send("MESSAGE_CREATE", message);
    expect(
      send("MESSAGE_UPDATE", {
        id: "m",
        channel_id: "text",
        content: "",
        attachments: [],
        embeds: [],
        edited_timestamp: null,
      }),
    ).toEqual([]);
    const edit = only(
      send("MESSAGE_UPDATE", {
        id: "m",
        channel_id: "text",
        edited_timestamp: editedAt,
      }),
    );
    expect(edit.embed.description).toContain("**Message ID** m");
  });

  test("metadata edits without a timestamp are not permanently deduped after a timestamped edit", () => {
    const { send } = setup();
    send("MESSAGE_CREATE", message);
    only(
      send("MESSAGE_UPDATE", {
        id: "m",
        channel_id: "text",
        content: "first",
        edited_timestamp: editedAt,
      }),
    );
    const first = only(
      send("MESSAGE_UPDATE", {
        id: "m",
        channel_id: "text",
        content: "second",
      }),
    );
    const second = only(
      send("MESSAGE_UPDATE", { id: "m", channel_id: "text", content: "third" }),
    );
    expect(first.id).not.toBe(second.id);
    expect(
      send("MESSAGE_UPDATE", {
        id: "m",
        channel_id: "text",
        content: "duplicate timestamp",
        edited_timestamp: editedAt,
      }),
    ).toEqual([]);
  });

  test("disabling content strips previously cached content on the next message update", () => {
    const { send, cache, config } = setup({ logMessageContent: true });
    send("MESSAGE_CREATE", message);
    config.logMessageContent = false;
    send("MESSAGE_UPDATE", { id: "m", channel_id: "text", embeds: [] });
    expect(cache.dump()).not.toMatch(
      /original body|photo\.png|attachments|content/,
    );
  });

  test("ignored and destination channels neither cache nor log any message event", () => {
    const { send, cache, audit } = setup({ logMessageContent: true });
    for (const channel_id of ["log", "ignored"]) {
      expect(send("MESSAGE_CREATE", { ...message, channel_id })).toEqual([]);
      expect(
        send("MESSAGE_UPDATE", {
          ...message,
          channel_id,
          edited_timestamp: editedAt,
        }),
      ).toEqual([]);
      expect(send("MESSAGE_DELETE", { id: "m", channel_id })).toEqual([]);
      expect(send("MESSAGE_DELETE_BULK", { ids: ["m"], channel_id })).toEqual(
        [],
      );
      expect(audit(72, { options: { channel_id, count: "1" } })).toEqual([]);
      expect(audit(73, { options: { channel_id, count: "2" } })).toEqual([]);
    }
    expect(cache.entries.size).toBe(0);
  });
});

describe("audit authority and roles", () => {
  test("member and role state updates do not produce duplicate role logs", () => {
    const { send, cache } = setup();
    expect(
      send("GUILD_MEMBER_UPDATE", { user: { id: "user" }, roles: ["r"] }),
    ).toEqual([]);
    expect(
      send("GUILD_ROLE_CREATE", { role: { id: "r", name: "First" } }),
    ).toEqual([]);
    expect(
      send("GUILD_ROLE_UPDATE", { role: { id: "r", name: "Second" } }),
    ).toEqual([]);
    expect(cache.get("role:guild:r")).toEqual({ id: "r", name: "Second" });
    expect(send("GUILD_ROLE_DELETE", { role_id: "r" })).toEqual([]);
    expect(cache.get("role:guild:r")).toBeUndefined();
  });

  test("authoritative role adds/removes use audit id, executor, reason and cached role names", () => {
    const { bootstrap, audit } = setup();
    bootstrap();
    const payload = {
      reason: "Requested `cleanup` @everyone",
      changes: [
        { key: "$add", new_value: [{ id: "r" }] },
        { key: "$remove", new_value: [{ id: "old", name: "**Old**" }] },
      ],
    };
    const entry = only(audit(25, payload));
    expect(entry.id).toBe("audit:1750000000000000000");
    expect(entry.id).toBe(only(audit(25, payload)).id);
    expect(entry.category).toBe("role");
    expect(entry.embed.title).toBe("Member roles changed");
    expect(entry.embed.description).toContain("**Added** Regular (r)");
    expect(entry.embed.description).toContain(
      "**Removed** \\*\\*Old\\*\\* (old)",
    );
    expect(entry.embed.description).toContain("**Actor ID** moderator");
    expect(entry.embed.description).toContain("Requested \\`cleanup\\`");
    expect(entry.embed.description).not.toContain("@everyone");
    expect(entry.embed.timestamp).toBe(
      new Date(
        Number((1750000000000000000n >> 22n) + 1420070400000n),
      ).toISOString(),
    );
  });

  test("large role changes are bounded and retain omitted counts and audit context", () => {
    const { audit } = setup();
    const entry = only(
      audit(25, {
        reason: "bulk assignment",
        changes: [
          {
            key: "$add",
            new_value: Array.from({ length: 300 }, (_, index) => ({
              id: String(index),
              name: "`*Role*`".repeat(100),
            })),
          },
          {
            key: "$remove",
            new_value: Array.from({ length: 100 }, (_, index) => ({
              id: `old-${index}`,
              name: "Old role",
            })),
          },
        ],
      }),
    );
    expect(entry.embed.description).toContain("more roles");
    expect(entry.embed.description).toContain("**Removed**");
    expect(entry.embed.description).toContain("bulk assignment");
    expect(entry.embed.description).toContain("moderator");
    expectLimits(entry.embed);
  });

  test.each([
    [30, "Role created"],
    [31, "Role updated"],
    [32, "Role deleted"],
  ] as const)(
    "role audit action %s renders details",
    (action: number, title: string) => {
      const { audit } = setup();
      const entry = only(
        audit(action, {
          target_id: "r",
          changes: [
            { key: "name", old_value: "Before", new_value: "After" },
            { key: "permissions", old_value: "0", new_value: "1024" },
            { key: "mentionable", old_value: false, new_value: true },
          ],
        }),
      );
      expect(entry.category).toBe("role");
      expect(entry.embed.title).toBe(title);
      expect(entry.embed.description).toContain("Before → After");
      expect(entry.embed.description).toContain("**Permission bits** 0 → 1024");
      expect(entry.embed.description).toContain("No → Yes");
    },
  );
});

describe("moderation audit logs", () => {
  test.each([
    [20, "Member kicked"],
    [21, "Members pruned"],
    [22, "Member banned"],
    [23, "Member unbanned"],
    [26, "Members moved"],
    [27, "Members disconnected"],
    [28, "Bot added"],
  ] as const)(
    "action %s is authoritative and uses audit attribution",
    (action: number, title: string) => {
      const { audit, bootstrap } = setup();
      bootstrap();
      const entry = only(
        audit(action, {
          reason: "Policy",
          options: {
            count: "2",
            channel_id: "a",
            members_removed: "3",
            delete_member_days: "7",
          },
        }),
      );
      expect(entry.category).toBe("moderation");
      expect(entry.embed.title).toBe(title);
      expect(entry.embed.description).toContain("**Actor ID** moderator");
      expect(entry.embed.description).toContain("**Reason** Policy");
      expect(entry.embed.description).toContain("**Count** 2");
      expect(entry.embed.description).toContain("Lounge");
      expect(entry.embed.description).toContain("**Members removed** 3");
      expect(entry.embed.description).toContain("**Inactive days** 7");
    },
  );

  test.each([
    [
      "communication_disabled_until",
      null,
      editedAt,
      "Member timed out",
      "Timeout until",
    ],
    [
      "communication_disabled_until",
      editedAt,
      null,
      "Member timeout removed",
      "Timeout until",
    ],
    ["mute", false, true, "Member muted", "Server mute"],
    ["mute", true, false, "Member unmuted", "Server mute"],
    ["deaf", false, true, "Member deafened", "Server deaf"],
    ["deaf", true, false, "Member undeafened", "Server deaf"],
  ] as const)(
    "member change %s -> %s -> %s",
    (
      key: string,
      before: unknown,
      after: unknown,
      title: string,
      label: string,
    ) => {
      const { audit } = setup();
      const entry = only(
        audit(24, { changes: [{ key, old_value: before, new_value: after }] }),
      );
      expect(entry.embed.title).toBe(title);
      expect(entry.embed.description).toContain(`**${label}**`);
      expect(entry.embed.description).toContain(" → ");
      expect(entry.category).toBe("moderation");
    },
  );

  test("missing timeout values and executor stay explicitly unknown", () => {
    const { audit } = setup();
    const entry = only(
      audit(24, {
        user_id: null,
        changes: [{ key: "communication_disabled_until" }],
      }),
    );
    expect(entry.embed.title).toBe("Member timeout changed");
    expect(entry.embed.description).toContain(
      "Unknown (not supplied) → Unknown (not supplied)",
    );
    expect(entry.embed.description).toContain("Unknown / integration");
    expect(
      audit(24, { changes: [{ key: "nick", new_value: "new name" }] }),
    ).toEqual([]);
  });

  test("message admin deletion is separate audit metadata, not inferred message IDs/content", () => {
    const { audit } = setup({ logMessageContent: true });
    const entry = only(
      audit(72, {
        options: { channel_id: "text", count: "2" },
        target_id: "author",
      }),
    );
    expect(entry.category).toBe("moderation");
    expect(entry.embed.description).toContain("**Message author** author");
    expect(entry.embed.description).toContain(
      "individual message IDs/content are not supplied",
    );
    expect(entry.embed.description).not.toContain("**Message**");
  });
});

describe("voice transitions", () => {
  test("join, move and leave use stored state, not a fabricated previous payload", () => {
    const { bootstrap, send } = setup();
    bootstrap();
    const joined = only(
      send("VOICE_STATE_UPDATE", {
        user_id: "user",
        channel_id: "a",
        session_id: "s",
        member: { user: { id: "user", username: "Alice" } },
      }),
    );
    expect(joined.category).toBe("voice");
    expect(joined.embed.title).toBe("Joined voice");
    expect(joined.embed.description).toContain("Lounge");
    expect(joined.embed.description).toContain("Alice");
    expect(
      send("VOICE_STATE_UPDATE", {
        user_id: "user",
        channel_id: "a",
        self_mute: true,
        mute: true,
        deaf: true,
      }),
    ).toEqual([]);
    const moved = only(
      send("VOICE_STATE_UPDATE", {
        user_id: "user",
        channel_id: "b",
        previous_channel_id: "bogus",
      }),
    );
    expect(moved.embed.title).toBe("Moved voice");
    expect(moved.embed.description).toContain("**From** #Lounge (a)");
    expect(moved.embed.description).toContain("**To** #Gaming (b)");
    const left = only(
      send("VOICE_STATE_UPDATE", { user_id: "user", channel_id: null }),
    );
    expect(left.embed.title).toBe("Left voice");
    expect(left.embed.description).toContain("Gaming");
    expect(left.embed.description).not.toContain("Actor ID");
    expect(
      send("VOICE_STATE_UPDATE", { user_id: "user", channel_id: null }),
    ).toEqual([]);
  });

  test("cold start establishes state without guessing joins or a prior channel", () => {
    const { send } = setup();
    expect(
      send("VOICE_STATE_UPDATE", { user_id: "user", channel_id: "a" }),
    ).toEqual([]);
    const moved = only(
      send("VOICE_STATE_UPDATE", { user_id: "user", channel_id: "b" }),
    );
    expect(moved.embed.title).toBe("Moved voice");
    expect(moved.embed.description).toContain("**From** a");
    expect(
      send("VOICE_STATE_UPDATE", { user_id: "other", channel_id: null }),
    ).toEqual([]);
    expect(
      only(send("VOICE_STATE_UPDATE", { user_id: "other", channel_id: "b" }))
        .embed.title,
    ).toBe("Joined voice");
  });

  test("identical repeated transitions within one session never collide in retained outbox IDs", () => {
    const { bootstrap, send } = setup();
    bootstrap();
    const ids = new Set<string>();
    for (let cycle = 0; cycle < 4; cycle++) {
      const joined = only(
        send("VOICE_STATE_UPDATE", {
          user_id: "user",
          channel_id: "a",
          session_id: "same-session",
        }),
      );
      const left = only(
        send("VOICE_STATE_UPDATE", {
          user_id: "user",
          channel_id: null,
          session_id: "same-session",
        }),
      );
      ids.add(joined.id);
      ids.add(left.id);
    }
    expect(ids.size).toBe(8);
  });
});

describe("channels and explicit permission overwrites", () => {
  test("channel state events only maintain cache; audit log produces the record", () => {
    const { send, cache, audit } = setup();
    expect(
      send("CHANNEL_CREATE", {
        id: "text",
        name: "Before",
        topic: "topic",
        type: 0,
      }),
    ).toEqual([]);
    expect(send("CHANNEL_UPDATE", { id: "text", name: "After" })).toEqual([]);
    expect(cache.get("channel:guild:text")).toEqual({
      id: "text",
      name: "After",
      topic: "topic",
      type: 0,
    });
    expect(send("CHANNEL_DELETE", { id: "text" })).toEqual([]);
    expect(cache.get("channel:guild:text")).toBeUndefined();
    const deleted = only(
      audit(12, {
        target_id: "text",
        changes: [{ key: "name", old_value: "After" }],
      }),
    );
    expect(deleted.embed.title).toBe("Channel deleted");
    expect(deleted.embed.description).toContain("#After (text)");
  });

  test.each([
    [10, "Channel created"],
    [11, "Channel updated"],
    [12, "Channel deleted"],
  ] as const)(
    "channel action %s includes human-readable changes",
    (action: number, title: string) => {
      const { bootstrap, audit } = setup();
      bootstrap();
      const entry = only(
        audit(action, {
          target_id: "text",
          changes: [
            { key: "name", old_value: "before", new_value: "after" },
            { key: "topic", old_value: null, new_value: "`new` **topic**" },
            { key: "parent_id", old_value: null, new_value: "parent" },
            { key: "type", old_value: 0, new_value: 5 },
          ],
        }),
      );
      expect(entry.category).toBe("channel");
      expect(entry.embed.title).toBe(title);
      expect(entry.embed.description).toContain("**Name** before → after");
      expect(entry.embed.description).toContain(
        "**Topic** None → \\`new\\` \\*\\*topic\\*\\*",
      );
      expect(entry.embed.description).toContain(
        "**Parent** None → #Category (parent)",
      );
      expect(entry.embed.description).toContain(
        "**Type** Text (0) → Announcement (5)",
      );
    },
  );

  test("position-only audits render Channels reordered", () => {
    const { audit } = setup();
    const entry = only(
      audit(11, {
        target_id: "text",
        changes: [{ key: "position", old_value: 1, new_value: 4 }],
      }),
    );
    expect(entry.embed.title).toBe("Channels reordered");
    expect(entry.embed.description).toContain("**Position** 1 → 4");
  });

  test("targetless channel updates show the reorder actor and audit ID", () => {
    const { audit } = setup();
    const entry = only(audit(11, { id: "123", target_id: null, changes: [] }));
    expect(entry.embed.title).toBe("Channels reordered");
    expect(entry.embed.description).toContain("**Audit entry** 123");
    expect(entry.embed.description).not.toContain("Unknown");
  });

  test("whole overwrite changes calculate ViewChannel with bigint, explicitly not effective permissions", () => {
    const { bootstrap, audit } = setup();
    bootstrap();
    const entry = only(
      audit(11, {
        target_id: "text",
        changes: [
          {
            key: "permission_overwrites",
            old_value: [
              { id: "r", type: 0, allow: "1152921504606848000", deny: "0" },
            ],
            new_value: [
              { id: "r", type: 0, allow: "1152921504606846976", deny: "1024" },
              { id: "user", type: 1, allow: "1024", deny: "0" },
            ],
          },
        ],
      }),
    );
    expect(entry.embed.description).toContain(
      "explicit; not effective permissions",
    );
    expect(entry.embed.description).toContain(
      "Role Regular (r): ViewChannel Allow → Deny",
    );
    expect(entry.embed.description).toContain(
      "Member user: ViewChannel Inherit (no overwrite) → Allow",
    );
    expect(entry.embed.description).toContain("1152921504606848000");
    expectLimits(entry.embed);
  });

  test.each([
    [13, "Channel overwrite created"],
    [14, "Channel overwrite updated"],
    [15, "Channel overwrite deleted"],
  ] as const)(
    "overwrite action %s has explicit visibility and target labels",
    (action: number, title: string) => {
      const { bootstrap, audit } = setup();
      bootstrap();
      const entry = only(
        audit(action, {
          target_id: "text",
          options: { id: "r", type: "0" },
          changes: [
            { key: "allow", old_value: "1024", new_value: "0" },
            { key: "deny", old_value: "0", new_value: "1024" },
          ],
        }),
      );
      expect(entry.embed.title).toBe(title);
      expect(entry.embed.description).toContain(
        "**Overwrite target** Role Regular (r)",
      );
      expect(entry.embed.description).toContain(
        "ViewChannel; explicit, not effective",
      );
      expect(entry.embed.description).toContain(
        "**ViewChannel deny bit (explicit)** Not set → Set",
      );
      if (action === 13)
        expect(entry.embed.description).toContain(
          "Inherit (no overwrite) → Deny",
        );
      if (action === 14)
        expect(entry.embed.description).toContain("Allow → Deny");
      if (action === 15)
        expect(entry.embed.description).toContain(
          "Allow → Inherit (no overwrite)",
        );
    },
  );

  test("partial overwrite audits expose known ViewChannel bits without guessing unchanged bits", () => {
    const { audit } = setup();
    const entry = only(
      audit(14, {
        options: { id: "user", type: "1" },
        changes: [{ key: "allow", old_value: "0", new_value: "1024" }],
      }),
    );
    expect(entry.embed.description).toContain("Unknown → Unknown");
    expect(entry.embed.description).toContain(
      "**ViewChannel allow bit (explicit)** Not set → Set",
    );
    expect(entry.embed.description).toContain("Member user");
    const invalid = only(
      audit(14, {
        changes: [{ key: "allow", old_value: "invalid", new_value: "-1" }],
      }),
    );
    expect(invalid.embed.description).toContain("Unknown → Unknown");
  });

  test("missing overwrite snapshots stay unknown, not incorrectly treated as empty", () => {
    const { audit } = setup();
    const entry = only(
      audit(11, {
        changes: [
          {
            key: "permission_overwrites",
            new_value: [{ id: "r", type: 0, allow: "0", deny: "1024" }],
          },
        ],
      }),
    );
    expect(entry.embed.description).toContain("Before: Unknown (not supplied)");
    expect(entry.embed.description).toContain(
      "after: Role r: ViewChannel Deny",
    );
    expect(entry.embed.description).not.toContain("Inherit → Deny");
  });
});

describe("rendering and local JSON validation", () => {
  test("category colors, simple titles, timestamp and guild footer", () => {
    for (const category of categories) {
      const embed = renderEmbed(
        category,
        "Guild",
        "Simple title",
        "**User** Alice",
        { timestamp: editedAt },
      );
      expect(embed.color).toBe(categoryColors[category]);
      expect(embed.timestamp).toBe(editedAt);
      expect(embed.title).toBe("Simple title");
      expect(embed.footer.text).toBe(
        `Guild • Discord / ${category === "join" || category === "leave" ? "Member" : ""}${category[0]!.toUpperCase()}${category.slice(1)}`,
      );
      expectLimits(embed);
    }
    expect(new Set(Object.values(categoryColors)).size).toBe(7);
  });

  test("escapes markdown, backticks, backslashes and mentions", () => {
    expect(
      escapeMarkdown(
        "**bold** _italics_ `code` [x](y) \\ @everyone <@123> ||secret||",
      ),
    ).toBe(
      "\\*\\*bold\\*\\* \\_italics\\_ \\`code\\` \\[x\\]\\(y\\) \\\\ @\u200beveryone \\<@\u200b123\\> \\|\\|secret\\|\\|",
    );
  });

  test("enforces 4096 description, 1024 field and 6000 aggregate limits", () => {
    const fields = Array.from({ length: 40 }, () => ({
      name: "n".repeat(400),
      value: "v".repeat(3000),
      inline: true,
    }));
    const huge = renderEmbed(
      "message",
      "g".repeat(4000),
      "t".repeat(1000),
      "d".repeat(10000),
      { fields, timestamp: "not-a-date" },
    );
    expect(huge.description.length).toBe(4096);
    expectLimits(huge);
    const withFields = renderEmbed("channel", "Guild", "Title", "Details", {
      fields,
    });
    expect(withFields.fields?.[0]?.name.length).toBe(256);
    expect(withFields.fields?.[0]?.value.length).toBe(1024);
    expect(withFields.fields?.[0]?.inline).toBe(true);
    expectLimits(withFields);
    expect(
      renderEmbed("channel", "Guild", "Title", "Details", {
        fields: [{ name: "", value: "" }],
      }).fields?.[0],
    ).toEqual({ name: "Details", value: "Unknown" });
  });

  test("truncation does not split surrogate pairs or leave a dangling escape", () => {
    expect(truncate("a😀bc", 3)).toBe("a…");
    expect(truncate("a\\*bc", 3)).toBe("a…");
    expect(truncate("hello", 0)).toBe("");
    expect(truncate("hello", 1)).toBe("…");
  });

  test("very large messages and attachments still fit embed limits", () => {
    const { send } = setup({ logMessageContent: true });
    send("MESSAGE_CREATE", {
      ...message,
      content: "`*😀@everyone".repeat(1000),
      attachments: Array.from({ length: 50 }, (_, index) => ({
        id: String(index),
        filename: "`file`".repeat(1000),
        content_type: "image/png",
        size: 999999,
      })),
    });
    const edited = only(
      send("MESSAGE_UPDATE", {
        id: "m",
        channel_id: "text",
        content: "[new]".repeat(3000),
        attachments: [{ id: "new", filename: "f".repeat(10000) }],
      }),
    );
    expect(edited.embed.description).toContain("**Before**");
    expect(edited.embed.description).toContain("**After**");
    expectLimits(edited.embed);
    expectLimits(
      only(send("MESSAGE_DELETE", { id: "m", channel_id: "text" })).embed,
    );
  });

  test("malformed and partial JSON does not throw or create spurious records", () => {
    const { send, cache, config, audit } = setup();
    const events = [
      "GUILD_CREATE",
      "GUILD_MEMBER_ADD",
      "GUILD_MEMBER_REMOVE",
      "MESSAGE_CREATE",
      "MESSAGE_UPDATE",
      "MESSAGE_DELETE",
      "MESSAGE_DELETE_BULK",
      "VOICE_STATE_UPDATE",
      "CHANNEL_CREATE",
      "CHANNEL_UPDATE",
      "GUILD_ROLE_CREATE",
      "GUILD_AUDIT_LOG_ENTRY_CREATE",
      "UNKNOWN",
    ];
    for (const event of events) {
      for (const data of [
        null,
        undefined,
        [],
        "string",
        42,
        {},
        { guild_id: "guild" },
      ]) {
        expect(() => handleDispatch(event, data, cache, config)).not.toThrow();
      }
    }
    expect(
      send("MESSAGE_UPDATE", {
        id: "m",
        channel_id: "text",
        content: { nested: "bad" },
        attachments: false,
      }),
    ).toEqual([]);
    expect(send("VOICE_STATE_UPDATE", { user_id: "user" })).toEqual([]);
    expect(send("GUILD_ROLE_CREATE", { role: null })).toEqual([]);
    expect(audit(999, { changes: [null, 3, { key: null }] })).toEqual([]);
    expect(() =>
      audit(11, {
        changes: [
          {
            key: "permission_overwrites",
            old_value: [],
            new_value: [
              null,
              { id: "r", type: { toString: null }, allow: "bad", deny: "0" },
            ],
          },
        ],
      }),
    ).not.toThrow();
    expect(() =>
      audit(25, {
        changes: [
          {
            key: "$add",
            new_value: [null, 3, { id: false }, { id: "r", name: 17 }],
          },
        ],
      }),
    ).not.toThrow();
  });
});
