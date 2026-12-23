"""DynamoDB.

PK            SK            what
MON#<id>      META          the site, owner key hash, current state (GSI1PK=ACTIVE lists all sites)
MON#<id>      C#<epoch>     one check: ok, ms, code (kept 31 days)
MON#<id>      D#<day>       per-day counters: checks, fails (kept 100 days)
MON#<id>      I#<epoch>     an incident: start, end, cause (kept 100 days)
RATE#<ip>#<day> new         spam guard for adding sites
"""

from __future__ import annotations

import hashlib
import hmac
import os
import secrets
import time
from datetime import UTC, datetime

import boto3
from boto3.dynamodb.conditions import Key
from botocore.exceptions import ClientError

from .http import Invalid

ADD_PER_IP_PER_DAY = 5


def table():
    return boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])


def _hash(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()


def key_ok(meta: dict, key: str | None) -> bool:
    return bool(key) and hmac.compare_digest(meta["key_hash"], _hash(key))


def day_of(t: int) -> str:
    return datetime.fromtimestamp(t, UTC).strftime("%Y-%m-%d")


def rate_limit(ip: str) -> None:
    if not ip:
        return
    who = hashlib.sha256(f"{os.environ['TABLE_NAME']}:{ip}".encode()).hexdigest()[:20]
    try:
        table().update_item(
            Key={"PK": f"RATE#{who}#{day_of(int(time.time()))}", "SK": "new"},
            UpdateExpression="ADD n :one SET expires_at = :x",
            ConditionExpression="attribute_not_exists(n) OR n < :max",
            ExpressionAttributeValues={
                ":one": 1,
                ":max": ADD_PER_IP_PER_DAY,
                ":x": int(time.time()) + 2 * 86400,
            },
        )
    except ClientError as err:
        if err.response["Error"]["Code"] == "ConditionalCheckFailedException":
            raise Invalid("That's enough sites from one place for today") from err
        raise


def count_sites() -> int:
    res = table().query(
        IndexName="GSI1",
        KeyConditionExpression=Key("GSI1PK").eq("ACTIVE"),
        Select="COUNT",
    )
    return res["Count"]


def add_site(url: str, name: str, email: str | None) -> tuple[str, str]:
    site_id = secrets.token_urlsafe(6)
    key = secrets.token_urlsafe(20)
    item = {
        "PK": f"MON#{site_id}",
        "SK": "META",
        "url": url,
        "name": name,
        "key_hash": _hash(key),
        "state": "new",
        "streak": 0,
        "created": int(time.time()),
        "GSI1PK": "ACTIVE",
        "GSI1SK": site_id,
    }
    if email:
        item["email"] = email
    table().put_item(Item=item, ConditionExpression="attribute_not_exists(PK)")
    return site_id, key


def get_site(site_id: str) -> dict | None:
    return table().get_item(Key={"PK": f"MON#{site_id}", "SK": "META"}).get("Item")


def all_sites() -> list[dict]:
    rows, kwargs = [], {}
    while True:
        res = table().query(
            IndexName="GSI1",
            KeyConditionExpression=Key("GSI1PK").eq("ACTIVE"),
            **kwargs,
        )
        rows += res["Items"]
        if "LastEvaluatedKey" not in res:
            return rows
        kwargs["ExclusiveStartKey"] = res["LastEvaluatedKey"]


def record(site: dict, t: int, ok: bool, ms: int, code: int | None, error: str, state: dict):
    """Save one check, bump the day's counters and update the site's current state."""
    pk = site["PK"]
    t_ = table()
    t_.put_item(
        Item={
            "PK": pk,
            "SK": f"C#{t}",
            "ok": ok,
            "ms": ms,
            "code": code or 0,
            "err": error,
            "expires_at": t + 31 * 86400,
        }
    )
    t_.update_item(
        Key={"PK": pk, "SK": f"D#{day_of(t)}"},
        UpdateExpression="ADD checks :one, fails :f SET expires_at = :x",
        ExpressionAttributeValues={
            ":one": 1,
            ":f": 0 if ok else 1,
            ":x": t + 100 * 86400,
        },
    )
    sets = "SET #s = :s, streak = :k, last_check = :t, last_ms = :ms, last_code = :c, last_err = :e"
    vals = {
        ":s": state["state"],
        ":k": state["streak"],
        ":t": t,
        ":ms": ms,
        ":c": code or 0,
        ":e": error,
    }
    if state.get("down_since") is not None:
        sets += ", down_since = :d"
        vals[":d"] = state["down_since"]
    expr = sets + (" REMOVE down_since" if state.get("clear_down") else "")
    try:
        t_.update_item(
            Key={"PK": pk, "SK": "META"},
            UpdateExpression=expr,
            ConditionExpression="attribute_exists(PK)",
            ExpressionAttributeNames={"#s": "state"},
            ExpressionAttributeValues=vals,
        )
    except ClientError as err:
        if err.response["Error"]["Code"] != "ConditionalCheckFailedException":
            raise  # else: the site was deleted while we were checking it


def open_incident(site: dict, t: int, cause: str) -> None:
    table().put_item(
        Item={
            "PK": site["PK"],
            "SK": f"I#{t}",
            "start": t,
            "cause": cause,
            "expires_at": t + 100 * 86400,
        }
    )


def close_incident(site: dict, started: int, t: int) -> None:
    table().update_item(
        Key={"PK": site["PK"], "SK": f"I#{started}"},
        UpdateExpression="SET #e = :t",
        ExpressionAttributeNames={"#e": "end"},
        ExpressionAttributeValues={":t": t},
    )


def _range(site_id: str, prefix: str, since_sk: str) -> list[dict]:
    rows, kwargs = [], {}
    while True:
        res = table().query(
            KeyConditionExpression=Key("PK").eq(f"MON#{site_id}")
            & Key("SK").between(since_sk, prefix + "~"),
            **kwargs,
        )
        rows += res["Items"]
        if "LastEvaluatedKey" not in res:
            return rows
        kwargs["ExclusiveStartKey"] = res["LastEvaluatedKey"]


def checks_since(site_id: str, since: int) -> list[dict]:
    rows = _range(site_id, "C#", f"C#{since}")
    return [
        {
            "t": int(r["SK"][2:]),
            "ok": bool(r["ok"]),
            "ms": int(r["ms"]),
            "code": int(r["code"]),
        }
        for r in rows
    ]


def days_since(site_id: str, since_day: str) -> dict[str, dict]:
    rows = _range(site_id, "D#", f"D#{since_day}")
    return {r["SK"][2:]: {"checks": int(r["checks"]), "fails": int(r["fails"])} for r in rows}


def incidents(site_id: str, limit: int = 10) -> list[dict]:
    res = table().query(
        KeyConditionExpression=Key("PK").eq(f"MON#{site_id}") & Key("SK").begins_with("I#"),
        ScanIndexForward=False,
        Limit=limit,
    )
    return [
        {
            "start": int(r["start"]),
            "end": int(r["end"]) if r.get("end") else None,
            "cause": r.get("cause", ""),
        }
        for r in res["Items"]
    ]


def delete_site(site_id: str) -> None:
    t = table()
    kwargs = {}
    with t.batch_writer(overwrite_by_pkeys=["PK", "SK"]) as batch:
        while True:
            res = t.query(
                KeyConditionExpression=Key("PK").eq(f"MON#{site_id}"),
                ProjectionExpression="PK, SK",
                **kwargs,
            )
            for r in res["Items"]:
                batch.delete_item(Key={"PK": r["PK"], "SK": r["SK"]})
            if "LastEvaluatedKey" not in res:
                return
            kwargs["ExclusiveStartKey"] = res["LastEvaluatedKey"]
