import type { Category, LogRecord } from "./types";
import type { Destination } from "./config";

const names: Record<Category, string> = {
  join: "Member Join Logs",
  leave: "Member Leave Logs",
  message: "Message Logs",
  role: "Role Logs",
  moderation: "Moderation Logs",
  voice: "Voice Logs",
  channel: "Channel Logs",
};

export async function deliver(
  record: LogRecord,
  destination: Destination,
  token: string,
  request: (url: string, init: RequestInit) => Promise<Response> = fetch,
) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  const body = {
    embeds: [record.embed],
    allowed_mentions: { parse: [] },
    username: undefined as string | undefined,
  };
  let url: string;
  if ("webhook" in destination) {
    url = `${destination.webhook}?wait=true`;
    body.username = names[record.category];
  } else {
    headers.Authorization = `Bot ${token}`;
    url = `https://discord.com/api/v10/channels/${destination.channel}/messages`;
  }
  try {
    const response = await request(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(12000),
    });
    if (response.status === 429) {
      const data = (await response.json()) as { retry_after?: number };
      return {
        status: 429,
        retryMs: Math.ceil(1000 * Math.max(1, Number(data.retry_after) || 5)),
      };
    }
    await response.body?.cancel();
    return { status: response.status };
  } catch {
    // Network errors can contain the secret webhook URL.
    return { status: 0 };
  }
}
