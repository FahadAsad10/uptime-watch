"""Uptime numbers and incidents from a list of checks. No AWS."""

from __future__ import annotations

from datetime import UTC, datetime

FAILS_TO_ALERT = 2  # one failed check can be a blip; two in a row (10 minutes) is an outage


def uptime(checks: list[dict], since: int) -> float | None:
    window = [c for c in checks if c["t"] >= since]
    if not window:
        return None
    return round(100 * sum(1 for c in window if c["ok"]) / len(window), 2)


def daily(checks: list[dict], days: int, now: int) -> list[dict]:
    """One entry per day (UTC), oldest first: uptime % and how many checks failed."""
    out = []
    today = datetime.fromtimestamp(now, UTC).replace(hour=0, minute=0, second=0, microsecond=0)
    start0 = int(today.timestamp()) - (days - 1) * 86400
    for i in range(days):
        a, b = start0 + i * 86400, start0 + (i + 1) * 86400
        day = [c for c in checks if a <= c["t"] < b]
        fails = sum(1 for c in day if not c["ok"])
        out.append(
            {
                "day": datetime.fromtimestamp(a, UTC).strftime("%Y-%m-%d"),
                "checks": len(day),
                "fails": fails,
                "uptime": round(100 * (len(day) - fails) / len(day), 2) if day else None,
            }
        )
    return out


def next_state(prev_state: str, fails_in_row: int, ok: bool) -> tuple[str, int, str | None]:
    """Returns (new state, new fail streak, event) where event is 'down', 'up' or None."""
    if ok:
        return "up", 0, ("up" if prev_state == "down" else None)
    streak = fails_in_row + 1
    if prev_state != "down" and streak >= FAILS_TO_ALERT:
        return "down", streak, "down"
    return prev_state, streak, None


def duration_text(seconds: int) -> str:
    m = max(1, round(seconds / 60))
    if m < 60:
        return f"{m} min"
    h, m = divmod(m, 60)
    return f"{h} h {m} min" if m else f"{h} h"
