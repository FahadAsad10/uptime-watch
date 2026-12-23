import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from uptime_watch import probe


@pytest.mark.parametrize(
    "raw, why",
    [
        ("", "Type"),
        ("ftp://example.com", "Only http"),
        ("https://localhost", "doesn't look"),
        ("https://example.com:2222/", "ports"),
        ("https://user:pw@example.com", "passwords"),
    ],
)
def test_clean_url_refuses(raw, why):
    with pytest.raises(probe.Refused, match=why):
        probe.clean_url(raw)


def test_clean_url_adds_https():
    assert probe.clean_url("forno-rossi.it") == "https://forno-rossi.it"


@pytest.mark.parametrize("ip", ["127.0.0.1", "10.1.2.3", "169.254.169.254", "192.168.1.1", "::1"])
def test_private_addresses_are_refused(monkeypatch, ip):
    monkeypatch.setattr(
        probe.socket, "getaddrinfo", lambda *a, **k: [(None, None, None, None, (ip, 80))]
    )
    with pytest.raises(probe.Refused, match="private"):
        probe.public_ip("sneaky.example.com", 80)


def test_check_never_reaches_a_private_address(monkeypatch):
    monkeypatch.setattr(
        probe.socket,
        "getaddrinfo",
        lambda *a, **k: [(None, None, None, None, ("169.254.169.254", 80))],
    )
    r = probe.check("http://metadata.example.com/latest/meta-data/")
    assert not r.ok and r.code is None and "private" in r.error


class Site(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/moved":
            self.send_response(301)
            self.send_header("Location", "/")
            self.end_headers()
            return
        code = 500 if self.path == "/broken" else 200
        self.send_response(code)
        self.end_headers()
        self.wfile.write(b"hello")

    def log_message(self, *a):
        pass


@pytest.fixture
def local_site(monkeypatch):
    srv = ThreadingHTTPServer(("127.0.0.1", 0), Site)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    port = srv.server_address[1]
    # let the checker reach this one test server (it refuses loopback otherwise),
    # and pretend it's on port 80 so clean_url accepts redirects to it
    monkeypatch.setattr(probe, "public_ip", lambda host, p: "127.0.0.1")
    real = probe.socket.create_connection
    monkeypatch.setattr(
        probe.http.client.HTTPConnection,
        "connect",
        lambda self: setattr(self, "sock", real(("127.0.0.1", port), timeout=5)),
    )
    yield "http://shop.example.com"
    srv.shutdown()


def test_check_up_down_and_redirect(local_site):
    up = probe.check(local_site + "/")
    assert up.ok and up.code == 200 and up.ms >= 0
    down = probe.check(local_site + "/broken")
    assert not down.ok and down.code == 500 and down.error == "HTTP 500"
    moved = probe.check(local_site + "/moved")
    assert moved.ok and moved.code == 200


def test_unreachable_host_is_a_failure_not_a_crash(monkeypatch):
    def boom(*a, **k):
        raise OSError("connection refused")

    monkeypatch.setattr(probe, "public_ip", lambda host, p: "203.0.113.9")
    monkeypatch.setattr(probe.http.client.HTTPConnection, "request", boom)
    r = probe.check("http://shop.example.com/")
    assert not r.ok and r.code is None and r.error
