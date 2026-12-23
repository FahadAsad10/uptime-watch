import { describe, expect, it } from "vitest";
import { check, cleanUrl } from "../src/probe";
import { durationText, lastDays, nextState, uptime } from "../src/stats";

describe("cleanUrl", () => {
  it("adds https and keeps normal addresses", () => {
    expect(cleanUrl("example.com")).toBe("https://example.com");
    expect(cleanUrl("http://example.com/health?x=1")).toBe("http://example.com/health?x=1");
  });
  it.each([
    ["", /Type the address/],
    ["ftp://example.com", /http and https/],
    ["https://intranet", /doesn't look like/],
    ["https://example.com:8080", /normal web ports/],
    ["https://user:pw@example.com", /passwords/],
    ["http://169.254.169.254/latest", /private/],
    ["http://10.0.0.1", /private/],
    ["http://192.168.1.1", /private/],
    ["http://127.0.0.1", /private/],
    ["http://printer.local", /private/],
    [`https://example.com/${"a".repeat(300)}`, /too long/],
  ])("refuses %s", (url, msg) => expect(() => cleanUrl(url)).toThrow(msg));
});

describe("check", () => {
  const fake = (status: number) => (async () => new Response("x", { status })) as unknown as typeof fetch;
  it("counts 2xx and 3xx as up", async () => {
    expect(await check("https://a.test", fake(200))).toMatchObject({ ok: true, code: 200, error: "" });
    expect(await check("https://a.test", fake(503))).toMatchObject({ ok: false, code: 503, error: "HTTP 503" });
  });
  it("names timeouts and connection errors", async () => {
    const timeout = (async () => {
      throw Object.assign(new Error("t"), { name: "TimeoutError" });
    }) as unknown as typeof fetch;
    expect((await check("https://a.test", timeout)).error).toBe("Timed out");
    const refused = (async () => {
      throw new TypeError("connect failed");
    }) as unknown as typeof fetch;
    expect((await check("https://a.test", refused)).error).toBe("Connection error");
  });
});

describe("stats", () => {
  it("needs two failures in a row to call it down", () => {
    expect(nextState("up", 0, false)).toEqual(["up", 1, null]);
    expect(nextState("up", 1, false)).toEqual(["down", 2, "down"]);
    expect(nextState("down", 2, false)).toEqual(["down", 3, null]);
    expect(nextState("down", 3, true)).toEqual(["up", 0, "up"]);
    expect(nextState("new", 0, true)).toEqual(["up", 0, null]);
  });
  it("works out uptime, days and durations", () => {
    expect(uptime([{ t: 10, ok: true, ms: 1 }, { t: 20, ok: false, ms: 1 }], 0)).toBe(50);
    expect(uptime([], 0)).toBeNull();
    expect(lastDays(3, Date.UTC(2027, 0, 10, 12) / 1000)).toEqual(["2027-01-08", "2027-01-09", "2027-01-10"]);
    expect(durationText(30)).toBe("1 min");
    expect(durationText(3600)).toBe("1 h");
    expect(durationText(5400)).toBe("1 h 30 min");
  });
});
