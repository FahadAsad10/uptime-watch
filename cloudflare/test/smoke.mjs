// End-to-end check in the real Workers runtime: starts `wrangler dev` with a local D1,
// then drives the API, the page and the cron handler over HTTP.
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const port = 8790 + Math.floor(Math.random() * 100);
const base = `http://127.0.0.1:${port}`;
const dev = spawn("npx", ["wrangler", "dev", "--port", String(port), "--ip", "127.0.0.1", "--test-scheduled", "--persist-to", mkdtempSync(join(tmpdir(), "smoke-"))], {
  env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
  stdio: ["ignore", "pipe", "pipe"],
  detached: true,
});
const stop = () => {
  try {
    process.kill(-dev.pid, "SIGTERM");
  } catch {}
};
setTimeout(() => {
  console.error(`smoke test timed out\n${log}`);
  stop();
  process.exit(1);
}, 150_000).unref();
let log = "";
dev.stdout.on("data", (d) => (log += d));
dev.stderr.on("data", (d) => (log += d));

async function waitUp() {
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`${base}/api/sites/nothing1`)).status === 404) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`wrangler dev did not start:\n${log}`);
}

async function api(method, path, body, key) {
  const res = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}

try {
  await waitUp();
  const page = await (await fetch(`${base}/`)).text();
  assert.match(page, /data-mode="live"/, "page should run in live mode");

  // The site may or may not be reachable from wherever this runs; the flow is what is checked.
  const site = await api("POST", "/api/sites", { url: "https://example.com", name: "Example" });
  assert.equal(site.status, 201, JSON.stringify(site.body));
  assert.equal((await api("POST", "/api/sites", { url: "http://10.0.0.1" })).status, 400);
  await new Promise((r) => setTimeout(r, 1100)); // checks are stored per second
  assert.equal((await fetch(`${base}/__scheduled?cron=*/5+*+*+*+*&time=${Date.now()}`)).status, 200);
  await new Promise((r) => setTimeout(r, 3000));
  assert.match(log, /check run/);
  const status = await api("GET", `/api/sites/${site.body.id}`, null, site.body.key);
  assert.equal(status.body.owner, true);
  assert.equal(status.body.checks.length, 2, "first check plus one cron run");
  console.log("smoke test passed", JSON.stringify(status.body.checks.map((c) => c.ok)));
} catch (err) {
  console.error(log.split("\n").filter((l) => !/^\s+at /.test(l)).slice(-40).join("\n"));
  throw err;
} finally {
  stop();
}
