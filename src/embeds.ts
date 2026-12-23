import type { Category, Embed } from "./types";

export const categoryColors: Record<Category, number> = {
  join: 0x499575,
  leave: 0xd19060,
  message: 0x5684d8,
  role: 0xa06ece,
  moderation: 0xb05565,
  voice: 0x448999,
  channel: 0x697acb,
};

/** Escape user-controlled text, including mention syntax even with allowed_mentions disabled. */
export function escapeMarkdown(value: string): string {
  return value
    .replace(/([\\`*_{}\[\]()<>~|#+-])/g, "\\$1")
    .replace(/^([ \t]*\d+)\.(?=\s)/gm, "$1\\.")
    .replace(/@/g, "@\u200b");
}

export function truncate(value: string, limit: number): string {
  if (limit <= 0) return "";
  if (value.length <= limit) return value;
  let end = limit - 1;
  // Do not split a UTF-16 surrogate pair, or leave an escaped ellipsis.
  if (end > 0 && /[\uD800-\uDBFF]/.test(value[end - 1]!)) end--;
  let slashes = 0;
  while (end - slashes > 0 && value[end - slashes - 1] === "\\") slashes++;
  if (slashes % 2) end--;
  return value.slice(0, end) + "…";
}

export interface EmbedOptions {
  timestamp?: string | number;
  fields?: NonNullable<Embed["fields"]>;
}

/** Descriptions/fields contain trusted formatting with escaped dynamic values. */
export function renderEmbed(
  category: Category,
  guildName: string,
  title: string,
  description: string,
  options: EmbedOptions = {},
): Embed {
  const date = new Date(options.timestamp ?? Date.now());
  const embed: Embed = {
    title: truncate(title, 256),
    description: truncate(description, 4096),
    color: categoryColors[category],
    timestamp: Number.isFinite(date.getTime())
      ? date.toISOString()
      : new Date().toISOString(),
    footer: {
      text: truncate(
        `${guildName} • Discord / ${category === "join" || category === "leave" ? "Member" : ""}${category[0]!.toUpperCase()}${category.slice(1)}`,
        2048,
      ),
    },
  };
  // Discord counts all text in one embed towards the 6000-character limit.
  let remaining = 6000 - embed.title.length - embed.description.length;
  embed.footer.text = truncate(embed.footer.text, Math.max(0, remaining));
  remaining -= embed.footer.text.length;
  const fields: NonNullable<Embed["fields"]> = [];
  for (const field of options.fields?.slice(0, 25) ?? []) {
    if (remaining < 2) break;
    const name = truncate(
      field.name || "Details",
      Math.min(256, remaining - 1),
    );
    const value = truncate(
      field.value || "Unknown",
      Math.min(1024, remaining - name.length),
    );
    fields.push({
      name,
      value,
      ...(field.inline === undefined ? {} : { inline: field.inline }),
    });
    remaining -= name.length + value.length;
  }
  if (fields.length) embed.fields = fields;
  return embed;
}
