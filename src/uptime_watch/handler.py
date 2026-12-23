"""HTTP API for Uptime Watch, plus the web page."""

from __future__ import annotations

import logging
import os
import time

from . import mailer, probe, stats, store, web
from .http import Forbidden, Invalid, NotFound, Request, Router, reply

log = logging.getLogger()
log.setLevel(logging.INFO)
route = Router()
SID = r"([\w-]{6,12})"
MAX_SITES = int(os.environ.get("MAX_SITES", "100"))


def lambda_handler(event, _context):
    req = Request(event)
    req.ip = event.get("requestContext", {}).get("http", {}).get("sourceIp", "")
    fn, args = route.find(req)
    if fn:
        try:
            return fn(req, *args)
        except (Invalid, ValueError) as exc:
            return reply(400, {"error": str(exc)})
        except Forbidden:
            return reply(403, {"error": "That link doesn't match this site"})
        except NotFound:
            return reply(404, {"error": "Nothing is being watched here"})
        except Exception:
            log.exception("unhandled error on %s %s", req.method, req.path)
            return reply(500, {"error": "Something broke on our side. Try again in a minute."})
    if req.method == "GET" and not req.path.startswith("/api/"):
        page = web.serve(req.path)
        if page:
            return page
    return reply(404, {"error": "Not found"})


@route("POST", r"/api/sites")
def add(req):
    body = req.json()
    url = probe.clean_url(body.get("url", ""))
    name = " ".join(str(body.get("name") or "").split())[:60] or url.split("//", 1)[1].split("/")[0]
    email = (body.get("email") or "").strip().lower() or None
    if email and not mailer.valid_email(email):
        raise Invalid("That email address doesn't look right")
    if store.count_sites() >= MAX_SITES:
        raise Invalid("This server is watching as many sites as it can. Try again later.")
    # Check it once now, so a typo shows up straight away instead of as an outage.
    first = probe.check(url)
    if first.code is None and first.error and "private" in first.error:
        raise Invalid(first.error)
    store.rate_limit(req.ip)
    site_id, key = store.add_site(url, name, email)
    site = store.get_site(site_id)
    store.record(
        site,
        int(time.time()),
        first.ok,
        first.ms,
        first.code,
        first.error,
        {"state": "up" if first.ok else "new", "streak": 0 if first.ok else 1},
    )
    email_state = mailer.ask_to_verify(email) if email else "none"
    return reply(
        201,
        {
            "id": site_id,
            "key": key,
            "email_state": email_state,
            "first_check": {
                "ok": first.ok,
                "ms": first.ms,
                "code": first.code,
                "error": first.error,
            },
        },
    )


@route("GET", rf"/api/sites/{SID}")
def status(req, site_id):
    site = store.get_site(site_id)
    if not site:
        raise NotFound
    now = int(time.time())
    day_rows = store.days_since(site_id, store.day_of(now - 29 * 86400))
    days = []
    for d in stats.daily([], 30, now):
        got = day_rows.get(d["day"])
        if got and got["checks"]:
            d.update(
                checks=got["checks"],
                fails=got["fails"],
                uptime=round(100 * (got["checks"] - got["fails"]) / got["checks"], 2),
            )
        days.append(d)
    checks = store.checks_since(site_id, now - 86400)
    total = sum(d["checks"] for d in days)
    fails = sum(d["fails"] for d in days)
    owner = store.key_ok(site, req.key())
    out = {
        "id": site_id,
        "name": site["name"],
        "url": site["url"],
        "state": site.get("state", "new"),
        "down_since": int(site["down_since"]) if site.get("down_since") else None,
        "last_check": int(site.get("last_check", 0)) or None,
        "last_ms": int(site.get("last_ms", 0)),
        "last_error": site.get("last_err", ""),
        "uptime_24h": stats.uptime(checks, now - 86400),
        "uptime_30d": round(100 * (total - fails) / total, 2) if total else None,
        "checks": [{"t": c["t"], "ok": c["ok"], "ms": c["ms"]} for c in checks],
        "days": days,
        "incidents": store.incidents(site_id),
        "owner": owner,
    }
    if owner:
        email = site.get("email")
        out["email"] = email
        out["email_state"] = mailer.email_status(email) if email else "none"
    return reply(200, out, cache="no-store")


@route("DELETE", rf"/api/sites/{SID}")
def remove(req, site_id):
    site = store.get_site(site_id)
    if not site:
        raise NotFound
    if not store.key_ok(site, req.key()):
        raise Forbidden
    store.delete_site(site_id)
    return reply(200, {"deleted": True})
