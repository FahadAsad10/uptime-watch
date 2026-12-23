"""Runs every 5 minutes (EventBridge Scheduler). Checks every site in parallel,
records the result, and emails the owner when a site goes down or comes back."""

from __future__ import annotations

import logging
import os
import time
from concurrent.futures import ThreadPoolExecutor

from . import mailer, probe, stats, store

log = logging.getLogger()
log.setLevel(logging.INFO)


def handle(site: dict, result: probe.Result, t: int) -> str | None:
    prev = site.get("state", "new")
    state, streak, event = stats.next_state(prev, int(site.get("streak", 0)), result.ok)
    change: dict = {"state": state, "streak": streak}
    if event == "down":
        # the outage started at the first failed check of the streak (5 minutes per check)
        started = t - (streak - 1) * 300
        change["down_since"] = started
        store.open_incident(site, started, result.error or f"HTTP {result.code}")
    elif event == "up":
        change["clear_down"] = True
        if site.get("down_since"):
            store.close_incident(site, int(site["down_since"]), t)
    store.record(site, t, result.ok, result.ms, result.code, result.error, change)
    if event and site.get("email") and os.environ.get("SENDER"):
        try:
            send_alert(site, event, result, t)
        except Exception:
            log.exception("alert email failed for %s", site["PK"])
    return event


def send_alert(site: dict, event: str, result: probe.Result, t: int) -> None:
    name, url = site["name"], site["url"]
    page = os.environ.get("APP_URL", "") + "#s/" + site["PK"].removeprefix("MON#")
    if event == "down":
        lines = [
            f"{name} is down.",
            f"{url} failed twice in a row: {result.error or 'HTTP ' + str(result.code)}.",
            "I'll email again when it's back.",
        ]
    else:
        took = stats.duration_text(t - int(site.get("down_since") or t))
        lines = [
            f"{name} is back up.",
            f"It was down for about {took}.",
            f"Checked {url}.",
        ]
    mailer.send_alert(site["email"], lines, page)


def run(now: int | None = None, check=probe.check) -> dict:
    t = now or int(time.time())
    sites = store.all_sites()
    with ThreadPoolExecutor(max_workers=16) as pool:
        results = list(pool.map(lambda s: check(s["url"]), sites))
    events = [handle(s, r, t) for s, r in zip(sites, results, strict=True)]
    summary = {
        "sites": len(sites),
        "down": sum(1 for r in results if not r.ok),
        "alerts": sum(1 for e in events if e),
    }
    log.info("check run %s", summary)
    return summary


def lambda_handler(_event, _context):
    return run()
