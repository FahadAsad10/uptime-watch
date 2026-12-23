import json

import pytest

from uptime_watch import handler, probe


def call(method, path, body=None, key=None, ip="1.2.3.4"):
    headers = {"authorization": f"Bearer {key}"} if key else {}
    event = {
        "requestContext": {"http": {"method": method, "sourceIp": ip}},
        "rawPath": path,
        "headers": headers,
        "body": json.dumps(body) if body is not None else None,
    }
    res = handler.lambda_handler(event, None)
    return res["statusCode"], json.loads(res["body"])


@pytest.fixture
def site_is_up(monkeypatch):
    monkeypatch.setattr(probe, "check", lambda url: probe.Result(True, 200, 87))


def test_add_view_delete(aws, site_is_up):
    status, s = call(
        "POST",
        "/api/sites",
        {"url": "forno-rossi.example", "name": "Forno Rossi", "email": "me@example.com"},
    )
    assert status == 201 and s["first_check"]["ok"] and s["email_state"] == "pending"

    status, page = call("GET", f"/api/sites/{s['id']}")
    assert status == 200
    assert page["name"] == "Forno Rossi" and page["url"] == "https://forno-rossi.example"
    assert page["state"] == "up" and page["uptime_24h"] == 100.0 and page["uptime_30d"] == 100.0
    assert len(page["days"]) == 30 and len(page["checks"]) == 1
    assert page["owner"] is False and "email" not in page  # public page hides the email

    assert call("GET", f"/api/sites/{s['id']}", key=s["key"])[1]["email"] == "me@example.com"
    assert call("DELETE", f"/api/sites/{s['id']}", key="nope")[0] == 403
    assert call("DELETE", f"/api/sites/{s['id']}", key=s["key"])[0] == 200
    assert call("GET", f"/api/sites/{s['id']}")[0] == 404


def test_refuses_private_targets(aws, monkeypatch):
    monkeypatch.setattr(
        probe,
        "check",
        lambda url: probe.Result(False, None, 1, "metadata.example points at a private address"),
    )
    status, err = call("POST", "/api/sites", {"url": "http://metadata.example"})
    assert status == 400 and "private" in err["error"]


def test_bad_input_and_spam_guard(aws, site_is_up):
    assert call("POST", "/api/sites", {"url": "ftp://x.example"})[0] == 400
    assert call("POST", "/api/sites", {"url": "x.example", "email": "nope"})[0] == 400
    for i in range(5):
        assert call("POST", "/api/sites", {"url": f"s{i}.example"})[0] == 201
    status, err = call("POST", "/api/sites", {"url": "six.example"})
    assert status == 400 and "today" in err["error"]


def test_global_cap(aws, site_is_up, monkeypatch):
    monkeypatch.setattr(handler, "MAX_SITES", 1)
    assert call("POST", "/api/sites", {"url": "one.example"})[0] == 201
    status, err = call("POST", "/api/sites", {"url": "two.example"}, ip="5.6.7.8")
    assert status == 400 and "as many sites" in err["error"]
