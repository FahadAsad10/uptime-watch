// Uptime Watch on Cloudflare Workers: the API, the status page and the 5-minute checker.
import { type MailEnv, mailOn, validEmail } from "./brevo";
import { runChecks } from "./checker";
import { type Ctx, HttpError, Router, bearer, invalid, json, readJson } from "./http";
import { servePage } from "./page";
import { check, cleanUrl } from "./probe";
import { dayOf, lastDays, uptime } from "./stats";
import { Store } from "./store";

export interface Env extends MailEnv {
  DB: D1Database;
  ASSETS: Fetcher;
  APP_URL?: string;
  RATE_SALT?: string;
  /** The free plan allows 50 outgoing requests per run, so keep this well under that. */
  MAX_SITES?: string;
}

type C = Ctx<Env>;
const SID = "([\\w-]{6,12})";
const nowSec = (c: C) => Math.floor(c.now.getTime() / 1000);
const notFound = () => new HttpError(404, "Nothing is being watched here");

async function storeFor(env: Env) {
  const store = new Store(env.DB, env.RATE_SALT || "uptime-watch");
  await store.ready();
  return store;
}

export const router = new Router<Env>()
  .on("POST", "/api/sites", async (c) => {
    const body = await readJson(c.req);
    const url = cleanUrl(body.url);
    const name = String(body.name ?? "").split(/\s+/).filter(Boolean).join(" ").slice(0, 60) || new URL(url).hostname;
    const email = String(body.email ?? "").trim().toLowerCase() || null;
    if (email && !validEmail(email)) throw invalid("That email address doesn't look right");
    const store = await storeFor(c.env);
    if ((await store.countSites()) >= Number(c.env.MAX_SITES || 30)) {
      throw invalid("This server is watching as many sites as it can. Try again later.");
    }
    const t = nowSec(c);
    await store.rateLimit(c.req.headers.get("cf-connecting-ip"), t);
    // Check it once now, so a typo shows up straight away instead of as an outage.
    const first = await check(url);
    const { id, key } = await store.addSite(url, name, email, t, c.env.APP_URL || c.url.origin);
    const site = (await store.getSite(id))!;
    await store.record([
      {
        site,
        out: { t, ok: first.ok, ms: first.ms, code: first.code, error: first.error, state: first.ok ? "up" : "new", streak: first.ok ? 0 : 1, downSince: null },
      },
    ]);
    return json(201, {
      id,
      key,
      email_state: !email ? "none" : mailOn(c.env) ? "on" : "off",
      first_check: { ok: first.ok, ms: first.ms, code: first.code, error: first.error },
    });
  })
  .on("GET", `/api/sites/${SID}`, async (c) => {
    const store = await storeFor(c.env);
    const site = await store.getSite(c.params[0]);
    if (!site) throw notFound();
    const now = nowSec(c);
    const dayRows = await store.daysSince(site.id, dayOf(now - 29 * 86400));
    const days = lastDays(30, now).map((day) => {
      const got = dayRows.get(day);
      return got && got.checks
        ? { day, checks: got.checks, fails: got.fails, uptime: Math.round((10000 * (got.checks - got.fails)) / got.checks) / 100 }
        : { day, checks: 0, fails: 0, uptime: null };
    });
    const checks = await store.checksSince(site.id, now - 86400);
    const total = days.reduce((s, d) => s + d.checks, 0);
    const fails = days.reduce((s, d) => s + d.fails, 0);
    const owner = await store.keyOk(site, bearer(c.req, c.url));
    return json(200, {
      id: site.id,
      name: site.name,
      url: site.url,
      state: site.state,
      down_since: site.down_since,
      last_check: site.last_check,
      last_ms: site.last_ms,
      last_error: site.last_err,
      uptime_24h: uptime(checks, now - 86400),
      uptime_30d: total ? Math.round((10000 * (total - fails)) / total) / 100 : null,
      checks,
      days,
      incidents: await store.incidents(site.id),
      owner,
      ...(owner ? { email: site.email, email_state: !site.email ? "none" : mailOn(c.env) ? "on" : "off" } : {}),
    });
  })
  .on("DELETE", `/api/sites/${SID}`, async (c) => {
    const store = await storeFor(c.env);
    const site = await store.getSite(c.params[0]);
    if (!site) throw notFound();
    if (!(await store.keyOk(site, bearer(c.req, c.url)))) throw new HttpError(403, "That link doesn't match this site");
    await store.deleteSite(site.id);
    return json(200, { deleted: true });
  });

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    return (await router.handle(req, env)) ?? servePage(req, env.ASSETS);
  },
  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext) {
    const t = Math.floor(event.scheduledTime / 1000);
    ctx.waitUntil(
      (async () => {
        await runChecks(env, t);
        // Once a day (the 03:00 UTC run), drop history past its keep time.
        const secondOfDay = t % 86400;
        if (secondOfDay >= 3 * 3600 && secondOfDay < 3 * 3600 + 300) await (await storeFor(env)).cleanUp(t);
      })(),
    );
  },
} satisfies ExportedHandler<Env>;
