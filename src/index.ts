import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { settings } from "./config";
import { DiscordGateway } from "./gateway";
import { Store } from "./store";
import type { Env } from "./types";
require('./webserver'); // Import the webserver module to start the server

export function main(env = process.env) {
  const config = env as unknown as Env;
  settings(config);
  const path = config.DATABASE_PATH || "data/owenbot.sqlite";
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true });
  db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;");
  let closing = false;
  const shutdown = async (code = 0) => {
    if (closing) return;
    closing = true;
    await bot.stop();
    db.close();
    process.exitCode = code;
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  };
  const bot = new DiscordGateway(config, new Store(db), () => void shutdown(1));
  const onSignal = () => {
    void shutdown();
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  bot.start();
  console.log("Owenbot started");
  return shutdown;
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : "Owenbot failed to start",
    );
    process.exitCode = 1;
  }
}
