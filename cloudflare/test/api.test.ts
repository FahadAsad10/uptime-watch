import { afterEach, describe, expect, it, vi } from "vitest";
import { runChecks } from "../src/checker";
import { ADD_PER_IP_PER_DAY, Store } from "../src/store";
import { call, makeEnv } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

const T0 = Date.UTC(2027, 0, 10, 12) / 1000;
const ok = async () => ({ ok: true, code: 200, ms: 120, error: "" });
const down = async () => ({ ok: false, code: 503, ms: 300, error: "HTTP 503" });

async function addSite(env: any, extra: Record<string, unknown> = {}) {
  vi.stubGlobal("fetch", async () => new Response("hi", { status: 200 }));
  const r = await call(env, "POST", "/api/sites", { body: { url: "example.com", ...extra }, now: new Date(T0 * 1000) });
  expect(r.status).toBe(201);
  return r.body;
}

describe("api", () => {
  it("adds a site, checks it at once and shows a public status page", async () => {
    const env = makeEnv();
    const s = await addSite(env, { name: "My shop" });
    expect(s.first_check).toMatchObject({ ok: true, code: 200 });
    expect(s.email_state).toBe("none");
    const page = (await call(env, "GET", `/api/sites/${s.id}`, { now: new Date(T0 * 1000) })).body;
    expect(page).toMatchObject({ name: "My shop", url: "https://example.com", state: "up", uptime_24h: 100, owner: false });
    expect(page.days).toHaveLength(30);
    expect(page.days[29]).toMatchObject({ day: "2027-01-10", checks: 1, fails: 0, uptime: 100 });
    expect(page.email).toBeUndefined();
    const mine = (await call(env, "GET", `/api/sites/${s.id}`, { key: s.key, now: new Date(T0 * 1000) })).body;
    expect(mine.owner).toBe(true);
  });

  it("refuses private addresses, bad emails and too many adds", async () => {
    const env = makeEnv();
    expect((await call(env, "POST", "/api/sites", { body: { url: "http://169.254.169.254" } })).body.error).toMatch(/private/);
    expect((await call(env, "POST", "/api/sites", { body: { url: "example.com", email: "nope" } })).status).toBe(400);
    for (let i = 0; i < ADD_PER_IP_PER_DAY; i++) await addSite(env);
    const over = await call(env, "POST", "/api/sites", { body: { url: "example.com" }, now: new Date(T0 * 1000) });
    expect(over.body.error).toMatch(/enough sites/);
  });

  it("stops at the site limit", async () => {
    const env = makeEnv({ MAX_SITES: "1" });
    await addSite(env);
    const r = await call(env, "POST", "/api/sites", { body: { url: "example.org" }, ip: "8.8.8.8" });
    expect(r.body.error).toMatch(/as many sites/);
  });

  it("deletes only with the key", async () => {
    const env = makeEnv();
    const s = await addSite(env);
    expect((await call(env, "DELETE", `/api/sites/${s.id}`, { key: "nope" })).status).toBe(403);
    expect((await call(env, "DELETE", `/api/sites/${s.id}`, { key: s.key })).status).toBe(200);
    expect((await call(env, "GET", `/api/sites/${s.id}`)).status).toBe(404);
  });
});

describe("checker", () => {
  it("opens an incident after two failures, emails, and closes it when the site is back", async () => {
    const mails: any[] = [];
    const env = makeEnv({ BREVO_API_KEY: "k", MAIL_FROM: "bot@example.com" });
    const s = await addSite(env, { email: "me@example.com" });
    expect(s.email_state).toBe("on");
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      mails.push(JSON.parse(String(init.body)));
      return new Response("{}", { status: 201 });
    });

    expect(await runChecks(env, T0 + 300, down)).toEqual({ sites: 1, down: 1, alerts: 0 });
    expect(await runChecks(env, T0 + 600, down)).toEqual({ sites: 1, down: 1, alerts: 1 });
    expect(mails[0].subject).toBe("example.com is down.");
    expect(mails[0].htmlContent).toContain(`https://uptime.test/#s/${s.id}`);
    await runChecks(env, T0 + 900, down);
    expect(mails).toHaveLength(1);

    let page = (await call(env, "GET", `/api/sites/${s.id}`, { now: new Date((T0 + 900) * 1000) })).body;
    expect(page.state).toBe("down");
    expect(page.down_since).toBe(T0 + 300);
    expect(page.incidents).toEqual([{ start: T0 + 300, end: null, cause: "HTTP 503" }]);

    await runChecks(env, T0 + 1500, ok);
    expect(mails[1].subject).toBe("example.com is back up.");
    expect(mails[1].textContent).toContain("about 20 min");
    page = (await call(env, "GET", `/api/sites/${s.id}`, { now: new Date((T0 + 1500) * 1000) })).body;
    expect(page.state).toBe("up");
    expect(page.incidents[0].end).toBe(T0 + 1500);
    expect(page.checks).toHaveLength(5);
    expect(page.uptime_24h).toBe(40);
  });

  it("drops old history", async () => {
    const env = makeEnv();
    const s = await addSite(env);
    const store = new Store(env.DB);
    await store.cleanUp(T0 + 32 * 86400);
    expect(await store.checksSince(s.id, 0)).toEqual([]);
  });
});
