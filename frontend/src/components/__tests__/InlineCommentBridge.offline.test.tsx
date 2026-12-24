// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Note, ShareComment } from "@/types";
import i18n from "@/i18n";

const mocks = vi.hoisted(() => ({ getNote: vi.fn(), getNoteComments: vi.fn(), error: vi.fn() }));
vi.mock("@/lib/api", () => ({ api: { getNote: mocks.getNote, getNoteComments: mocks.getNoteComments } }));
vi.mock("@/lib/mobileLocalMode", () => ({ isMobileLocalMode: () => false }));
vi.mock("@/lib/toast", () => ({ toast: { error: mocks.error, success: vi.fn(), warning: vi.fn() } }));

import { api } from "@/lib/api";
import { openInlineCommentPanel } from "@/lib/inlineCommentEvents";
import InlineCommentBridge from "../InlineCommentBridge";

let root: Root;
let host: HTMLDivElement;
const comment = { id: "c1", noteId: "first", userId: "u", displayName: "作者", content: "第一篇的批注", parentId: null, isResolved: 0,
  anchorData: null, createdAt: "2026-12-24T00:00:00Z", updatedAt: "2026-12-24T00:00:00Z" } as unknown as ShareComment;

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  await i18n.changeLanguage("zh-CN");
  localStorage.clear();
  mocks.error.mockReset();
  mocks.getNote.mockReset().mockImplementation(async (id: string) => ({ id, title: id, content: "正文", contentText: "正文", contentFormat: "markdown", permission: "write" }) as Note);
  mocks.getNoteComments.mockReset().mockRejectedValue(new TypeError("Failed to fetch"));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => { root.render(<InlineCommentBridge />); });
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
});

it("断网打开笔记不为没打开的批注面板弹错误，打开面板后才提示", async () => {
  await act(async () => { await api.getNote("first"); });
  expect(mocks.getNoteComments).toHaveBeenCalledWith("first");
  expect(mocks.error).not.toHaveBeenCalled();

  await act(async () => { openInlineCommentPanel({ noteId: "first" }); });
  expect(mocks.error).toHaveBeenCalledWith("Failed to fetch");
});

it("换到读不出批注的笔记时，面板里不留上一篇的批注", async () => {
  mocks.getNoteComments.mockResolvedValue([comment]);
  await act(async () => { openInlineCommentPanel({ noteId: "first" }); });
  expect(document.body.textContent).toContain("第一篇的批注");

  mocks.getNoteComments.mockRejectedValue(new TypeError("Failed to fetch"));
  await act(async () => { await api.getNote("second"); });
  expect(document.body.textContent).not.toContain("第一篇的批注");
  expect(mocks.error).toHaveBeenCalledTimes(1);
});
