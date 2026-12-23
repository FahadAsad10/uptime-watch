import { type Env, router } from "../src/index";
import { FakeD1, asD1 } from "./d1";

export function makeEnv(extra: Partial<Env> = {}): Env {
  return { DB: asD1(new FakeD1()), ASSETS: {} as Fetcher, ...extra };
}

export async function call(env: Env, method: string, path: string, opts: { body?: unknown; key?: string; ip?: string; now?: Date } = {}) {
  const headers: Record<string, string> = { "content-type": "application/json", "cf-connecting-ip": opts.ip ?? "1.2.3.4" };
  if (opts.key) headers.authorization = `Bearer ${opts.key}`;
  const req = new Request(`https://uptime.test${path}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const res = await router.handle(req, env, opts.now ?? new Date());
  if (!res) throw new Error(`no route for ${method} ${path}`);
  return { status: res.status, body: (await res.json()) as any };
}
