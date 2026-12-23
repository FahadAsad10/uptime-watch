// One HTTP check. A port of probe.py for the Workers runtime.
//
// The AWS version resolves DNS itself and refuses private addresses, because a Lambda
// could otherwise be pointed at the instance metadata address or a 10.x network (SSRF).
// A Worker's fetch() goes out through Cloudflare's network and can't reach private
// networks, so here we refuse the obvious cases up front (private IP literals, localhost)
// and let the platform handle the rest.
import { invalid } from "./http";

export const TIMEOUT_MS = 8000;
const USER_AGENT = "UptimeWatch/1.0 (+https://github.com/FahadAsad10/uptime-watch)";

export interface Result {
  ok: boolean;
  code: number | null;
  ms: number;
  error: string;
}

function privateV4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19))
  );
}

const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home.arpa"];

export function cleanUrl(raw: unknown): string {
  let url = String(raw ?? "").trim();
  if (!url) throw invalid("Type the address of the website");
  if (!url.includes("://")) url = `https://${url}`;
  if (url.length > 300) throw invalid("That address is too long");
  let parts: URL;
  try {
    parts = new URL(url);
  } catch {
    throw invalid("That doesn't look like a website address");
  }
  if (parts.protocol !== "http:" && parts.protocol !== "https:") throw invalid("Only http and https addresses");
  const host = parts.hostname.toLowerCase();
  if (parts.username || parts.password) throw invalid("No passwords in the address, please");
  if (parts.port && !["80", "443"].includes(parts.port)) throw invalid("Only the normal web ports (80 and 443)");
  if (host.startsWith("[")) throw invalid("Use the site's name, not an IPv6 address");
  if (!host.includes(".")) throw invalid("That doesn't look like a website address");
  if (privateV4(host) || host === "localhost" || BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) {
    throw invalid(`${host} points at a private address`);
  }
  return url;
}

export async function check(url: string, fetcher: typeof fetch = fetch): Promise<Result> {
  const start = Date.now();
  try {
    const res = await fetcher(url, {
      headers: { "user-agent": USER_AGENT, accept: "*/*" },
      redirect: "follow",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await res.body?.cancel(); // don't download a whole video
    const ms = Date.now() - start;
    const ok = res.status >= 200 && res.status < 400;
    return { ok, code: res.status, ms, error: ok ? "" : `HTTP ${res.status}` };
  } catch (err) {
    const ms = Date.now() - start;
    const e = err as Error;
    if (e.name === "TimeoutError" || e.name === "AbortError") return { ok: false, code: null, ms, error: "Timed out" };
    if (/certificate|ssl|tls/i.test(e.message)) return { ok: false, code: null, ms, error: "Certificate error" };
    return { ok: false, code: null, ms, error: "Connection error" };
  }
}
