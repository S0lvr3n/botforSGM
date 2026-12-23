import { escapeMarkdown, renderEmbed, truncate } from "./embeds";
import type { Cache, Category, LoggerConfig, LogRecord } from "./types";

type ObjectValue = Record<string, unknown>;
interface User {
  id: string;
  username?: string;
  global_name?: string;
}
interface Channel {
  id: string;
  name?: string;
  type?: number;
  parent_id?: string | null;
  position?: number;
  topic?: string | null;
}
interface Role {
  id: string;
  name?: string;
}
interface Attachment {
  id: string;
  filename?: string;
  size?: number;
  content_type?: string;
  url?: string;
}
interface Message {
  id: string;
  channel_id: string;
  author?: User;
  edited_timestamp?: string;
  content?: string;
  attachments?: Attachment[];
}
interface Voice {
  channel_id: string | null;
  session_id?: string;
}
interface Change {
  key: string;
  old_value?: unknown;
  new_value?: unknown;
}

const object = (value: unknown): ObjectValue | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as ObjectValue)
    : undefined;
const text = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;
const id = (value: unknown): string | undefined => {
  const result = text(value);
  return result && result.length <= 128 ? result : undefined;
};
const array = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];
const owns = (value: object, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(value, key);
const esc = (value: string): string => escapeMarkdown(value);
const line = (label: string, value: string): string => `**${label}** ${value}`;
const uniqueId = (source: string): string => `${source}:${crypto.randomUUID()}`;
const key = (kind: string, config: LoggerConfig, suffix = ""): string =>
  `${kind}:${config.guildId}:${suffix}`;
const messageKey = (
  config: LoggerConfig,
  channelId: string,
  messageId: string,
): string => key("message", config, `${channelId}:${messageId}`);

function user(value: unknown): User | undefined {
  const data = object(value);
  const userId = id(data?.id);
  if (!data || !userId) return undefined;
  return {
    id: userId,
    ...(text(data.username) === undefined
      ? {}
      : { username: text(data.username) }),
    ...(text(data.global_name) === undefined
      ? {}
      : { global_name: text(data.global_name) }),
  };
}

function userLabel(value: User | undefined, fallback?: string): string {
  if (!value) return fallback ? esc(fallback) : "Unknown (not cached)";
  const name = value.username || value.global_name;
  return name
    ? `${esc(truncate(name, 120))} (${esc(value.id)})`
    : esc(value.id);
}

function channel(value: unknown): Channel | undefined {
  const data = object(value);
  const channelId = id(data?.id);
  if (!data || !channelId) return undefined;
  const result: Channel = { id: channelId };
  if (typeof data.name === "string") result.name = data.name;
  if (typeof data.type === "number" && Number.isFinite(data.type))
    result.type = data.type;
  if (data.parent_id === null || id(data.parent_id))
    result.parent_id = data.parent_id as string | null;
  if (typeof data.position === "number" && Number.isFinite(data.position))
    result.position = data.position;
  if (typeof data.topic === "string" || data.topic === null)
    result.topic = data.topic;
  return result;
}

function channelLabel(
  channelId: string | null | undefined,
  cache: Cache,
  config: LoggerConfig,
): string {
  if (channelId === null) return "None";
  if (!channelId) return "Unknown";
  const cached = cache.get<Channel>(key("channel", config, channelId));
  return cached?.name
    ? `#${esc(truncate(cached.name, 120))} (${esc(channelId)})`
    : esc(channelId);
}

function roleLabel(
  roleId: string,
  cache: Cache,
  config: LoggerConfig,
  name?: string,
): string {
  const roleName = name || cache.get<Role>(key("role", config, roleId))?.name;
  return roleName
    ? `${esc(truncate(roleName, 120))} (${esc(roleId)})`
    : esc(roleId);
}

function record(
  sourceId: string,
  category: Category,
  title: string,
  lines: string[],
  cache: Cache,
  config: LoggerConfig,
  timestamp?: string | number,
): LogRecord {
  const guild = cache.get<{ name: string }>(key("guild", config));
  return {
    id: sourceId,
    category,
    embed: renderEmbed(
      category,
      guild?.name || config.guildName,
      title,
      lines.join("\n"),
      { timestamp },
    ),
  };
}

function bootstrap(
  data: ObjectValue,
  cache: Cache,
  config: LoggerConfig,
): void {
  const name = text(data.name);
  if (name) cache.set(key("guild", config), { name });
  // A supplied snapshot supersedes stale state after a non-resumable reconnect.
  for (const [kind, field] of [
    ["channel", "channels"],
    ["role", "roles"],
    ["voice", "voice_states"],
  ] as const) {
    if (Array.isArray(data[field])) cache.deletePrefix(key(kind, config));
  }
  for (const raw of array(data.channels)) {
    const value = channel(raw);
    if (value) cache.set(key("channel", config, value.id), value);
  }
  for (const raw of array(data.roles)) {
    const value = object(raw);
    const roleId = id(value?.id);
    if (roleId)
      cache.set(key("role", config, roleId), {
        id: roleId,
        name: text(value?.name),
      });
  }
  for (const raw of array(data.voice_states)) {
    const value = object(raw);
    const userId = id(value?.user_id);
    const channelId = id(value?.channel_id);
    if (userId && channelId) {
      cache.set<Voice>(key("voice", config, userId), {
        channel_id: channelId,
        ...(id(value?.session_id) ? { session_id: id(value?.session_id) } : {}),
      });
    }
  }
  // Only a supplied snapshot lets us interpret an absent user as disconnected.
  if (Array.isArray(data.voice_states))
    cache.set(key("voice-baseline", config), true);
}

function attachments(value: unknown): Attachment[] {
  const result: Attachment[] = [];
  for (const raw of array(value)) {
    const data = object(raw);
    const attachmentId = id(data?.id);
    if (!data || !attachmentId) continue;
    const entry: Attachment = { id: attachmentId };
    if (typeof data.filename === "string") entry.filename = data.filename;
    if (typeof data.size === "number" && Number.isFinite(data.size))
      entry.size = data.size;
    if (typeof data.content_type === "string")
      entry.content_type = data.content_type;
    if (typeof data.url === "string") entry.url = data.url;
    result.push(entry);
  }
  return result;
}

function mergeMessage(
  data: ObjectValue,
  previous: Message | undefined,
  config: LoggerConfig,
): Message {
  const result: Message = {
    id: id(data.id)!,
    channel_id: id(data.channel_id)!,
  };
  const incomingAuthor = user(data.author);
  const author = incomingAuthor
    ? incomingAuthor.id === previous?.author?.id
      ? { ...previous.author, ...incomingAuthor }
      : incomingAuthor
    : previous?.author;
  if (author) result.author = author;
  const edited = text(data.edited_timestamp) ?? previous?.edited_timestamp;
  if (edited) result.edited_timestamp = edited;
  if (config.logMessageContent) {
    const content = text(data.content) ?? previous?.content;
    const files = Array.isArray(data.attachments)
      ? attachments(data.attachments)
      : previous?.attachments;
    if (content !== undefined) result.content = content;
    if (files !== undefined) result.attachments = files;
  }
  return result;
}

function saveMessage(value: Message, cache: Cache, config: LoggerConfig): void {
  const cacheKey = messageKey(config, value.channel_id, value.id);
  const ttl = config.messageCacheTtlSeconds;
  if (Number.isFinite(ttl) && ttl >= 1)
    cache.set(cacheKey, value, Math.floor(ttl));
  else cache.delete(cacheKey);
}

function contentLabel(value: string | undefined): string {
  return value === undefined
    ? "Unknown (not cached)"
    : value === ""
      ? "(empty)"
      : truncate(esc(value), 900);
}

function attachmentLabel(value: Attachment[] | undefined): string {
  if (value === undefined) return "Unknown (not cached)";
  if (!value.length) return "None";
  const lines = value.slice(0, 8).map((file) => {
    const details = [
      file.size === undefined ? undefined : `${file.size} bytes`,
      file.content_type,
    ].filter(Boolean);
    return `${esc(truncate(file.filename || file.id, 120))}${details.length ? ` (${esc(details.join(", "))})` : ""}${file.url ? ` — ${esc(truncate(file.url, 180))}` : ""}`;
  });
  if (value.length > 8) lines.push(`… and ${value.length - 8} more`);
  return truncate(lines.join("\n"), 650);
}

function messageDispatch(
  event: string,
  data: ObjectValue,
  cache: Cache,
  config: LoggerConfig,
): LogRecord[] {
  const channelId = id(data.channel_id);
  if (!channelId) return [];
  const deleting =
    event === "MESSAGE_DELETE" || event === "MESSAGE_DELETE_BULK";
  if (deleting) {
    const ids = event === "MESSAGE_DELETE_BULK" ? array(data.ids) : [data.id];
    const records: LogRecord[] = [];
    for (const messageId of new Set(
      ids.map(id).filter((value): value is string => !!value),
    )) {
      const cacheKey = messageKey(config, channelId, messageId);
      const previous = cache.get<Message>(cacheKey);
      cache.delete(cacheKey);
      if (config.ignoredChannelIds.has(channelId)) continue;
      const lines = [
        line("Channel", channelLabel(channelId, cache, config)),
        line("Author", userLabel(previous?.author)),
        line("Message ID", esc(messageId)),
      ];
      if (!previous)
        lines.push(line("Cache", "Unknown (message not cached or expired)"));
      if (event === "MESSAGE_DELETE_BULK")
        lines.push(line("Deletion", "Bulk delete"));
      if (config.logMessageContent) {
        lines.push(
          line("Content", contentLabel(previous?.content)),
          line("Attachments", attachmentLabel(previous?.attachments)),
        );
      }
      records.push(
        record(
          `message:delete:${config.guildId}:${channelId}:${messageId}`,
          "message",
          "Message deleted",
          lines,
          cache,
          config,
        ),
      );
    }
    return records;
  }
  const messageId = id(data.id);
  if (!messageId) return [];
  const cacheKey = messageKey(config, channelId, messageId);
  if (config.ignoredChannelIds.has(channelId)) {
    cache.delete(cacheKey);
    return [];
  }
  const previous = cache.get<Message>(cacheKey);
  const merged = mergeMessage(data, previous, config);
  saveMessage(merged, cache, config);
  if (event === "MESSAGE_CREATE") return [];
  const hasContent = typeof data.content === "string";
  const hasAttachments = Array.isArray(data.attachments);
  // Embed/unfurl, pin, and flag updates are not content edits, even with a timestamp.
  const timestampOnly =
    text(data.edited_timestamp) &&
    !owns(data, "embeds") &&
    !owns(data, "pinned") &&
    !owns(data, "flags");
  if (!hasContent && !hasAttachments && !timestampOnly) return [];
  // Without the content intent, full pin/preview updates can contain empty placeholders.
  if (
    !config.logMessageContent &&
    !text(data.edited_timestamp) &&
    !data.content &&
    !array(data.attachments).length
  )
    return [];
  if (config.logMessageContent && previous && (hasContent || hasAttachments)) {
    const contentChanged = hasContent && previous.content !== merged.content;
    const attachmentsChanged =
      hasAttachments &&
      JSON.stringify(previous.attachments) !==
        JSON.stringify(merged.attachments);
    if (!contentChanged && !attachmentsChanged) return [];
  } else if (
    text(data.edited_timestamp) &&
    data.edited_timestamp === previous?.edited_timestamp
  ) {
    return [];
  }
  const lines = [
    line("Channel", channelLabel(channelId, cache, config)),
    line("Author", userLabel(merged.author)),
    line("Message ID", esc(messageId)),
  ];
  if (!previous)
    lines.push(line("Cache", "Unknown (message not cached or expired)"));
  if (config.logMessageContent) {
    if (hasContent)
      lines.push(
        line("Before", contentLabel(previous?.content)),
        line("After", contentLabel(merged.content)),
      );
    if (hasAttachments)
      lines.push(
        line("Attachments before", attachmentLabel(previous?.attachments)),
        line("Attachments after", attachmentLabel(merged.attachments)),
      );
  }
  const edited = text(data.edited_timestamp);
  return [
    record(
      edited
        ? `message:edit:${config.guildId}:${channelId}:${messageId}:${edited}`
        : uniqueId(`message:edit:${config.guildId}:${channelId}:${messageId}`),
      "message",
      "Message edited",
      lines,
      cache,
      config,
      edited,
    ),
  ];
}

function voiceDispatch(
  data: ObjectValue,
  cache: Cache,
  config: LoggerConfig,
): LogRecord[] {
  const userId = id(data.user_id);
  const channelId = data.channel_id === null ? null : id(data.channel_id);
  if (!userId || channelId === undefined) return [];
  const cacheKey = key("voice", config, userId);
  const previous = cache.get<Voice>(cacheKey);
  cache.set<Voice>(cacheKey, {
    channel_id: channelId,
    ...(id(data.session_id) ? { session_id: id(data.session_id) } : {}),
  });
  if (!previous && !cache.get<boolean>(key("voice-baseline", config)))
    return [];
  const before = previous?.channel_id ?? null;
  if (before === channelId) return [];
  const member = object(data.member);
  const lines = [line("Member", userLabel(user(member?.user), userId))];
  const title =
    before === null
      ? "Joined voice"
      : channelId === null
        ? "Left voice"
        : "Moved voice";
  if (before !== null && channelId !== null) {
    lines.push(
      line("From", channelLabel(before, cache, config)),
      line("To", channelLabel(channelId, cache, config)),
    );
  } else {
    lines.push(
      line(
        channelId ? "To" : "From",
        channelLabel(channelId ?? before, cache, config),
      ),
    );
  }
  // Session IDs survive many transitions. Only Gateway seq dedupe can suppress replays;
  // a fresh ID prevents outbox retention from swallowing a later identical transition.
  return [
    record(
      uniqueId(`voice:${config.guildId}:${userId}`),
      "voice",
      title,
      lines,
      cache,
      config,
    ),
  ];
}

function changes(value: unknown): Change[] {
  const result: Change[] = [];
  for (const raw of array(value)) {
    const data = object(raw);
    if (!data || typeof data.key !== "string") continue;
    const change: Change = { key: data.key };
    if (owns(data, "old_value")) change.old_value = data.old_value;
    if (owns(data, "new_value")) change.new_value = data.new_value;
    result.push(change);
  }
  return result;
}

function valueLabel(value: unknown): string {
  if (value === undefined) return "Unknown (not supplied)";
  if (value === null) return "None";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "string")
    return value ? esc(truncate(value, 600)) : "(empty)";
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "Unknown (unsupported value)";
}

const transition = (before: unknown, after: unknown): string =>
  `${valueLabel(before)} → ${valueLabel(after)}`;

function permissions(value: unknown): bigint | undefined {
  if (typeof value !== "string" || !/^\d{1,30}$/.test(value)) return undefined;
  return BigInt(value);
}

function visibility(allow: unknown, deny: unknown): string {
  const a = permissions(allow);
  const d = permissions(deny);
  if (a === undefined || d === undefined) return "Unknown";
  const allowed = (a & 1024n) !== 0n;
  const denied = (d & 1024n) !== 0n;
  if (allowed && denied) return "Allow + deny (conflicting bits)";
  return allowed ? "Allow" : denied ? "Deny" : "Inherit";
}

function overwriteTarget(
  data: ObjectValue,
  cache: Cache,
  config: LoggerConfig,
): string {
  const targetId = id(data.id);
  if (!targetId) return "Unknown target";
  if (data.type === 0 || data.type === "0" || data.type === "role")
    return `Role ${roleLabel(targetId, cache, config, text(data.role_name))}`;
  if (data.type === 1 || data.type === "1" || data.type === "member")
    return `Member ${esc(targetId)}`;
  return `Target ${esc(targetId)}`;
}

function overwriteList(value: unknown): Map<string, ObjectValue> | undefined {
  if (!Array.isArray(value)) return undefined;
  const result = new Map<string, ObjectValue>();
  for (const raw of value) {
    const data = object(raw);
    const targetId = id(data?.id);
    if (!data || !targetId) continue;
    const type =
      data.type === 0 || data.type === "0"
        ? "0"
        : data.type === 1 || data.type === "1"
          ? "1"
          : "unknown";
    result.set(`${type}:${targetId}`, data);
  }
  return result;
}

function overwriteChanges(
  change: Change,
  cache: Cache,
  config: LoggerConfig,
): string {
  const before = overwriteList(change.old_value);
  const after = overwriteList(change.new_value);
  if (!before || !after) {
    const supplied = after ?? before;
    const summary = supplied
      ? [...supplied.values()]
          .slice(0, 8)
          .map(
            (value) =>
              `${overwriteTarget(value, cache, config)}: ViewChannel ${visibility(value.allow, value.deny)}`,
          )
          .join("; ") || "None"
      : "Unknown";
    return `Before: ${before ? summary : "Unknown (not supplied)"}; after: ${after ? summary : "Unknown (not supplied)"}`;
  }
  const keys = new Set([...before.keys(), ...after.keys()]);
  const result: string[] = [];
  let changed = 0;
  for (const target of keys) {
    const old = before.get(target);
    const next = after.get(target);
    if (old && next && old.allow === next.allow && old.deny === next.deny)
      continue;
    changed++;
    if (result.length >= 8) continue;
    result.push(
      `${overwriteTarget(next ?? old!, cache, config)}: ViewChannel ${old ? visibility(old.allow, old.deny) : "Inherit (no overwrite)"} → ${next ? visibility(next.allow, next.deny) : "Inherit (no overwrite)"}; allow bits ${valueLabel(old ? old.allow : "0")} → ${valueLabel(next ? next.allow : "0")}; deny bits ${valueLabel(old ? old.deny : "0")} → ${valueLabel(next ? next.deny : "0")}`,
    );
  }
  if (changed > result.length)
    result.push(`… and ${changed - result.length} more changed overwrites`);
  return truncate(result.join("\n") || "No explicit overwrite changes", 1600);
}

function roleList(value: unknown, cache: Cache, config: LoggerConfig): string {
  if (!Array.isArray(value)) return "Unknown (not supplied)";
  const roles = value.flatMap((raw) => {
    const data = object(raw);
    const roleId = id(data?.id);
    return roleId ? [roleLabel(roleId, cache, config, text(data?.name))] : [];
  });
  const shown: string[] = [];
  let length = 0;
  for (const role of roles) {
    if (shown.length >= 15 || length + role.length > 1000) break;
    shown.push(role);
    length += role.length + 2;
  }
  const omitted = roles.length - shown.length;
  if (omitted) shown.push(`… and ${omitted} more roles`);
  return shown.join(", ") || "None";
}

function auditTimestamp(auditId: string): string | undefined {
  if (!/^\d{16,20}$/.test(auditId)) return undefined;
  const milliseconds = Number((BigInt(auditId) >> 22n) + 1420070400000n);
  const date = new Date(milliseconds);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

function auditDispatch(
  data: ObjectValue,
  cache: Cache,
  config: LoggerConfig,
): LogRecord[] {
  const auditId = id(data.id);
  if (!auditId || typeof data.action_type !== "number") return [];
  const action = data.action_type;
  const targetId = id(data.target_id);
  const options = object(data.options) ?? {};
  const entries = changes(data.changes);
  const common: string[] = [
    line(
      "Actor ID",
      data.user_id === null
        ? "Unknown / integration"
        : userLabel(undefined, id(data.user_id)),
    ),
  ];
  if (typeof data.reason === "string" && data.reason)
    common.push(line("Reason", esc(truncate(data.reason, 500))));
  const make = (
    category: Category,
    title: string,
    lines: string[],
  ): LogRecord[] => [
    record(
      `audit:${auditId}`,
      category,
      title,
      [
        common[0]!,
        ...lines.slice(0, 1),
        ...common.slice(1),
        ...lines.slice(1),
        line("Audit entry", esc(auditId)),
      ],
      cache,
      config,
      auditTimestamp(auditId),
    ),
  ];
  const member = line("Target ID", targetId ? esc(targetId) : "Unknown");

  if (action === 25) {
    const roleChanges = entries.filter(
      (entry) => entry.key === "$add" || entry.key === "$remove",
    );
    if (!roleChanges.length) return [];
    return make("role", "Member roles changed", [
      member,
      ...roleChanges.map((entry) =>
        line(
          entry.key === "$add" ? "Added" : "Removed",
          roleList(entry.new_value, cache, config),
        ),
      ),
    ]);
  }
  const moderationTitles: Record<number, string> = {
    20: "Member kicked",
    21: "Members pruned",
    22: "Member banned",
    23: "Member unbanned",
    26: "Members moved",
    27: "Members disconnected",
    28: "Bot added",
  };
  if (moderationTitles[action]) {
    const lines =
      action === 21 || action === 26 || action === 27 ? [] : [member];
    if (targetId && !lines.length) lines.push(member);
    if (options.count !== undefined)
      lines.push(line("Count", valueLabel(options.count)));
    if (options.members_removed !== undefined)
      lines.push(line("Members removed", valueLabel(options.members_removed)));
    if (options.delete_member_days !== undefined)
      lines.push(line("Inactive days", valueLabel(options.delete_member_days)));
    if (id(options.channel_id))
      lines.push(
        line("To channel", channelLabel(id(options.channel_id), cache, config)),
      );
    return make("moderation", moderationTitles[action]!, lines);
  }
  if (action === 24) {
    const relevant = entries.filter((entry) =>
      ["communication_disabled_until", "mute", "deaf"].includes(entry.key),
    );
    if (!relevant.length) return [];
    let title = "Member moderation changed";
    if (relevant.length === 1) {
      const change = relevant[0]!;
      if (change.key === "communication_disabled_until")
        title =
          change.new_value === null
            ? "Member timeout removed"
            : typeof change.new_value === "string"
              ? "Member timed out"
              : "Member timeout changed";
      if (change.key === "mute")
        title =
          change.new_value === false
            ? "Member unmuted"
            : change.new_value === true
              ? "Member muted"
              : "Member mute changed";
      if (change.key === "deaf")
        title =
          change.new_value === false
            ? "Member undeafened"
            : change.new_value === true
              ? "Member deafened"
              : "Member deaf changed";
    }
    const labels: Record<string, string> = {
      communication_disabled_until: "Timeout until",
      mute: "Server mute",
      deaf: "Server deaf",
    };
    return make("moderation", title, [
      member,
      ...relevant.map((entry) =>
        line(labels[entry.key]!, transition(entry.old_value, entry.new_value)),
      ),
    ]);
  }
  if (action === 72 || action === 73) {
    const channelId = id(options.channel_id);
    if (channelId && config.ignoredChannelIds.has(channelId)) return [];
    return make(
      "moderation",
      action === 72
        ? "Messages deleted by moderator"
        : "Messages bulk deleted by moderator",
      [
        ...(targetId ? [line("Message author", esc(targetId))] : []),
        line("Channel", channelLabel(channelId, cache, config)),
        line("Count", valueLabel(options.count)),
        line(
          "Details",
          "Audit entry only; individual message IDs/content are not supplied by Discord.",
        ),
      ],
    );
  }
  if (action >= 10 && action <= 15) {
    const nameChange = entries.find((entry) => entry.key === "name");
    const suppliedName =
      text(nameChange?.new_value) ?? text(nameChange?.old_value);
    const target = targetId ? channelLabel(targetId, cache, config) : "Unknown";
    const lines =
      !targetId && action === 11
        ? []
        : [
            ...(targetId ? [line("Target ID", esc(targetId))] : []),
            line(
              "Channel",
              suppliedName && target === esc(targetId ?? "")
                ? `#${esc(truncate(suppliedName, 120))} (${target})`
                : target,
            ),
          ];
    if (action >= 13) {
      lines.push(
        line("Overwrite target", overwriteTarget(options, cache, config)),
      );
      const allow = entries.find((entry) => entry.key === "allow");
      const deny = entries.find((entry) => entry.key === "deny");
      // Unchanged bits may be absent in audit updates; do not infer them as zero.
      const before =
        action === 13
          ? "Inherit (no overwrite)"
          : visibility(allow?.old_value, deny?.old_value);
      const after =
        action === 15
          ? "Inherit (no overwrite)"
          : visibility(allow?.new_value, deny?.new_value);
      lines.push(
        line(
          "Visibility overwrite (ViewChannel; explicit, not effective)",
          `${before} → ${after}`,
        ),
      );
      for (const entry of [allow, deny]) {
        if (!entry) continue;
        const bit = (value: unknown): string => {
          const bits = permissions(value);
          return bits === undefined
            ? "Unknown"
            : (bits & 1024n) !== 0n
              ? "Set"
              : "Not set";
        };
        lines.push(
          line(
            `ViewChannel ${entry.key} bit (explicit)`,
            `${bit(entry.old_value)} → ${bit(entry.new_value)}`,
          ),
        );
        lines.push(
          line(
            entry.key === "allow" ? "Allow bits" : "Deny bits",
            transition(entry.old_value, entry.new_value),
          ),
        );
      }
      return make(
        "channel",
        action === 13
          ? "Channel overwrite created"
          : action === 15
            ? "Channel overwrite deleted"
            : "Channel overwrite updated",
        lines,
      );
    }
    const labels: Record<string, string> = {
      name: "Name",
      topic: "Topic",
      type: "Type",
      position: "Position",
      parent_id: "Parent",
      nsfw: "Age restricted",
      bitrate: "Bitrate",
      user_limit: "User limit",
      rate_limit_per_user: "Slowmode seconds",
      rtc_region: "Voice region",
      default_auto_archive_duration: "Default archive minutes",
    };
    for (const entry of entries) {
      if (entry.key === "permission_overwrites") {
        lines.push(
          line(
            "Permission overwrites (explicit; not effective permissions)",
            overwriteChanges(entry, cache, config),
          ),
        );
      } else if (entry.key === "parent_id") {
        const format = (value: unknown): string =>
          value === null
            ? "None"
            : id(value)
              ? channelLabel(id(value), cache, config)
              : "Unknown (not supplied)";
        lines.push(
          line(
            "Parent",
            `${format(entry.old_value)} → ${format(entry.new_value)}`,
          ),
        );
      } else if (entry.key === "type") {
        const format = (value: unknown): string => {
          const names: Record<number, string> = {
            0: "Text",
            2: "Voice",
            4: "Category",
            5: "Announcement",
            13: "Stage",
            15: "Forum",
            16: "Media",
          };
          return typeof value === "number" && names[value]
            ? `${names[value]} (${value})`
            : valueLabel(value);
        };
        lines.push(
          line(
            "Type",
            `${format(entry.old_value)} → ${format(entry.new_value)}`,
          ),
        );
      } else if (owns(labels, entry.key)) {
        lines.push(
          line(
            labels[entry.key]!,
            transition(entry.old_value, entry.new_value),
          ),
        );
      }
    }
    if (!entries.length && targetId)
      lines.push(line("Changes", "Unknown (not supplied)"));
    const reorder =
      action === 11 &&
      (entries.length > 0 || !targetId) &&
      entries.every((entry) => entry.key === "position");
    return make(
      "channel",
      action === 10
        ? "Channel created"
        : action === 12
          ? "Channel deleted"
          : reorder
            ? "Channels reordered"
            : "Channel updated",
      lines,
    );
  }
  if (action >= 30 && action <= 32) {
    const nameChange = entries.find((entry) => entry.key === "name");
    const roleName = text(nameChange?.new_value) ?? text(nameChange?.old_value);
    const lines = [
      line(
        "Role",
        targetId ? roleLabel(targetId, cache, config, roleName) : "Unknown",
      ),
    ];
    const labels: Record<string, string> = {
      name: "Name",
      color: "Color",
      colors: "Colors",
      hoist: "Displayed separately",
      mentionable: "Mentionable",
      permissions: "Permission bits",
      icon_hash: "Icon hash",
      unicode_emoji: "Emoji",
    };
    for (const entry of entries) {
      if (owns(labels, entry.key))
        lines.push(
          line(
            labels[entry.key]!,
            transition(entry.old_value, entry.new_value),
          ),
        );
    }
    if (!entries.length && targetId)
      lines.push(line("Changes", "Unknown (not supplied)"));
    return make(
      "role",
      action === 30
        ? "Role created"
        : action === 32
          ? "Role deleted"
          : "Role updated",
      lines,
    );
  }
  return [];
}

/** Synchronous and transaction-safe: no network I/O or mutable process-local state. */
export function handleDispatch(
  event: string,
  data: unknown,
  cache: Cache,
  config: LoggerConfig,
): LogRecord[] {
  const payload = object(data);
  if (!payload) return [];
  if (event === "GUILD_CREATE") {
    if (payload.id === config.guildId && payload.unavailable !== true)
      bootstrap(payload, cache, config);
    return [];
  }
  if (event === "GUILD_UPDATE") {
    if (payload.id === config.guildId && typeof payload.name === "string")
      cache.set(key("guild", config), { name: payload.name });
    return [];
  }
  if (payload.guild_id !== config.guildId) return [];
  if (["CHANNEL_CREATE", "CHANNEL_UPDATE", "CHANNEL_DELETE"].includes(event)) {
    const value = channel(payload);
    if (!value) return [];
    const cacheKey = key("channel", config, value.id);
    if (event === "CHANNEL_DELETE") cache.delete(cacheKey);
    else cache.set(cacheKey, { ...cache.get<Channel>(cacheKey), ...value });
    return [];
  }
  if (
    ["GUILD_ROLE_CREATE", "GUILD_ROLE_UPDATE", "GUILD_ROLE_DELETE"].includes(
      event,
    )
  ) {
    const value = object(payload.role);
    const roleId = id(value?.id) ?? id(payload.role_id);
    if (!roleId) return [];
    const cacheKey = key("role", config, roleId);
    if (event === "GUILD_ROLE_DELETE") cache.delete(cacheKey);
    else
      cache.set(cacheKey, {
        ...cache.get<Role>(cacheKey),
        id: roleId,
        ...(text(value?.name) === undefined ? {} : { name: text(value?.name) }),
      });
    return [];
  }
  if (event === "GUILD_MEMBER_ADD" || event === "GUILD_MEMBER_REMOVE") {
    const member = user(payload.user);
    if (!member) return [];
    const joining = event === "GUILD_MEMBER_ADD";
    const joinedAt = text(payload.joined_at);
    const source = `member:${joining ? "join" : "leave"}:${config.guildId}:${member.id}`;
    return [
      record(
        joining && joinedAt ? `${source}:${joinedAt}` : uniqueId(source),
        joining ? "join" : "leave",
        joining ? "Member joined" : "Member left",
        [line("Member", userLabel(member))],
        cache,
        config,
        joining ? joinedAt : undefined,
      ),
    ];
  }
  if (
    [
      "MESSAGE_CREATE",
      "MESSAGE_UPDATE",
      "MESSAGE_DELETE",
      "MESSAGE_DELETE_BULK",
    ].includes(event)
  )
    return messageDispatch(event, payload, cache, config);
  if (event === "VOICE_STATE_UPDATE")
    return voiceDispatch(payload, cache, config);
  if (event === "GUILD_AUDIT_LOG_ENTRY_CREATE")
    return auditDispatch(payload, cache, config);
  return [];
}
