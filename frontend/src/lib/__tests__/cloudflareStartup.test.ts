import { afterEach, expect, it, vi } from "vitest";
import { api } from "../api";
import { pluginApi } from "../pluginApi";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it("DCC-006: Cloudflare shares concurrent startup reads only within one session", async () => {
  vi.stubEnv("VITE_NOWEN_CLOUDFLARE", "1");
  const transport = vi.fn(async (_url: string, init: RequestInit) =>
    Response.json({ id: new Headers(init.headers).get("Authorization") }));
  vi.stubGlobal("fetch", transport);
  localStorage.setItem("nowen-token", "alice");
  const first = [api.getMe(), api.getMe(), pluginApi.features(), pluginApi.features()];
  localStorage.setItem("nowen-token", "bob");
  const second = [api.getMe(), api.getMe(), pluginApi.features(), pluginApi.features()];
  expect(await Promise.all(first)).toEqual(Array(4).fill({ id: "Bearer alice" }));
  expect(await Promise.all(second)).toEqual(Array(4).fill({ id: "Bearer bob" }));
  expect(transport).toHaveBeenCalledTimes(4);
  await Promise.all([api.getMe(), pluginApi.features()]);
  expect(transport).toHaveBeenCalledTimes(6);
});

it("releases failed Cloudflare startup reads for the next attempt", async () => {
  vi.stubEnv("VITE_NOWEN_CLOUDFLARE", "1");
  const transport = vi.fn().mockResolvedValueOnce(Response.json({}, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ editorActions: false }));
  vi.stubGlobal("fetch", transport);
  const results = await Promise.allSettled([pluginApi.features(), pluginApi.features()]);
  expect(results.map(r => r.status)).toEqual(["rejected", "rejected"]);
  await expect(pluginApi.features()).resolves.toEqual({ editorActions: false });
  expect(transport).toHaveBeenCalledTimes(2);
});
