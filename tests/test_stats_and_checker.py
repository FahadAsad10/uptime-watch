from uptime_watch import checker, probe, stats, store

T0 = 1_800_000_000  # a fixed moment, so the tests don't depend on today


def test_one_failure_is_a_blip_two_is_an_outage():
    s, k, e = stats.next_state("up", 0, ok=False)
    assert (s, k, e) == ("up", 1, None)
    s, k, e = stats.next_state(s, k, ok=False)
    assert (s, k, e) == ("down", 2, "down")
    s, k, e = stats.next_state(s, k, ok=False)
    assert e is None and s == "down"
    assert stats.next_state(s, k, ok=True) == ("up", 0, "up")


def test_uptime_and_daily():
    checks = [{"t": T0 + i * 300, "ok": i != 3} for i in range(10)]
    assert stats.uptime(checks, T0) == 90.0
    assert stats.uptime([], T0) is None
    days = stats.daily(checks, 3, T0 + 3000)
    assert len(days) == 3 and days[-1]["fails"] + days[-2]["fails"] == 1


def test_duration_text():
    assert stats.duration_text(30) == "1 min"
    assert stats.duration_text(3600 * 2 + 600) == "2 h 10 min"


def sent():
    from moto.backends import get_backend

    return get_backend("ses")["123456789012"]["eu-south-1"].sent_messages


def test_outage_emails_once_down_and_once_up(aws):
    import boto3

    boto3.client("sesv2").create_email_identity(EmailIdentity="owner@example.com")
    site_id, _ = store.add_site("https://forno-rossi.example", "Forno Rossi", "owner@example.com")
    plan = iter([True, False, False, False, True])

    def fake(_url):
        ok = next(plan)
        return probe.Result(ok, 200 if ok else 503, 120, "" if ok else "HTTP 503")

    for i in range(5):
        checker.run(now=T0 + i * 300, check=fake)

    msgs = sent()
    subjects = [m.subject for m in msgs]
    assert subjects == ["Forno Rossi is down.", "Forno Rossi is back up."]
    assert "about 15 min" in msgs[1].body or "15 min" in str(msgs[1].body)

    inc = store.incidents(site_id)
    assert inc == [{"start": T0 + 300, "end": T0 + 4 * 300, "cause": "HTTP 503"}]
    site = store.get_site(site_id)
    assert site["state"] == "up" and "down_since" not in site
    days = store.days_since(site_id, "2000-01-01")
    assert sum(d["checks"] for d in days.values()) == 5
    assert sum(d["fails"] for d in days.values()) == 3


def test_checks_run_in_parallel_and_survive_a_deleted_site(aws):
    a, _ = store.add_site("https://a.example", "A", None)
    b, _ = store.add_site("https://b.example", "B", None)

    def fake(url):
        if url == "https://a.example":
            store.delete_site(a)  # owner deletes it mid-run
        return probe.Result(True, 200, 50)

    assert checker.run(now=T0, check=fake)["sites"] == 2
    assert store.get_site(a) is None
    assert store.get_site(b)["state"] == "up"
