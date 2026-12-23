export const categories = [
  "join",
  "leave",
  "message",
  "role",
  "moderation",
  "voice",
  "channel",
] as const;
export type Category = (typeof categories)[number];

export interface Embed {
  title: string;
  description: string;
  color: number;
  timestamp: string;
  footer: { text: string };
  fields?: { name: string; value: string; inline?: boolean }[];
}

export interface LogRecord {
  /** Stable source-event identifier, independent of Gateway sessions. */
  id: string;
  category: Category;
  embed: Embed;
}

/** Synchronous persistent cache; event handling runs inside a storage transaction. */
export interface Cache {
  get<T>(key: string): T | undefined;
  set<T>(key: string, value: T, ttlSeconds?: number): void;
  delete(key: string): void;
  deletePrefix(prefix: string): void;
}

export interface LoggerConfig {
  guildId: string;
  guildName: string;
  messageCacheTtlSeconds: number;
  logMessageContent: boolean;
  ignoredChannelIds: Set<string>;
}

export interface Env {
  DATABASE_PATH?: string;
  DISCORD_TOKEN: string;
  GUILD_ID: string;
  GUILD_NAME?: string;
  LOG_CHANNEL_ID?: string;
  JOIN_LOG_CHANNEL_ID?: string;
  LEAVE_LOG_CHANNEL_ID?: string;
  MESSAGE_LOG_CHANNEL_ID?: string;
  ROLE_LOG_CHANNEL_ID?: string;
  MODERATION_LOG_CHANNEL_ID?: string;
  VOICE_LOG_CHANNEL_ID?: string;
  CHANNEL_LOG_CHANNEL_ID?: string;
  JOIN_WEBHOOK_URL?: string;
  LEAVE_WEBHOOK_URL?: string;
  MESSAGE_WEBHOOK_URL?: string;
  ROLE_WEBHOOK_URL?: string;
  MODERATION_WEBHOOK_URL?: string;
  VOICE_WEBHOOK_URL?: string;
  CHANNEL_WEBHOOK_URL?: string;
  LOG_MESSAGE_CONTENT?: string;
  MESSAGE_CACHE_TTL_SECONDS?: string;
  MESSAGE_CACHE_MAX_ENTRIES?: string;
  IGNORED_CHANNEL_IDS?: string;
}

export interface GatewayPacket {
  op: number;
  d: unknown;
  s?: number | null;
  t?: string | null;
}

export interface GatewaySession {
  id: string;
  resumeUrl: string;
  sequence: number;
}
