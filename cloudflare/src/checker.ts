// Runs every 5 minutes from a Cron Trigger. Checks every site at once, records the
// results and emails the owner when a site goes down or comes back.
import { escapeHtml, mailOn, sendMail } from "./brevo";
import type { Env } from "./index";
import { type Result, check } from "./probe";
import { nextState, durationText } from "./stats";
import { type Outcome, type Site, Store } from "./store";

export function decide(site: Site, r: Result, t: number): { out: Outcome; event: "down" | "up" | null } {
  const [state, streak, event] = nextState(site.state, site.streak, r.ok);
  const out: Outcome = { t, ok: r.ok, ms: r.ms, code: r.code, error: r.error, state, streak, downSince: site.down_since };
  if (event === "down") {
    // the outage started at the first failed check of the streak (5 minutes per check)
    out.downSince = t - (streak - 1) * 300;
    out.open = out.downSince;
  } else if (event === "up") {
    if (site.down_since) out.close = site.down_since;
    out.downSince = null;
  }
  return { out, event };
}

async function sendAlert(env: Env, site: Site, event: "down" | "up", r: Result, t: number) {
  const base = env.APP_URL || site.app_url || "";
  const page = `${base}/#s/${site.id}`;
  const lines =
    event === "down"
      ? [`${site.name} is down.`, `${site.url} failed twice in a row: ${r.error || `HTTP ${r.code}`}.`, "I'll email again when it's back."]
      : [`${site.name} is back up.`, `It was down for about ${durationText(t - (site.down_since ?? t))}.`, `Checked ${site.url}.`];
  const html =
    '<div style="font-family:Georgia,serif;color:#2a231b;max-width:520px">' +
    lines.map((l) => `<p>${escapeHtml(l)}</p>`).join("") +
    (base ? `<p><a href="${escapeHtml(page)}" style="color:#c4502a">Open the status page</a></p>` : "") +
    "</div>";
  await sendMail(env, site.email!, lines[0], `${lines.join("\n")}\n\n${page}\n`, html);
}

export async function runChecks(env: Env, t: number, probe: (url: string) => Promise<Result> = (u) => check(u)) {
  const store = new Store(env.DB);
  await store.ready();
  const sites = await store.allSites();
  const results = await Promise.all(sites.map((s) => probe(s.url)));
  const decided = sites.map((site, i) => ({ site, ...decide(site, results[i], t) }));
  await store.record(decided);
  let alerts = 0;
  for (const { site, event } of decided) {
    if (!event) continue;
    alerts++;
    if (site.email && mailOn(env)) {
      try {
        await sendAlert(env, site, event, results[sites.indexOf(site)], t);
      } catch (err) {
        console.error(`alert email failed for ${site.id}`, err);
      }
    }
  }
  const summary = { sites: sites.length, down: results.filter((r) => !r.ok).length, alerts };
  console.log("check run", JSON.stringify({ ...summary, t }));
  return summary;
}
