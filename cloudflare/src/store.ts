// D1 tables: sites, one row per check (kept 31 days), per-day counters and incidents
// (kept 100 days), and a per-address limit on adding sites.
import { invalid } from "./http";
import { ensureSchema } from "./schema";
import { sameDigest, sha256, token } from "./secret";
import { type Check, type State, dayOf } from "./stats";

export const ADD_PER_IP_PER_DAY = 5;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS sites (
     id TEXT PRIMARY KEY, url TEXT NOT NULL, name TEXT NOT NULL, email TEXT, key_hash TEXT NOT NULL,
     state TEXT NOT NULL DEFAULT 'new', streak INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL,
     last_check INTEGER, last_ms INTEGER NOT NULL DEFAULT 0, last_code INTEGER NOT NULL DEFAULT 0,
     last_err TEXT NOT NULL DEFAULT '', down_since INTEGER, app_url TEXT)`,
  `CREATE TABLE IF NOT EXISTS checks (
     site_id TEXT NOT NULL, t INTEGER NOT NULL, ok INTEGER NOT NULL, ms INTEGER NOT NULL,
     code INTEGER NOT NULL, err TEXT NOT NULL, PRIMARY KEY (site_id, t))`,
  `CREATE TABLE IF NOT EXISTS days (
     site_id TEXT NOT NULL, day TEXT NOT NULL, checks INTEGER NOT NULL, fails INTEGER NOT NULL,
     PRIMARY KEY (site_id, day))`,
  `CREATE TABLE IF NOT EXISTS incidents (
     site_id TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER, cause TEXT NOT NULL,
     PRIMARY KEY (site_id, start))`,
  `CREATE TABLE IF NOT EXISTS rates (who TEXT NOT NULL, day TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (who, day))`,
];

export interface Site {
  id: string;
  url: string;
  name: string;
  email: string | null;
  key_hash: string;
  state: State;
  streak: number;
  last_check: number | null;
  last_ms: number;
  last_code: number;
  last_err: string;
  down_since: number | null;
  app_url: string | null;
}

export interface Outcome {
  t: number;
  ok: boolean;
  ms: number;
  code: number | null;
  error: string;
  state: State;
  streak: number;
  downSince: number | null;
  /** an incident to open (its start) or close (its start), if any */
  open?: number;
  close?: number;
}

export class Store {
  constructor(
    readonly db: D1Database,
    private salt = "uptime-watch",
  ) {}

  ready() {
    return ensureSchema(this.db, SCHEMA);
  }

  async rateLimit(ip: string | null, t: number) {
    if (!ip) return;
    const who = (await sha256(`${this.salt}:${ip}`)).slice(0, 20);
    const row = await this.db
      .prepare(
        `INSERT INTO rates (who, day, n) VALUES (?, ?, 1)
         ON CONFLICT (who, day) DO UPDATE SET n = n + 1 WHERE n < ? RETURNING n`,
      )
      .bind(who, dayOf(t), ADD_PER_IP_PER_DAY)
      .first();
    if (!row) throw invalid("That's enough sites from one place for today");
  }

  async countSites(): Promise<number> {
    return (await this.db.prepare("SELECT COUNT(*) AS n FROM sites").first<{ n: number }>())?.n ?? 0;
  }

  async addSite(url: string, name: string, email: string | null, t: number, appUrl: string | null = null) {
    const id = token(8);
    const key = token(27);
    await this.db
      .prepare("INSERT INTO sites (id, url, name, email, key_hash, created, app_url) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(id, url, name, email, await sha256(key), t, appUrl)
      .run();
    return { id, key };
  }

  getSite(id: string) {
    return this.db.prepare("SELECT * FROM sites WHERE id = ?").bind(id).first<Site>();
  }

  async keyOk(site: Site, key: string | null) {
    return Boolean(key) && sameDigest(site.key_hash, await sha256(key!));
  }

  async allSites(): Promise<Site[]> {
    return (await this.db.prepare("SELECT * FROM sites ORDER BY id").all<Site>()).results;
  }

  /** Save checks, bump the day's counters, update each site and its incidents, in one batch. */
  async record(items: { site: Site; out: Outcome }[]) {
    const stmts: D1PreparedStatement[] = [];
    for (const { site, out } of items) {
      stmts.push(
        this.db
          .prepare("INSERT OR REPLACE INTO checks (site_id, t, ok, ms, code, err) VALUES (?, ?, ?, ?, ?, ?)")
          .bind(site.id, out.t, out.ok ? 1 : 0, out.ms, out.code ?? 0, out.error),
        this.db
          .prepare(
            `INSERT INTO days (site_id, day, checks, fails) VALUES (?, ?, 1, ?)
             ON CONFLICT (site_id, day) DO UPDATE SET checks = checks + 1, fails = fails + excluded.fails`,
          )
          .bind(site.id, dayOf(out.t), out.ok ? 0 : 1),
        this.db
          .prepare(
            `UPDATE sites SET state = ?, streak = ?, last_check = ?, last_ms = ?, last_code = ?, last_err = ?,
             down_since = ? WHERE id = ?`,
          )
          .bind(out.state, out.streak, out.t, out.ms, out.code ?? 0, out.error, out.downSince, site.id),
      );
      if (out.open !== undefined) {
        stmts.push(
          this.db
            .prepare("INSERT OR IGNORE INTO incidents (site_id, start, cause) VALUES (?, ?, ?)")
            .bind(site.id, out.open, out.error || `HTTP ${out.code}`),
        );
      }
      if (out.close !== undefined) {
        stmts.push(this.db.prepare("UPDATE incidents SET end = ? WHERE site_id = ? AND start = ?").bind(out.t, site.id, out.close));
      }
    }
    if (stmts.length) await this.db.batch(stmts);
  }

  async checksSince(id: string, since: number): Promise<Check[]> {
    const { results } = await this.db
      .prepare("SELECT t, ok, ms FROM checks WHERE site_id = ? AND t >= ? ORDER BY t")
      .bind(id, since)
      .all<{ t: number; ok: number; ms: number }>();
    return results.map((r) => ({ t: r.t, ok: Boolean(r.ok), ms: r.ms }));
  }

  async daysSince(id: string, sinceDay: string) {
    const { results } = await this.db
      .prepare("SELECT day, checks, fails FROM days WHERE site_id = ? AND day >= ?")
      .bind(id, sinceDay)
      .all<{ day: string; checks: number; fails: number }>();
    return new Map(results.map((r) => [r.day, r]));
  }

  async incidents(id: string, limit = 10) {
    const { results } = await this.db
      .prepare("SELECT start, end, cause FROM incidents WHERE site_id = ? ORDER BY start DESC LIMIT ?")
      .bind(id, limit)
      .all<{ start: number; end: number | null; cause: string }>();
    return results;
  }

  async deleteSite(id: string) {
    await this.db.batch(
      ["checks", "days", "incidents"].map((t) => this.db.prepare(`DELETE FROM ${t} WHERE site_id = ?`).bind(id)).concat(
        this.db.prepare("DELETE FROM sites WHERE id = ?").bind(id),
      ),
    );
  }

  /** What DynamoDB's TTL did in the AWS version. */
  async cleanUp(t: number) {
    await this.db.batch([
      this.db.prepare("DELETE FROM checks WHERE t < ?").bind(t - 31 * 86400),
      this.db.prepare("DELETE FROM days WHERE day < ?").bind(dayOf(t - 100 * 86400)),
      this.db.prepare("DELETE FROM incidents WHERE start < ?").bind(t - 100 * 86400),
      this.db.prepare("DELETE FROM rates WHERE day < ?").bind(dayOf(t - 2 * 86400)),
    ]);
  }
}
