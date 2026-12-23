# Owenbot

Single-server Discord logger running as a normal, long-running Bun app. It connects directly to Discord Gateway v10 and keeps its cache, session and delivery queue in a local SQLite database. No HTTP server or external database is required.

## Configure Discord

1. Create an application and bot in the [Developer Portal](https://discord.com/developers/applications). Enable **Server Members Intent** on the Bot page. Leave Message Content off for screenshot-style metadata logs. If you want message text too, enable **Message Content Intent** there and set `LOG_MESSAGE_CONTENT` to `"true"` in `.env`.
2. Install the application on your server with the `bot` scope. Grant **View Audit Log** and **View Channels** for monitored channels. Grant **Send Messages** and **Embed Links** in bot-posted log channels. Administrator, Manage Roles and Connect aren't needed. Check channel permission overrides. Keep log channels staff-only: they can expose private channel activity, reasons and member IDs.
3. Enable Developer Mode in Discord → Settings → Advanced. Copy the server ID into `GUILD_ID` in `.env`. Set `LOG_CHANNEL_ID` to the ID of a private text channel, **not a channel name**. Keep snowflakes as strings. The footer uses the live server name.
4. Optional: set individual destination IDs below. Empty category values fall back to `LOG_CHANNEL_ID`. A webhook secret overrides both for that category. Every category needs a destination.

| Channel override            | Webhook secret           | Events                                                                             |
| --------------------------- | ------------------------ | ---------------------------------------------------------------------------------- |
| `JOIN_LOG_CHANNEL_ID`       | `JOIN_WEBHOOK_URL`       | Member joined                                                                      |
| `LEAVE_LOG_CHANNEL_ID`      | `LEAVE_WEBHOOK_URL`      | Member left, including kicks and bans                                              |
| `MESSAGE_LOG_CHANNEL_ID`    | `MESSAGE_WEBHOOK_URL`    | Edits, deletions and bulk deletions (one per message)                              |
| `ROLE_LOG_CHANNEL_ID`       | `ROLE_WEBHOOK_URL`       | Member roles added/removed, role creation, edits and deletion                      |
| `MODERATION_LOG_CHANNEL_ID` | `MODERATION_WEBHOOK_URL` | Audit entries including kicks, bans, unbans, timeouts, prunes and voice moderation |
| `VOICE_LOG_CHANNEL_ID`      | `VOICE_WEBHOOK_URL`      | Joins, moves and leaves; not self-mute changes                                     |
| `CHANNEL_LOG_CHANNEL_ID`    | `CHANNEL_WEBHOOK_URL`    | Creation, deletion, reordering, edits and permission overwrites                    |

**Matching the screenshots:** direct posts share the bot's name and avatar. For separate names like “Member Join Logs” and “Voice Logs”, create incoming webhooks under Discord channel settings → Integrations. Set their avatars to your logo. Store the copied `https://discord.com/api/webhooks/...` URLs in `.env`, not in source. The bot supplies each display name. Add all webhook destination channel IDs to `IGNORED_CHANNEL_IDS` (comma separated) so edits/deletions in them aren't logged. Direct destinations are automatically excluded from message logging. Discord renders timestamps in the viewer's locale.

## Run

Install Bun, then:

```sh
bun install --frozen-lockfile
# For a new checkout, copy .env.example to .env and fill in your settings.
bun run check
bun test
bun start
```

Bun loads `.env` automatically. Set `DISCORD_TOKEN` to the raw bot token without `Bot `, `GUILD_ID` to your server ID, and either `LOG_CHANNEL_ID` or destinations for every category. Existing local settings are kept in `.env`. Never commit secrets.

Use `bun run dev` for automatic restarts on source changes. Use `bun run build` to bundle to `dist/index.js`, then `bun dist/index.js` to run it. The app needs to stay running on your computer or host; use your host's process manager to restart it after a reboot or crash. Run one copy per bot token and database.

The database defaults to `data/owenbot.sqlite`; override `DATABASE_PATH` to choose another location. Keep that directory on persistent storage to retain queued logs and session state across restarts. Ctrl+C or SIGTERM closes the Gateway, stops timers, finishes any active delivery and closes SQLite.

Look for `Discord Gateway READY` or `RESUMED`. Verify by joining/leaving voice and editing/deleting a new test message outside the log channels. `4014` means a privileged intent isn't enabled/approved; `4004` indicates an invalid bot token. Correct the setting and restart. HTTP 403 on delivery usually means missing channel permissions. For local testing use a different test bot and server in your environment settings.

## Behavior and retention

- A message creation only seeds the cache. Defaults: metadata only, 86,400 seconds from last update, 20,000 recent message records (cleanup each minute). Adjust `MESSAGE_CACHE_TTL_SECONDS` and `MESSAGE_CACHE_MAX_ENTRIES`; TTL `0` disables message caching. Unknown or expired authors are marked rather than guessed. Optional content logging stores text and attachment metadata, not files. Turning it off clears cached messages and pending message deliveries on restart, not logs already in Discord. Inform members and set an appropriate retention policy for Discord itself.
- Role, channel and moderation attribution comes from live `GUILD_AUDIT_LOG_ENTRY_CREATE` events. Visibility shows explicit View Channel overwrite changes, not computed access for every member. Reorder detection uses position-only or targetless empty channel updates. There is no historical backfill. A kick or ban can generate both a departure and a separate audit log. Discord doesn't identify an executor in ordinary message-delete or member-leave events.
- Cache, Gateway sequence and queued logs commit together. The bot attempts session resume, retries rate limits and transient delivery errors, and clears sent payloads while keeping deduplication keys for seven days. Permanent failures are logged to the console and dropped. Events during an unresumable outage may be lost; interrupted sends can produce duplicates. Delivery isn't an archival guarantee.
