import { Database } from "bun:sqlite";
import type { Cache, GatewaySession, LogRecord } from "./types";

const day = 86400000;
export class Store implements Cache {
  constructor(private db: Database) {
    this.db
      .exec(`CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires INTEGER);
    CREATE INDEX IF NOT EXISTS expiry ON cache(expires) WHERE expires IS NOT NULL;
    CREATE TABLE IF NOT EXISTS outbox (id TEXT PRIMARY KEY, payload TEXT, created INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, due INTEGER);
    CREATE INDEX IF NOT EXISTS delivery ON outbox(due) WHERE due IS NOT NULL;
    CREATE INDEX IF NOT EXISTS retention ON outbox(created);`);
  }
  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }
  clearMessageDeliveries() {
    this.db.run(
      `DELETE FROM outbox WHERE json_extract(payload,'$.category')='message'`,
    );
  }
  private run(query: string, ...args: import("bun:sqlite").SQLQueryBindings[]) {
    this.db.query(query).run(...args);
  }
  get<T>(key: string): T | undefined {
    const row = this.db
      .query<{ value: string }, [string, number]>(
        "SELECT value FROM cache WHERE key=? AND (expires IS NULL OR expires>?)",
      )
      .get(key, Date.now());
    return row ? JSON.parse(row.value) : undefined;
  }
  set<T>(key: string, value: T, ttlSeconds?: number) {
    this.run(
      "INSERT OR REPLACE INTO cache VALUES(?,?,?)",
      key,
      JSON.stringify(value),
      ttlSeconds === undefined ? null : Date.now() + ttlSeconds * 1000,
    );
  }
  delete(key: string) {
    this.run("DELETE FROM cache WHERE key=?", key);
  }
  deletePrefix(prefix: string) {
    this.run(
      "DELETE FROM cache WHERE key>=? AND key<?",
      prefix,
      prefix + "\uffff",
    );
  }
  maintain(max: number) {
    const now = Date.now();
    this.run("DELETE FROM cache WHERE expires<=?", now);
    this.run(
      `DELETE FROM cache WHERE rowid IN (SELECT rowid FROM cache WHERE expires IS NOT NULL ORDER BY expires DESC LIMIT -1 OFFSET ?)`,
      max,
    );
    this.run("DELETE FROM outbox WHERE created<?", now - 7 * day);
  }
  saveDispatch(session: GatewaySession, records: LogRecord[]) {
    this.set("session", session);
    const now = Date.now();
    for (const record of records)
      this.run(
        "INSERT OR IGNORE INTO outbox(id,payload,created,due) VALUES (?,?,?,?)",
        record.id,
        JSON.stringify(record),
        now,
        now,
      );
  }
  next() {
    const row = this.db
      .query<{ payload: string; attempts: number; due: number }, []>(
        "SELECT payload, attempts, due FROM outbox WHERE due IS NOT NULL ORDER BY due, rowid LIMIT 1",
      )
      .get();
    if (row)
      return {
        record: JSON.parse(row.payload) as LogRecord,
        attempts: row.attempts,
        due: row.due,
      };
  }
  complete(id: string) {
    // Retain only the deduplication key after delivery.
    this.run("UPDATE outbox SET payload=NULL,due=NULL WHERE id=?", id);
  }
  retry(id: string, delay: number, limited: boolean) {
    this.run(
      "UPDATE outbox SET due=?,attempts=attempts+? WHERE id=?",
      Date.now() + delay,
      limited ? 0 : 1,
      id,
    );
  }
}
