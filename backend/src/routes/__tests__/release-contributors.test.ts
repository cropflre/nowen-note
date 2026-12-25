import assert from "node:assert/strict";
import test from "node:test";
import {
  getContributorsPayload,
  parseGitHubContributorsPayload,
  resetContributorsCacheForTest,
} from "../releases.js";

test("parseGitHubContributorsPayload filters bots, web-flow, anonymous and untrusted URLs", () => {
  const parsed = parseGitHubContributorsPayload([
    {
      login: "cropflre",
      type: "User",
      avatar_url: "https://avatars.githubusercontent.com/u/21305704?v=4",
      html_url: "https://github.com/cropflre",
      contributions: 6678,
    },
    {
      login: "github-actions[bot]",
      type: "Bot",
      avatar_url: "https://avatars.githubusercontent.com/in/15368?v=4",
      html_url: "https://github.com/apps/github-actions",
      contributions: 103,
    },
    {
      login: "web-flow",
      type: "User",
      avatar_url: "https://avatars.githubusercontent.com/u/19864447?v=4",
      html_url: "https://github.com/web-flow",
      contributions: 1,
    },
    {
      login: "dependabot[bot]",
      type: "User",
      avatar_url: "https://avatars.githubusercontent.com/u/49699333?v=4",
      html_url: "https://github.com/dependabot%5Bbot%5D",
      contributions: 2,
    },
    {
      name: "root",
      type: "Anonymous",
      contributions: 6,
    },
    {
      login: "evil-user",
      type: "User",
      avatar_url: "https://evil.example/a.png",
      html_url: "https://evil.example/evil-user",
      contributions: 99,
    },
    {
      login: "StarEllis",
      type: "User",
      avatar_url: "https://avatars.githubusercontent.com/u/20092149?v=4",
      html_url: "https://github.com/StarEllis",
      contributions: 13,
    },
    {
      login: "starellis",
      type: "User",
      avatar_url: "https://avatars.githubusercontent.com/u/20092149?v=4",
      html_url: "https://github.com/StarEllis",
      contributions: 13,
    },
    {
      login: "no-avatar-user",
      type: "User",
      avatar_url: "http://evil.example/avatar.png",
      html_url: "https://github.com/no-avatar-user",
      contributions: 2,
    },
  ]);

  assert.deepEqual(parsed, [
    {
      login: "cropflre",
      avatarUrl: "https://avatars.githubusercontent.com/u/21305704?v=4",
      htmlUrl: "https://github.com/cropflre",
      contributions: 6678,
    },
    {
      login: "StarEllis",
      avatarUrl: "https://avatars.githubusercontent.com/u/20092149?v=4",
      htmlUrl: "https://github.com/StarEllis",
      contributions: 13,
    },
    {
      login: "no-avatar-user",
      avatarUrl: "",
      htmlUrl: "https://github.com/no-avatar-user",
      contributions: 2,
    },
  ]);
});

test("getContributorsPayload caches results, supports ETag 304 and stale-while-error", async () => {
  resetContributorsCacheForTest();
  let calls = 0;
  let seenIfNoneMatch: string | null = null;
  let now = 1_000_000;

  const sample = [
    {
      login: "cropflre",
      type: "User",
      avatar_url: "https://avatars.githubusercontent.com/u/21305704?v=4",
      html_url: "https://github.com/cropflre",
      contributions: 6678,
    },
    {
      login: "jibwf",
      type: "User",
      avatar_url: "https://avatars.githubusercontent.com/u/65640470?v=4",
      html_url: "https://github.com/jibwf",
      contributions: 14,
    },
  ];

  const first = await getContributorsPayload({
    now: () => now,
    fetchImpl: async () => {
      calls += 1;
      return new Response(JSON.stringify(sample), {
        status: 200,
        headers: { etag: 'W/"contrib-1"' },
      });
    },
  });
  assert.equal(first.available, true);
  if (!first.available) return;
  assert.equal(first.contributors.length, 2);
  assert.equal(calls, 1);

  // Within cache TTL -> does not refetch
  const cached = await getContributorsPayload({
    now: () => now + 10_000,
    fetchImpl: async () => {
      calls += 1;
      throw new Error("should not call fetch while cached");
    },
  });
  assert.deepEqual(cached, first);
  assert.equal(calls, 1);

  // After TTL expires -> sends If-None-Match and reuses cached payload on 304
  now += 2 * 60 * 60_000;
  const notModified = await getContributorsPayload({
    now: () => now,
    fetchImpl: async (_url, init) => {
      calls += 1;
      const headers = (init?.headers ?? {}) as Record<string, string>;
      seenIfNoneMatch = headers["If-None-Match"] ?? null;
      return new Response(null, { status: 304 });
    },
  });
  assert.equal(seenIfNoneMatch, 'W/"contrib-1"');
  assert.deepEqual(notModified, first);
  assert.equal(calls, 2);

  // After TTL expires again and GitHub fails -> stale-while-error returns last success
  now += 2 * 60 * 60_000;
  const stale = await getContributorsPayload({
    now: () => now,
    fetchImpl: async () => {
      calls += 1;
      throw new Error("network unreachable");
    },
  });
  assert.deepEqual(stale, first);
  assert.equal(calls, 3);
});

test("getContributorsPayload returns available:false on cold network failure", async () => {
  resetContributorsCacheForTest();
  const result = await getContributorsPayload({
    now: () => 2_000_000,
    fetchImpl: async () => {
      throw new Error("offline");
    },
  });
  assert.equal(result.available, false);
  if (result.available) return;
  assert.match(result.reason, /offline/);
  resetContributorsCacheForTest();
});
