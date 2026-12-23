import {
  categories,
  type Category,
  type Env,
  type LoggerConfig,
} from "./types";

export type Destination = { channel: string } | { webhook: string };
export interface Settings extends LoggerConfig {
  destinations: Record<Category, Destination>;
  maxMessages: number;
}

function numberSetting(
  name: string,
  value: string | undefined,
  fallback: number,
) {
  const result = Number(value ?? fallback);
  if (!Number.isSafeInteger(result) || result < 0)
    throw new Error(`Invalid ${name}`);
  return result;
}

function snowflake(value: string | undefined, name: string) {
  if (!value || !/^\d{17,20}$/.test(value))
    throw new Error(`Missing or invalid ${name}`);
  return value;
}

export function settings(env: Env): Settings {
  if (!env.DISCORD_TOKEN) throw new Error("Missing DISCORD_TOKEN");
  const guildId = snowflake(env.GUILD_ID, "GUILD_ID");
  const ignoredChannelIds = new Set(
    (env.IGNORED_CHANNEL_IDS ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean)
      .map((id) => snowflake(id, "IGNORED_CHANNEL_IDS")),
  );
  const destinations = {} as Record<Category, Destination>;
  for (const category of categories) {
    const prefix = category.toUpperCase() as Uppercase<Category>;
    const webhook = env[`${prefix}_WEBHOOK_URL`];
    if (webhook) {
      if (
        !/^https:\/\/discord\.com\/api\/(?:v10\/)?webhooks\/\d{17,20}\/[\w.-]+$/.test(
          webhook,
        )
      )
        throw new Error(`Invalid ${prefix}_WEBHOOK_URL`);
      destinations[category] = { webhook };
    } else {
      const channel = snowflake(
        env[`${prefix}_LOG_CHANNEL_ID`] || env.LOG_CHANNEL_ID,
        `${prefix}_LOG_CHANNEL_ID or LOG_CHANNEL_ID`,
      );
      destinations[category] = { channel };
      ignoredChannelIds.add(channel);
    }
  }
  return {
    guildId,
    guildName: env.GUILD_NAME || "Discord",
    destinations,
    ignoredChannelIds,
    logMessageContent: env.LOG_MESSAGE_CONTENT === "true",
    messageCacheTtlSeconds: numberSetting(
      "MESSAGE_CACHE_TTL_SECONDS",
      env.MESSAGE_CACHE_TTL_SECONDS,
      86400,
    ),
    maxMessages: numberSetting(
      "MESSAGE_CACHE_MAX_ENTRIES",
      env.MESSAGE_CACHE_MAX_ENTRIES,
      20000,
    ),
  };
}
