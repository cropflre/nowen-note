// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  actions: {
    updateActiveNote: vi.fn(),
    updateNoteInList: vi.fn(),
    updateNoteTab: vi.fn(),
    refreshNotes: vi.fn(),
    refreshNotebooks: vi.fn(),
  },
  listTree: vi.fn(),
}));

vi.mock("react-i18next", async (importOriginal) => ({
  ...await importOriginal<typeof import("react-i18next")>(),
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => (
      options && "defaultValue" in options ? String(options.defaultValue) : key
    ),
  }),
}));
vi.mock("@/store/AppContext", () => ({
  useApp: () => ({ state: { activeNote: { id: "11111111-1111-4111-8111-111111111111" } } }),
  useAppActions: () => mocks.actions,
}));
vi.mock("@/lib/knowledgeTreeApi", () => ({ knowledgeTreeApi: { list: mocks.listTree } }));

import HtmlAttachmentConvertDialog from "@/components/HtmlAttachmentConvertDialog";
import { api } from "@/lib/api";
import type { FileDetail, Note } from "@/types";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SOURCE_ID = "11111111-1111-4111-8111-111111111111";
const HTML_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const HTML_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const PDF_C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function attachmentParagraph(id: string, name: string) {
  return {
    type: "paragraph",
    content: [{
      type: "text",
      text: `📎 ${name} (1 KB)`,
      marks: [{ type: "link", attrs: { href: `/api/attachments/${id}`, target: "_blank" } }],
    }],
  };
}

function sourceNote(overrides: Record<string, unknown> = {}): Note {
  return {
    id: SOURCE_ID,
    title: "三国法学习笔记",
    notebookId: "nb",
    workspaceId: null,
    contentFormat: "tiptap-json",
    content: JSON.stringify({
      type: "doc",
      content: [
        attachmentParagraph(HTML_A, "0001-国际法的渊源.html"),
        attachmentParagraph(HTML_B, "0002-条约法.htm"),
        attachmentParagraph(PDF_C, "讲义.pdf"),
      ],
    }),
    contentText: "",
    version: 5,
    isLocked: 0,
    permission: "write",
    updatedAt: "2026-12-01 08:00:00",
    ...overrides,
  } as unknown as Note;
}

function treeNode(id: string, overrides: Record<string, unknown>) {
  return {
    id,
    scopeKey: "personal:u1",
    parentId: null,
    resourceType: "notebook",
    resourceId: id,
    title: id,
    access: { capabilities: { canCreate: true } },
    ...overrides,
  };
}

async function waitFor(check: () => boolean) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (check()) return;
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 25)); });
  }
  throw new Error("condition not met");
}

describe("HTML 附件转笔记向导", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    mocks.listTree.mockResolvedValue({
      nodes: [
        treeNode("source-node", { resourceType: "note", resourceId: SOURCE_ID, parentId: "folder-root" }),
        treeNode("folder-root", { title: "三国法" }),
        treeNode("folder-child", { title: "国际公法", parentId: "folder-root" }),
        treeNode("folder-readonly", { title: "只读目录", access: { capabilities: { canCreate: false } } }),
        treeNode("folder-other", { title: "别的空间", scopeKey: "workspace:w2" }),
      ],
    });
    vi.spyOn(api.files, "get").mockImplementation(async (id: string) => ({
      id,
      url: `/api/attachments/${id}`,
      filename: id === HTML_A ? "0001-国际法的渊源.html" : "0002-条约法.htm",
      mimeType: "text/html",
      size: 100,
    }) as unknown as FileDetail);
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const title = String(url).includes(HTML_A) ? "国际法的渊源" : "条约法";
      const html = `<html><head><title>${title}</title></head><body><h1>${title}</h1><p>正文</p></body></html>`;
      return {
        ok: true,
        status: 200,
        headers: new Headers({ "Content-Type": "text/html" }),
        arrayBuffer: async () => new TextEncoder().encode(html).buffer,
      };
    }));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    Object.values(mocks.actions).forEach((fn) => fn.mockReset());
    document.body.innerHTML = "";
  });

  it("列出 HTML 附件，按所选目录与标题提交，完成后刷新知识树和打开的目录笔记", async () => {
    vi.spyOn(api, "getNote").mockResolvedValue(sourceNote());
    const convert = vi.spyOn(api, "convertHtmlAttachmentsToNotes").mockImplementation(async (body) => ({
      source: { id: SOURCE_ID, title: "三国法学习笔记", version: 6, updatedAt: "", contentText: "", contentFormat: "tiptap-json", changed: true },
      created: body.items.map((entry, index) => ({
        attachmentId: entry.attachmentId,
        noteId: `note-${index}`,
        title: entry.title,
        treeNodeId: `tree-${index}`,
        treeParentId: "folder-child",
        replacedLinks: 1,
        version: 1,
        updatedAt: "",
        contentText: "",
        notebookId: null,
        workspaceId: null,
      })),
    }));
    const treeChanged = vi.fn();
    window.addEventListener("nowen:knowledge-tree-changed", treeChanged);

    await act(async () => root.render(<HtmlAttachmentConvertDialog noteId={SOURCE_ID} onClose={vi.fn()} />));
    await waitFor(() => !!host.querySelector(`[data-testid='html-attachment-row-${HTML_A}']`));

    expect(host.querySelector(`[data-testid='html-attachment-row-${PDF_C}']`)).toBeNull();
    const checkboxA = host.querySelector<HTMLInputElement>(`[data-testid='html-attachment-row-${HTML_A}']`)!;
    const checkboxB = host.querySelector<HTMLInputElement>(`[data-testid='html-attachment-row-${HTML_B}']`)!;
    expect(checkboxA.checked && checkboxB.checked).toBe(true);

    const titleInput = host.querySelectorAll<HTMLInputElement>("input[type='text']")[0];
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(titleInput, "0001-国际法的渊源");
      titleInput.dispatchEvent(new Event("input", { bubbles: true }));
    });

    await act(async () => host.querySelector<HTMLInputElement>("input[value='folder']")!.click());
    await waitFor(() => (host.querySelector("select")?.options.length || 0) > 1);
    const select = host.querySelector("select")!;
    expect(Array.from(select.options).map((option) => option.value)).toEqual(["", "folder-root", "folder-child"]);
    await act(async () => {
      select.value = "folder-child";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });

    const submit = Array.from(host.querySelectorAll("button")).find((button) => button.textContent === "htmlAttachmentNotes.convert")!;
    await act(async () => submit.click());
    await waitFor(() => convert.mock.calls.length === 1 && mocks.actions.refreshNotes.mock.calls.length === 1);

    const body = convert.mock.calls[0][0];
    expect(body).toMatchObject({
      sourceNoteId: SOURCE_ID,
      sourceVersion: 5,
      placement: "folder",
      targetParentId: "folder-child",
      replaceMode: "card",
    });
    expect(body.items.map((entry) => [entry.attachmentId, entry.title])).toEqual([
      [HTML_A, "0001-国际法的渊源"],
      [HTML_B, "条约法"],
    ]);
    expect(JSON.parse(body.items[1].content).type).toBe("doc");
    expect(treeChanged).toHaveBeenCalled();
    expect(mocks.actions.updateActiveNote).toHaveBeenCalled();
    expect(host.textContent).toContain("htmlAttachmentNotes.done");
    window.removeEventListener("nowen:knowledge-tree-changed", treeChanged);
  });

  it("只读源笔记只能保留原样；从抽屉进入时只预选该附件；服务端拒绝时显示原因且不刷新", async () => {
    vi.spyOn(api, "getNote").mockResolvedValue(sourceNote({ permission: "read" }));
    const convert = vi.spyOn(api, "convertHtmlAttachmentsToNotes").mockRejectedValue(
      Object.assign(new Error("没有在目标目录创建笔记的权限"), { code: "TARGET_FORBIDDEN", status: 403 }),
    );

    await act(async () => root.render(<HtmlAttachmentConvertDialog noteId={SOURCE_ID} initialAttachmentId={HTML_B} onClose={vi.fn()} />));
    await waitFor(() => !!host.querySelector(`[data-testid='html-attachment-row-${HTML_A}']`));

    expect(host.querySelector<HTMLInputElement>(`[data-testid='html-attachment-row-${HTML_A}']`)!.checked).toBe(false);
    expect(host.querySelector<HTMLInputElement>(`[data-testid='html-attachment-row-${HTML_B}']`)!.checked).toBe(true);
    expect(host.querySelector<HTMLInputElement>("input[value='card']")!.disabled).toBe(true);
    expect(host.querySelector<HTMLInputElement>("input[value='keep']")!.checked).toBe(true);
    expect(host.textContent).toContain("htmlAttachmentNotes.sourceReadOnly");

    const submit = Array.from(host.querySelectorAll("button")).find((button) => button.textContent === "htmlAttachmentNotes.convert")!;
    await act(async () => submit.click());
    await waitFor(() => !!host.querySelector("[role='alert']"));

    expect(convert.mock.calls[0][0]).toMatchObject({ replaceMode: "keep", sourceVersion: undefined, placement: "child" });
    expect(convert.mock.calls[0][0].items.map((entry) => entry.attachmentId)).toEqual([HTML_B]);
    expect(host.querySelector("[role='alert']")!.textContent).toContain("没有在目标目录创建笔记的权限");
    expect(mocks.actions.refreshNotes).not.toHaveBeenCalled();
  });
});
