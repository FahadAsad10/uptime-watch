"""One HTTP check, with a guard so nobody can point it at private networks.

The checker runs inside AWS. Without the guard, someone could add
http://169.254.169.254/ (the instance metadata address) or a 10.x address and use
the checker to poke at things that aren't on the public internet (SSRF).
"""

from __future__ import annotations

import http.client
import ipaddress
import socket
import ssl
import time
from dataclasses import dataclass
from urllib.parse import urljoin, urlsplit

TIMEOUT = 8
MAX_REDIRECTS = 4
USER_AGENT = "UptimeWatch/1.0 (+https://github.com/FahadAsad10/uptime-watch)"


class Refused(ValueError):
    """The URL is not something we'll check."""


@dataclass
class Result:
    ok: bool
    code: int | None
    ms: int
    error: str = ""


def clean_url(raw: str) -> str:
    url = (raw or "").strip()
    if not url:
        raise Refused("Type the address of the website")
    if "://" not in url:
        url = "https://" + url
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https"):
        raise Refused("Only http and https addresses")
    if not parts.hostname or "." not in parts.hostname:
        raise Refused("That doesn't look like a website address")
    if parts.port not in (None, 80, 443):
        raise Refused("Only the normal web ports (80 and 443)")
    if parts.username or parts.password:
        raise Refused("No passwords in the address, please")
    if len(url) > 300:
        raise Refused("That address is too long")
    return url


def public_ip(host: str, port: int) -> str:
    """Resolve the host and refuse if any address is private, loopback, link-local etc."""
    try:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise Refused(f"Can't find {host}") from exc
    addrs = {info[4][0] for info in infos}
    for a in addrs:
        ip = ipaddress.ip_address(a)
        if not ip.is_global or ip.is_multicast:
            raise Refused(f"{host} points at a private address")
    # Lambda has no IPv6 route out by default, so prefer an IPv4 address.
    v4 = [a for a in addrs if ":" not in a]
    return min(v4) if v4 else min(addrs)


def _one(url: str) -> tuple[int, str | None]:
    parts = urlsplit(url)
    port = parts.port or (443 if parts.scheme == "https" else 80)
    ip = public_ip(parts.hostname, port)
    path = (parts.path or "/") + (f"?{parts.query}" if parts.query else "")
    # Connect to the IP we just checked (so DNS can't change in between), but send the real
    # host name for TLS (SNI and certificate check) and the Host header.
    if parts.scheme == "https":
        ctx = ssl.create_default_context()
        raw = socket.create_connection((ip, port), timeout=TIMEOUT)
        sock = ctx.wrap_socket(raw, server_hostname=parts.hostname)
        conn = http.client.HTTPSConnection(parts.hostname, port, timeout=TIMEOUT, context=ctx)
        conn.sock = sock
    else:
        conn = http.client.HTTPConnection(ip, port, timeout=TIMEOUT)
    try:
        conn.request(
            "GET",
            path,
            headers={"Host": parts.netloc, "User-Agent": USER_AGENT, "Accept": "*/*"},
        )
        res = conn.getresponse()
        res.read(64 * 1024)  # don't download a whole video
        return res.status, res.getheader("location")
    finally:
        conn.close()


def check(url: str) -> Result:
    start = time.perf_counter()
    try:
        for _ in range(MAX_REDIRECTS + 1):
            code, location = _one(url)
            if code in (301, 302, 303, 307, 308) and location:
                url = clean_url(urljoin(url, location))
                continue
            break
        ms = int((time.perf_counter() - start) * 1000)
        ok = 200 <= code < 400
        return Result(ok, code, ms, "" if ok else f"HTTP {code}")
    except Refused as exc:
        return Result(False, None, int((time.perf_counter() - start) * 1000), str(exc))
    except ssl.SSLCertVerificationError:
        return Result(False, None, int((time.perf_counter() - start) * 1000), "Certificate error")
    except TimeoutError:
        return Result(False, None, int((time.perf_counter() - start) * 1000), "Timed out")
    except (OSError, http.client.HTTPException) as exc:
        msg = type(exc).__name__.replace("Error", " error").strip()
        return Result(False, None, int((time.perf_counter() - start) * 1000), msg)
