// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../api.impl";
import { pluginApi } from "../pluginApi";

const fetchMock = vi.fn(async () => Response.json([]));
beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("nowen-token", "first-session");
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

it.each([
  ["profile", api.getMe], ["preferences", api.getUserPreferences],
  ["notebooks", api.getNotebooks], ["tags", api.getTags],
  ["features", pluginApi.features], ["contributions", pluginApi.contributions],
  ["apps", () => pluginApi.apps("web")],
] as const)("shares simultaneous %s reads but fetches again after a turn", async (_, load) => {
  const first = load();
  const second = load();
  await Promise.resolve();
  const later = load();
  await Promise.all([first, second, later]);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it("isolates account, workspace, server and platform changes in the same turn", async () => {
  vi.stubGlobal("Capacitor", { isNativePlatform: () => true, platform: "ios" });
  localStorage.setItem("nowen-server-url", "https://one.example.test");
  const first = pluginApi.features();
  localStorage.setItem("nowen-token", "second-session");
  const second = pluginApi.features();
  localStorage.setItem("nowen-current-workspace", "team");
  const third = pluginApi.features();
  localStorage.setItem("nowen-server-url", "https://two.example.test");
  await Promise.all([first, second, third, pluginApi.features(), pluginApi.apps("web"), pluginApi.apps("desktop"),
    api.getNotebooks("personal"), api.getNotebooks("team")]);
  expect(fetchMock).toHaveBeenCalledTimes(8);
});

it("does not reuse a failed read or combine writes", async () => {
  fetchMock.mockResolvedValueOnce(Response.json({}, { status: 403 }));
  const errors = await Promise.allSettled([pluginApi.features(), pluginApi.features()]);
  expect(errors.map((result) => result.status)).toEqual(["rejected", "rejected"]);
  await pluginApi.features();
  await Promise.all([api.createTag({ name: "one" }), api.createTag({ name: "two" })]);
  expect(fetchMock).toHaveBeenCalledTimes(4);
});
