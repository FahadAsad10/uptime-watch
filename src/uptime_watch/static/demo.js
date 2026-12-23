// Stand-in for the real API on the demo copy. The three sites are made up and their history is
// generated from a fixed seed, so it looks the same every time. Nothing is really checked.
(function () {
  const KEY = "uptime-demo-db";
  const now = () => Math.floor(Date.now() / 1000);
  const rid = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => "abcdefghijkmnpqrstuvwxyz23456789"[b % 32]).join("");
  function rng(seed) { return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296); }

  function history(seed, baseMs, outages) {
    // outages: [startSecondsAgo, minutes, cause]
    const r = rng(seed), t1 = now() - (now() % 300), checks = [], days = {};
    for (let t = t1 - 30 * 86400; t <= t1; t += 300) {
      const out = outages.find(([ago, min]) => t >= t1 - ago && t < t1 - ago + min * 60);
      const ok = !out;
      const hour = new Date(t * 1000).getUTCHours();
      const ms = Math.round(baseMs * (1 + 0.25 * Math.sin(hour / 3.8)) + r() * baseMs * 0.35 + (r() < 0.02 ? baseMs * 2 : 0));
      const day = new Date(t * 1000).toISOString().slice(0, 10);
      days[day] = days[day] || { checks: 0, fails: 0 };
      days[day].checks++; if (!ok) days[day].fails++;
      if (t >= t1 - 86400) checks.push({ t, ok, ms: ok ? ms : 0 });
    }
    const incidents = outages.map(([ago, min, cause]) => ({ start: t1 - ago, end: t1 - ago + min * 60 > t1 ? null : t1 - ago + min * 60, cause })).sort((a, b) => b.start - a.start);
    return { checks, days, incidents };
  }
  function seed() {
    const mk = (name, url, s, ms, outages) => { const h = history(s, ms, outages), last = h.checks[h.checks.length - 1], open = h.incidents.find((i) => !i.end);
      return { id: rid(8), key: null, name, url, ...h, state: open ? "down" : "up", down_since: open ? open.start : null, last_check: last.t, last_ms: last.ms, last_error: open ? open.cause : "" }; };
    const sites = [
      mk("Forno Rossi", "https://forno-rossi.example", 7, 240, [[3 * 86400 + 4 * 3600, 40, "Timed out"], [17 * 86400, 10, "HTTP 502"]]),
      mk("Studio dentistico Bianchi", "https://dentista-bianchi.example", 11, 610, [[9 * 86400 + 7200, 95, "Certificate error"]]),
      mk("Pizzeria da Mario, bookings", "https://pizzeria-mario.example/prenota", 23, 380, [[25 * 60, 120, "HTTP 503"], [6 * 86400, 15, "HTTP 500"]]),
    ];
    const db = {}; sites.forEach((x) => (db[x.id] = x)); return db;
  }
  const load = () => { let db = JSON.parse(localStorage.getItem(KEY) || "null"); if (!db) { db = seed(); save(db); } return db; };
  const save = (db) => localStorage.setItem(KEY, JSON.stringify(db));
  window.DemoSites = () => Object.values(load()).map((s) => ({ id: s.id, name: s.name, url: s.url, state: s.state }));

  window.DemoApi = async function (method, path, body, key) {
    await new Promise((r) => setTimeout(r, 120));
    const db = load(), ok = (status, data) => ({ status, data }), fail = (status, error) => ({ status, data: { error } });
    if (method === "POST" && path === "/api/sites") {
      let url = String(body.url || "").trim();
      if (!url) return fail(400, "Type the address of the website");
      if (!url.includes("://")) url = "https://" + url;
      if (!/^https?:\/\/[^/\s]+\.[^/\s]+/.test(url)) return fail(400, "That doesn't look like a website address");
      const t = now(), id = rid(8), k = rid(20), ms = 200 + Math.round(Math.random() * 300);
      db[id] = { id, key: k, name: (body.name || "").trim() || url.split("//")[1].split("/")[0], url, checks: [{ t, ok: true, ms }],
        days: { [new Date().toISOString().slice(0, 10)]: { checks: 1, fails: 0 } }, incidents: [], state: "up", down_since: null, last_check: t, last_ms: ms, last_error: "", email: body.email || null };
      save(db);
      return ok(201, { id, key: k, email_state: body.email ? "demo" : "none", first_check: { ok: true, ms, code: 200, error: "" } });
    }
    const m = path.match(/^\/api\/sites\/([\w-]+)$/), s = m && db[m[1]];
    if (!s) return fail(404, "Nothing is being watched here");
    if (method === "DELETE") { if (!s.key || key !== s.key) return fail(403, "That link doesn't match this site"); delete db[s.id]; save(db); return ok(200, { deleted: true }); }
    const t = now(), days = [];
    for (let i = 29; i >= 0; i--) {
      const d = new Date((t - i * 86400) * 1000).toISOString().slice(0, 10), x = s.days[d];
      days.push({ day: d, checks: x ? x.checks : 0, fails: x ? x.fails : 0, uptime: x && x.checks ? Math.round(10000 * (x.checks - x.fails) / x.checks) / 100 : null });
    }
    const tot = days.reduce((a, d) => a + d.checks, 0), fl = days.reduce((a, d) => a + d.fails, 0);
    const c24 = s.checks.filter((c) => c.t >= t - 86400);
    const owner = !!s.key && key === s.key;
    return ok(200, { id: s.id, name: s.name, url: s.url, state: s.state, down_since: s.down_since, last_check: s.last_check, last_ms: s.last_ms, last_error: s.last_error,
      uptime_24h: c24.length ? Math.round(10000 * c24.filter((c) => c.ok).length / c24.length) / 100 : null,
      uptime_30d: tot ? Math.round(10000 * (tot - fl) / tot) / 100 : null, checks: c24, days, incidents: s.incidents, owner,
      ...(owner ? { email: s.email, email_state: s.email ? "demo" : "none" } : {}) });
  };
})();
