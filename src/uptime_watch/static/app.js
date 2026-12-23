(function () {
  const LIVE = document.documentElement.dataset.mode === "live";
  const $ = (id) => document.getElementById(id);
  const MINE = "uptime-mine";
  const NS = "http://www.w3.org/2000/svg";
  const C = { accent: "#ec6a3c", sage: "#9fb58c", rose: "#e07a6a", line: "#3a3229", faint: "#857a69", empty: "#2b251e" };
  const read = () => { try { return JSON.parse(localStorage.getItem(MINE)) || {}; } catch { return {}; } };
  const write = (v) => localStorage.setItem(MINE, JSON.stringify(v));
  let timer = null;

  async function api(method, path, body, key) {
    if (!LIVE) {
      const r = await window.DemoApi(method, path, body || {}, key);
      if (r.status >= 400) { const e = new Error(r.data.error); e.status = r.status; throw e; }
      return r.data;
    }
    const res = await fetch(path, { method, headers: { "content-type": "application/json", ...(key ? { authorization: "Bearer " + key } : {}) },
      body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(data.error || "Request failed (" + res.status + ")"); e.status = res.status; throw e; }
    return data;
  }
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const svgEl = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v); return e; };
  const clock = (t) => new Date(t * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const dateTime = (t) => new Date(t * 1000).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const ago = (t) => { const m = Math.round((Date.now() / 1000 - t) / 60); return m < 1 ? "just now" : m < 60 ? m + " min ago" : Math.round(m / 60) + " h ago"; };
  const dur = (s) => { const m = Math.max(1, Math.round(s / 60)); return m < 60 ? m + " min" : Math.floor(m / 60) + " h" + (m % 60 ? " " + (m % 60) + " min" : ""); };
  const pct = (v) => (v == null ? "n/a" : (v === 100 ? "100" : v.toFixed(2)) + "%");

  // tooltip
  const tip = $("tip");
  function showTip(ev, html) { tip.replaceChildren(...html); tip.hidden = false; moveTip(ev); }
  function moveTip(ev) { const x = Math.min(ev.clientX + 14, innerWidth - tip.offsetWidth - 8); tip.style.left = x + "px"; tip.style.top = ev.clientY + 14 + "px"; }
  const hideTip = () => (tip.hidden = true);
  const tipLines = (a, b) => { const s = el("b", null, a); const m = el("span", "m", b); return [s, m]; };

  function daysChart(box, days) {
    const W = 900, H = 120, gap = 3, bw = (W - gap * 29) / 30;
    const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H + 22}`, role: "img", "aria-label": "Uptime per day for the last 30 days" });
    days.forEach((d, i) => {
      const x = i * (bw + gap);
      const h = H - 4;
      const fill = d.uptime == null ? C.empty : d.fails ? C.rose : C.sage;
      const g = svgEl("g");
      g.append(svgEl("rect", { x, y: H - h, width: bw, height: h, rx: 2, fill }));
      const hit = svgEl("rect", { x: x - gap / 2, y: 0, width: bw + gap, height: H, fill: "transparent" });
      const label = new Date(d.day + "T12:00:00Z").toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
      const detail = d.uptime == null ? "no checks yet" : d.fails ? pct(d.uptime) + " up, " + d.fails + " failed of " + d.checks + " checks (about " + dur(d.fails * 300) + " down)" : "100% up, " + d.checks + " checks";
      hit.addEventListener("mouseenter", (e) => showTip(e, tipLines(label, detail)));
      hit.addEventListener("mousemove", moveTip); hit.addEventListener("mouseleave", hideTip);
      g.append(hit); svg.append(g);
    });
    const ax = svgEl("g", { class: "axis" });
    const t1 = svgEl("text", { x: 0, y: H + 16 }); t1.textContent = "30 days ago";
    const t2 = svgEl("text", { x: W, y: H + 16, "text-anchor": "end" }); t2.textContent = "today";
    ax.append(t1, t2); svg.append(ax);
    box.replaceChildren(svg);
  }

  function msChart(box, checks) {
    const W = 900, H = 180, L = 44, B = 22;
    const okc = checks.filter((c) => c.ok);
    if (!okc.length) { box.replaceChildren(el("p", "empty", "No successful checks in the last 24 hours.")); return; }
    const t0 = Math.floor(Date.now() / 1000) - 86400, t1 = t0 + 86400;
    const max = Math.max(...okc.map((c) => c.ms)), top = Math.max(100, Math.ceil(max / 250) * 250);
    const X = (t) => L + ((t - t0) / (t1 - t0)) * (W - L), Y = (v) => H - (v / top) * (H - 8);
    const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H + B}`, role: "img", "aria-label": "Response time in milliseconds over the last 24 hours" });
    const ax = svgEl("g", { class: "axis" });
    for (const v of [0, top / 2, top]) {
      svg.append(svgEl("line", { x1: L, x2: W, y1: Y(v), y2: Y(v), class: "grid-line" }));
      const t = svgEl("text", { x: L - 8, y: Y(v) + 4, "text-anchor": "end" }); t.textContent = v + ""; ax.append(t);
    }
    for (let h = 0; h <= 24; h += 6) {
      const t = svgEl("text", { x: X(t0 + h * 3600), y: H + 16, "text-anchor": h === 0 ? "start" : h === 24 ? "end" : "middle" });
      t.textContent = h === 24 ? "now" : clock(t0 + h * 3600); ax.append(t);
    }
    svg.append(ax);
    // break the line at failed checks
    let d = "", pen = false;
    for (const c of checks) {
      if (!c.ok) { pen = false; continue; }
      d += (pen ? "L" : "M") + X(c.t).toFixed(1) + " " + Y(c.ms).toFixed(1) + " "; pen = true;
    }
    svg.append(svgEl("path", { d, fill: "none", stroke: C.accent, "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }));
    for (const c of checks.filter((c) => !c.ok)) svg.append(svgEl("rect", { x: X(c.t) - 1, y: H - 6, width: 2, height: 6, fill: C.rose }));
    const cross = svgEl("line", { y1: 0, y2: H, stroke: C.faint, "stroke-width": 1, visibility: "hidden" });
    const dot = svgEl("circle", { r: 4, fill: C.accent, stroke: "#1d1915", "stroke-width": 2, visibility: "hidden" });
    const hit = svgEl("rect", { x: L, y: 0, width: W - L, height: H, fill: "transparent" });
    hit.addEventListener("mousemove", (e) => {
      const r = svg.getBoundingClientRect(), t = t0 + ((e.clientX - r.left) / r.width * W - L) / (W - L) * 86400;
      let best = checks[0]; for (const c of checks) if (Math.abs(c.t - t) < Math.abs(best.t - t)) best = c;
      cross.setAttribute("x1", X(best.t)); cross.setAttribute("x2", X(best.t)); cross.setAttribute("visibility", "visible");
      if (best.ok) { dot.setAttribute("cx", X(best.t)); dot.setAttribute("cy", Y(best.ms)); dot.setAttribute("visibility", "visible"); } else dot.setAttribute("visibility", "hidden");
      showTip(e, tipLines(clock(best.t), best.ok ? best.ms + " ms" : "check failed"));
    });
    hit.addEventListener("mouseleave", () => { cross.setAttribute("visibility", "hidden"); dot.setAttribute("visibility", "hidden"); hideTip(); });
    svg.append(cross, dot, hit);
    box.replaceChildren(svg);
  }

  function show(view) { document.querySelectorAll("[data-view]").forEach((s) => (s.hidden = s.dataset.view !== view)); }

  async function home() {
    clearInterval(timer); show("home"); document.title = "Uptime Watch";
    const mine = read();
    const list = LIVE ? Object.entries(mine).map(([id, v]) => ({ id, name: v.name, url: v.url, state: null })) : window.DemoSites();
    const ul = $("sites"); ul.replaceChildren();
    for (const s of list) {
      const li = el("li"), dot = el("span", "dot" + (s.state ? " " + s.state : "")), a = el("a", null, s.name);
      a.href = "#s/" + s.id; li.append(dot, a, el("span", "u", s.url.replace(/^https?:\/\//, ""))); ul.append(li);
    }
    $("noSites").hidden = list.length > 0;
  }

  async function status(id) {
    show("status");
    const key = (read()[id] || {}).key;
    const draw = async () => {
      let s;
      try { s = await api("GET", "/api/sites/" + id, null, key); }
      catch (e) { $("sName").textContent = e.message; clearInterval(timer); return; }
      document.title = (s.state === "down" ? "Down: " : "") + s.name + " · Uptime Watch";
      $("sName").textContent = s.name;
      $("sUrl").textContent = s.url; $("sUrl").href = s.url;
      const st = $("sState"); st.className = "state " + s.state;
      st.replaceChildren(el("span", "dot " + s.state), document.createTextNode(
        s.state === "down" ? "Down since " + clock(s.down_since) : s.state === "up" ? "Up" : "Waiting for checks"));
      $("sChecked").textContent = s.last_check ? "last checked " + ago(s.last_check) + (s.last_error ? " · " + s.last_error : " · answered in " + s.last_ms + " ms") + " · checks every 5 minutes" : "";
      $("u24").textContent = pct(s.uptime_24h); $("u30").textContent = pct(s.uptime_30d);
      const ms = s.checks.filter((c) => c.ok).map((c) => c.ms).sort((a, b) => a - b);
      $("med").textContent = ms.length ? ms[Math.floor(ms.length / 2)] + " ms" : "n/a";
      daysChart($("daysChart"), s.days);
      msChart($("msChart"), s.checks);
      const ul = $("incidents"); ul.replaceChildren();
      if (!s.incidents.length) ul.append(el("li", "empty", "No outages recorded."));
      for (const i of s.incidents) {
        const li = el("li");
        li.append(el("span", "when", dateTime(i.start)),
          i.end ? el("span", null, "Down for " + dur(i.end - i.start)) : el("span", "ongoing", "Still down (" + dur(Date.now() / 1000 - i.start) + " so far)"),
          el("span", "cause", i.cause));
        ul.append(li);
      }
      $("shareUrl").value = location.origin + location.pathname + "#s/" + id;
      $("owner").hidden = !s.owner;
      if (s.owner) {
        $("emailState").textContent = s.email_state === "pending" ? "Alerts go to " + s.email + " once you click the link Amazon Web Services emailed you."
          : s.email_state === "verified" || s.email_state === "on" ? "Alerts go to " + s.email + "."
          : s.email_state === "off" ? "Email isn't set up on this server yet, so no alerts go to " + s.email + "." : s.email_state === "demo" ? "In the demo no email is sent." : "No alert email set.";
      }
    };
    $("delBtn").onclick = async () => {
      if (!window.confirm("Stop watching and delete all history for this site?")) return;
      await api("DELETE", "/api/sites/" + id, null, key);
      const m = read(); delete m[id]; write(m); location.hash = "";
    };
    clearInterval(timer); await draw(); timer = setInterval(() => !document.hidden && draw(), 60000);
  }

  function route() {
    const [view, id] = location.hash.slice(1).split("/");
    hideTip();
    return view === "s" && id ? status(id) : home();
  }

  $("where").textContent = LIVE ? "running on aws" : "demo, sample data";
  $("demoNote").hidden = LIVE;
  $("addForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("addBtn"); btn.disabled = true; $("addMsg").textContent = "Checking it once now...";
    try {
      const body = { url: $("aUrl").value, name: $("aName").value, email: $("aEmail").value };
      const r = await api("POST", "/api/sites", body);
      const m = read(); m[r.id] = { key: r.key, name: body.name || body.url, url: body.url }; write(m);
      location.hash = "s/" + r.id;
      $("addForm").reset(); $("addMsg").textContent = "";
    } catch (err) { $("addMsg").textContent = err.message; $("addMsg").classList.add("bad"); }
    btn.disabled = false;
  });
  document.querySelectorAll("[data-copy]").forEach((b) => b.addEventListener("click", async () => {
    const input = $(b.dataset.copy); input.select();
    try { await navigator.clipboard.writeText(input.value); b.textContent = "Copied"; setTimeout(() => (b.textContent = "Copy"), 1500); } catch { /* selected */ }
  }));
  window.addEventListener("hashchange", route);
  route();
})();
