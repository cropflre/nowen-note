import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { knowledgeTreeApi } from "@/lib/knowledgeTreeApi";
import { rememberUnlockedFolder } from "@/lib/knowledgeTreePassword";
import { KNOWLEDGE_TREE_SORT_STORAGE_KEY } from "@/lib/knowledgeTreeSort";

const token = (payload: object) => `header.${btoa(JSON.stringify(payload))}.signature`;
const node = (id: string, title: string, sortOrder: number) => ({ id, title, sortOrder, parentId: null, nodeType: "note", updatedAt: "", createdAt: "" });
const full = (stamp: string | undefined, ...titles: string[]) => ({
  nodes: titles.map((title, index) => node(title, title, index)), ...(stamp ? { stamp } : {}),
});

let replies: unknown[];
let asked: URL[];

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem("nowen-token", token({ userId: "alice" }));
  asked = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    asked.push(new URL(String(url), "http://localhost"));
    return new Response(JSON.stringify(replies.shift()), { status: 200 });
  });
});
afterEach(() => { vi.restoreAllMocks(); });

const known = () => asked.at(-1)?.searchParams.get("known") ?? null;

it("服务器说没变时沿用手里的目录树，连数组都是同一个", async () => {
  replies = [full("s1", "乙", "甲"), { unchanged: true, stamp: "s1" }, full("s2", "乙", "甲", "丙"), { unchanged: true, stamp: "s2" }];
  const first = await knowledgeTreeApi.list();
  expect(known()).toBeNull();
  const second = await knowledgeTreeApi.list();
  expect(known()).toBe("s1");
  expect(second.nodes).toBe(first.nodes);
  expect((await knowledgeTreeApi.list()).nodes.map((item) => item.title)).toEqual(["乙", "甲", "丙"]);
  expect((await knowledgeTreeApi.list()).nodes).toHaveLength(3);
  expect(known()).toBe("s2");
});

it("只有部分变化时，没变的节点仍是原来的对象，顺序和完整目录树一致", async () => {
  replies = [
    full("s1", "a", "b", "c", "d"),
    { stamp: "s2", keep: [[0, 1, 2], [2, 4, 1]], nodes: [node("b", "改名", 1), node("新", "新", 9), node("尾", "尾", 9)] },
    { unchanged: true, stamp: "s3" },
    { stamp: "s4", keep: [[0, 0, 0]], nodes: [] },
  ];
  const first = await knowledgeTreeApi.list(), second = await knowledgeTreeApi.list();
  expect(second.nodes.map((item) => item.title)).toEqual(["a", "改名", "新", "c", "d", "尾"]);
  expect(second.nodes[0]).toBe(first.nodes[0]);
  expect(second.nodes[3]).toBe(first.nodes[2]);
  // 内容没变但凭据换了：下次要带新的那个。
  expect((await knowledgeTreeApi.list()).nodes).toBe(second.nodes);
  expect((await knowledgeTreeApi.list()).nodes).toEqual([]);
  expect(known()).toBe("s3");
});

it("换了显示顺序不用重新下载，也不会继续用旧顺序", async () => {
  replies = [full("s1", "b", "a"), { unchanged: true, stamp: "s1" }, { unchanged: true, stamp: "s1" }];
  await knowledgeTreeApi.list();
  localStorage.setItem(KNOWLEDGE_TREE_SORT_STORAGE_KEY, "title-asc");
  const sorted = await knowledgeTreeApi.list();
  expect([...sorted.nodes].sort((a, b) => a.sortOrder - b.sortOrder).map((item) => item.title)).toEqual(["a", "b"]);
  expect((await knowledgeTreeApi.list()).nodes).toBe(sorted.nodes);
});

it("DCC-006: 换账号、换空间或解锁目录后不带旧凭据，也读不到上一个人的目录", async () => {
  replies = [full("s1", "甲的笔记"), full("s2", "乙的笔记"), full("s3", "团队笔记"), full(undefined, "解锁后的笔记"), full("s5", "解锁后的笔记")];
  await knowledgeTreeApi.list();
  localStorage.setItem("nowen-token", token({ userId: "bob" }));
  expect((await knowledgeTreeApi.list()).nodes[0].title).toBe("乙的笔记");
  expect(known()).toBeNull();

  localStorage.setItem("nowen-current-workspace", "team");
  expect((await knowledgeTreeApi.list()).nodes[0].title).toBe("团队笔记");
  expect(asked.at(-1)?.searchParams.get("workspaceId")).toBe("team");
  expect(known()).toBeNull();

  rememberUnlockedFolder("notebook:folder", token({ userId: "bob", exp: Date.now() / 1000 + 3600 }));
  await knowledgeTreeApi.list();
  expect(known()).toBeNull();
  // 带解锁信息的那次没有凭据，下一次仍然完整读取。
  await knowledgeTreeApi.list();
  expect(known()).toBeNull();
});

it("手机每次刷新列表都按空间读含回收站的目录：没变化时只问一句，和不含回收站的目录互不影响", async () => {
  replies = [full("d1", "在用", "回收站里"), full("s1", "在用"), { unchanged: true, stamp: "d1" }, { unchanged: true, stamp: "s1" }, full("t1", "团队"), full("d2", "在用")];
  const deleted = await knowledgeTreeApi.listForWorkspace("personal", true), live = await knowledgeTreeApi.listForWorkspace("personal");
  expect(known()).toBeNull();
  expect((await knowledgeTreeApi.listForWorkspace("personal", true)).nodes).toBe(deleted.nodes);
  expect(known()).toBe("d1");
  // 侧栏读当前空间，和按编号读同一个空间是同一份。
  expect((await knowledgeTreeApi.list()).nodes).toBe(live.nodes);
  expect(known()).toBe("s1");
  // 换到别的空间后再回来，不会把那个空间的凭据带过去。
  expect((await knowledgeTreeApi.listForWorkspace("team", true)).nodes[0].title).toBe("团队");
  expect(known()).toBeNull();
  await knowledgeTreeApi.listForWorkspace("personal", true);
  expect(known()).toBeNull();
});

it("共享给我的目录和自己的目录各用各的凭据，旧服务器没有凭据时每次都完整读取", async () => {
  replies = [full("own", "自己的"), full("shared", "共享的"), { unchanged: true, stamp: "own" }, { unchanged: true, stamp: "shared" }];
  const own = await knowledgeTreeApi.list(), shared = await knowledgeTreeApi.listShared();
  expect((await knowledgeTreeApi.list()).nodes).toBe(own.nodes);
  expect(known()).toBe("own");
  expect((await knowledgeTreeApi.listShared()).nodes).toBe(shared.nodes);
  expect(known()).toBe("shared");

  replies = [full(undefined, "旧服务器"), full(undefined, "旧服务器", "新增")];
  await knowledgeTreeApi.list();
  expect((await knowledgeTreeApi.list()).nodes).toHaveLength(2);
  expect(known()).toBeNull();
});
