import { setTimeout as sleep } from "node:timers/promises";
import { settings, type Settings } from "./config";
import { deliver } from "./delivery";
import { handleDispatch } from "./logging";
import { Store } from "./store";
import type { Env, GatewayPacket, GatewaySession } from "./types";

const gateway = "wss://gateway.discord.gg";
// GUILDS, GUILD_MEMBERS, GUILD_MODERATION, GUILD_VOICE_STATES, GUILD_MESSAGES
const baseIntents = 1 | 2 | 4 | 128 | 512;

export class DiscordGateway {
  private store: Store;
  private config: Settings;
  private socket?: WebSocket;
  private session?: GatewaySession;
  private pulse?: ReturnType<typeof setTimeout>;
  private reconnect?: ReturnType<typeof setTimeout>;
  private failures = 0;
  private awaitingAck = false;
  private stopped = false;
  private delivery?: Promise<void>;
  private maintenance?: ReturnType<typeof setInterval>;
  private abort = new AbortController();

  constructor(
    private env: Env,
    store: Store,
    private onFatal: () => void = () => {},
  ) {
    this.config = settings(env);
    this.store = store;
    const mode = this.config.logMessageContent;
    if (this.store.get<boolean>("content") !== mode) {
      this.store.transaction(() => {
        this.store.delete("session");
        this.store.deletePrefix("message:");
        if (!mode) this.store.clearMessageDeliveries();
        this.store.set("content", mode);
      });
    }
    this.session = this.store.get<GatewaySession>("session");
  }

  start() {
    if (this.maintenance || this.stopped) return;
    void this.tick().catch(() => console.error("Gateway maintenance failed"));
    this.maintenance = setInterval(() => {
      void this.tick().catch(() => console.error("Gateway maintenance failed"));
    }, 60000);
  }

  async tick() {
    if (this.stopped) return;
    this.store.maintain(this.config.maxMessages);
    if (!this.socket && !this.reconnect) this.openGateway();
    await this.flush();
  }

  async stop() {
    this.stopped = true;
    clearInterval(this.maintenance);
    clearTimeout(this.pulse);
    clearTimeout(this.reconnect);
    this.abort.abort();
    const ws = this.socket;
    this.socket = undefined;
    ws?.close(1000, "Shutdown");
    await this.delivery;
  }

  private openGateway() {
    const url = new URL(this.session?.resumeUrl ?? gateway);
    url.search = "v=10&encoding=json";
    const ws = (this.socket = new WebSocket(url.toString()));
    this.pulse = setTimeout(() => this.disconnect(ws), 30000);
    ws.addEventListener("close", (event) => this.disconnect(ws, event.code));
    ws.addEventListener("error", () => this.disconnect(ws));
    ws.addEventListener("message", (event) => {
      if (ws !== this.socket) return;
      try {
        const packet = JSON.parse(event.data as string) as GatewayPacket;
        this.packet(ws, packet);
      } catch {
        console.error(
          "Gateway dispatch failed; reconnecting from last committed sequence",
        );
        this.disconnect(ws);
      }
    });
  }

  private disconnect(ws: WebSocket, code = 0) {
    if (ws !== this.socket) return;
    this.socket = undefined;
    clearTimeout(this.pulse);
    try {
      ws.close(4000, "Reconnect");
    } catch {
      /* closed */
    }
    if ([4004, 4010, 4011, 4012, 4013, 4014].includes(code)) {
      this.stopped = true;
      this.store.delete("session");
      console.error(
        "Gateway stopped. Check Discord token and intents, then restart.",
        code,
      );
      this.onFatal();
      return;
    }
    if ([4003, 4005, 4007, 4009].includes(code)) {
      this.session = undefined;
      this.store.delete("session");
    }
    const delay =
      Math.min(60000, 6000 * 2 ** this.failures++) + Math.random() * 2000;
    this.reconnect = setTimeout(() => {
      this.reconnect = undefined;
      this.openGateway();
    }, delay);
  }

  private heartbeat(ws: WebSocket) {
    ws.send(JSON.stringify({ op: 1, d: this.session?.sequence ?? null }));
    this.awaitingAck = true;
  }

  private packet(ws: WebSocket, { op, d, s, t }: GatewayPacket) {
    switch (op) {
      case 10: {
        clearTimeout(this.pulse);
        const interval = (d as { heartbeat_interval: number })
          .heartbeat_interval;
        this.awaitingAck = false;
        const beat = () => {
          if (ws !== this.socket) return;
          if (this.awaitingAck || ws.readyState !== WebSocket.OPEN)
            return this.disconnect(ws);
          this.heartbeat(ws);
          this.pulse = setTimeout(beat, interval);
        };
        this.pulse = setTimeout(beat, Math.random() * interval);
        const token = this.env.DISCORD_TOKEN;
        ws.send(
          JSON.stringify(
            this.session
              ? {
                  op: 6,
                  d: {
                    token,
                    session_id: this.session.id,
                    seq: this.session.sequence,
                  },
                }
              : {
                  op: 2,
                  d: {
                    token,
                    intents:
                      baseIntents | (this.config.logMessageContent ? 32768 : 0),
                    properties: {
                      os: process.platform,
                      browser: "owenbot",
                      device: "owenbot",
                    },
                  },
                },
          ),
        );
        break;
      }
      case 11:
        this.awaitingAck = false;
        break;
      case 1:
        this.heartbeat(ws);
        break;
      case 7:
        this.disconnect(ws);
        break;
      case 9:
        this.disconnect(ws, d === true ? 0 : 4009);
        break;
      case 0: {
        if (!t || s == null) return;
        let session = this.session;
        if (t === "READY") {
          const ready = d as { session_id: string; resume_gateway_url: string };
          session = {
            id: ready.session_id,
            resumeUrl: ready.resume_gateway_url,
            sequence: s,
          };
        } else if (!session || s <= session.sequence) return;
        const next = { ...session, sequence: s };
        const queued = this.store.transaction(() => {
          const logs = handleDispatch(t, d, this.store, this.config);
          this.store.saveDispatch(next, logs);
          return logs.length;
        });
        this.session = next;
        if (t === "READY" || t === "RESUMED") {
          this.failures = 0;
          console.log("Discord Gateway", t);
        }
        if (queued) this.flush();
      }
    }
  }

  private flush() {
    if (this.stopped) return Promise.resolve();
    return (this.delivery ??= this.drain()
      .catch(() => {
        if (!this.stopped) console.error("Delivery queue failed; will retry");
      })
      .finally(() => {
        this.delivery = undefined;
      }));
  }

  private wait(delay: number) {
    return sleep(delay, undefined, { signal: this.abort.signal });
  }

  private async drain() {
    // Pace sends across destinations and wake when queued retries are due.
    while (!this.stopped) {
      const job = this.store.next();
      if (!job) return;
      if (job.due > Date.now()) {
        await this.wait(job.due - Date.now());
        continue;
      }
      const { record, attempts } = job;
      const result = await deliver(
        record,
        this.config.destinations[record.category],
        this.env.DISCORD_TOKEN,
      );
      if (result.status >= 200 && result.status < 300)
        this.store.complete(record.id);
      else if (result.status === 429) {
        const delay = result.retryMs ?? 5000;
        this.store.retry(record.id, delay, true);
        await this.wait(delay);
        continue;
      } else if ((!result.status || result.status >= 500) && attempts < 6) {
        this.store.retry(record.id, 2000 * 2 ** attempts, false);
      } else {
        console.error(
          "Discord delivery abandoned",
          record.category,
          result.status,
        );
        this.store.complete(record.id);
      }
      await this.wait(500);
    }
  }
}
