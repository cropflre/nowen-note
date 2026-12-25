import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { PPT_LAYOUTS, PPT_THEMES, createSlide, serializePptDeckJson } from "@/office";
import PptDocumentEditor from "@/components/PptDocumentEditor";
import type { Note } from "@/types";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock("@/lib/toast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock("@/lib/api", () => ({
  api: {
    attachments: {
      upload: vi.fn(),
    },
  },
  getBaseUrl: () => "/api",
}));

function setControlValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto =
    el instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

function makePptNote(overrides: Partial<Note> = {}): Note {
  return {
    id: "ppt-note-1",
    userId: "u1",
    notebookId: "nb1",
    workspaceId: null,
    title: "测试演示文稿",
    content: "{}",
    contentText: "",
    contentFormat: "ppt-json",
    noteType: "ppt",
    isPinned: 0,
    isFavorite: 0,
    isLocked: 0,
    isArchived: 0,
    isTrashed: 0,
    trashedAt: null,
    version: 1,
    sortOrder: 0,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

describe("PptDocumentEditor 无障碍幻灯片编辑器", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    localStorage.clear();
    await i18n.changeLanguage("zh-CN");
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("localizes editor, outline, layouts, themes, and full-screen presentation in all five languages without changing document content", async () => {
    const onUpdate = vi.fn();
    const onLocalUpdate = vi.fn();
    const editor = React.createRef<React.ComponentRef<typeof PptDocumentEditor>>();
    const slide = createSlide("title-body", { title: "真实中文原稿", bullets: ["内容不应改变"], notes: "原始备注" });
    const note = makePptNote({
      title: "真实演示文稿",
      content: serializePptDeckJson({ version: 1, aspectRatio: "16:9", theme: "classic-light", slides: [slide] }),
    });
    await act(async () => root.render(<PptDocumentEditor note={note} ref={editor} onUpdate={onUpdate} onLocalUpdate={onLocalUpdate} editable />));
    const initialSnapshot = editor.current?.getSnapshot?.();
    expect(initialSnapshot).toBeDefined();
    for (const locale of ["zh-CN", "zh-TW", "en", "ja", "ko"]) {
      await act(async () => { await i18n.changeLanguage(locale); });
      const t = i18n.getFixedT(locale);
      const label = (key: string) => t(`pptEditor.${key}`);
      for (const key of ["toolbar", "documentTitle", "chooseTheme", "chooseLayout", "slideList", "slideTitle"]) {
        expect(host.querySelector(`[aria-label="${label(key)}"]`), key).not.toBeNull();
      }
      expect(host.querySelector<HTMLInputElement>(`input[aria-label="${label("documentTitle")}"]`)?.value).toBe(note.title);
      expect(host.querySelector<HTMLInputElement>(`input[aria-label="${label("slideTitle")}"]`)?.value).toBe(slide.title);
      const themes = host.querySelector<HTMLSelectElement>(`[aria-label="${label("chooseTheme")}"]`)!;
      for (const theme of Object.values(PPT_THEMES)) {
        expect([...themes.options].find(o => o.value === theme.id)?.textContent).toBe(label(`themes.${theme.id}`));
      }
      const layouts = host.querySelector<HTMLSelectElement>(`[aria-label="${label("chooseLayout")}"]`)!;
      for (const layout of PPT_LAYOUTS) {
        expect([...layouts.options].find(o => o.value === layout.id)?.textContent).toBe(label(`layouts.${layout.id}`));
      }
      const click = async (key: string) => {
        const b = [...host.querySelectorAll("button")].find(x => x.textContent?.trim() === label(key))!;
        expect(b, key).toBeTruthy();
        await act(async () => b.click());
      };
      await click("outlineGenerate");
      expect(host.querySelector<HTMLTextAreaElement>(`[aria-label="${label("pasteOutline")}"]`)?.placeholder).toBe(label("outlinePlaceholder"));
      await act(async () => host.querySelector<HTMLButtonElement>(`[aria-label="${label("closeOutline")}"]`)!.click());
      await click("speakerNotes");
      expect(host.querySelector<HTMLTextAreaElement>("#ppt-speaker-notes")?.value).toBe(slide.notes);
      await click("speakerNotes");
      await click("present");
      expect(document.querySelector(`[aria-label="${label("fullscreen")}"]`)?.textContent).toContain(slide.title);
      expect(document.querySelector(`[aria-label="${label("presentControls")}"]`)?.textContent).toContain(label("next"));
      await act(async () => document.querySelector<HTMLButtonElement>(`[aria-label="${label("exitAria")}"]`)!.click());
      expect(editor.current?.getSnapshot?.()).toEqual(initialSnapshot);
    }
    expect(onUpdate).not.toHaveBeenCalled();
    expect(onLocalUpdate).not.toHaveBeenCalled();
  });

  it("DCC-004: a stale PPT refresh preserves a pending title edit", async () => {
    const onUpdate = vi.fn();
    const onLocalUpdate = vi.fn();
    const editor = React.createRef<React.ComponentRef<typeof PptDocumentEditor>>();
    const initialNote = makePptNote();
    const render = (note: Note) => (
      <PptDocumentEditor ref={editor} note={note} onUpdate={onUpdate} onLocalUpdate={onLocalUpdate} editable />
    );
    await act(async () => root.render(render(initialNote)));
    const title = host.querySelector<HTMLInputElement>('input[aria-label="PPT 演示文稿名称"]')!;
    await act(async () => setControlValue(title, "本机新标题"));
    expect(onLocalUpdate).toHaveBeenCalledWith(expect.objectContaining({ title: "本机新标题" }));

    await act(async () => root.render(render({ ...initialNote, title: "服务端旧标题" })));
    expect(title.value).toBe("本机新标题");
    await act(async () => editor.current?.flushSave());
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ title: "本机新标题", _noteId: initialNote.id }));
  });

  describe("与其他设备、关闭编辑器的配合", () => {
    const deckOf = (...titles: string[]) => serializePptDeckJson({
      version: 1, aspectRatio: "16:9", theme: "classic-light",
      slides: titles.map((title, index) => ({ ...createSlide("title-body", { title, bullets: [] }), id: `slide-${index + 1}` })),
    });
    const slideTitle = () => host.querySelector<HTMLInputElement>('input[aria-label="幻灯片标题"]')!;
    const slideList = () => [...host.querySelectorAll('[role="option"]')].map((option) => option.textContent);
    const lastSaved = (onUpdate: ReturnType<typeof vi.fn>) => {
      const payload = onUpdate.mock.calls.at(-1)![0];
      return JSON.parse(payload.content).slides.map((slide: { title: string }) => slide.title);
    };

    it("DCC-004: slides changed on another device are shown and survive the next local edit", async () => {
      const onUpdate = vi.fn();
      const editor = React.createRef<React.ComponentRef<typeof PptDocumentEditor>>();
      const note = makePptNote({ content: deckOf("开场", "正文"), version: 3 });
      const render = (current: Note) => <PptDocumentEditor ref={editor} note={current} onUpdate={onUpdate} editable />;
      await act(async () => root.render(render(note)));
      await act(async () => host.querySelectorAll<HTMLElement>('[role="option"]')[1].click());

      await act(async () => root.render(render({ ...note, content: deckOf("开场", "正文", "另一台设备加的一页"), version: 4 })));
      expect(slideList()).toHaveLength(3);
      expect(slideTitle().value).toBe("正文");

      await act(async () => setControlValue(slideTitle(), "正文改过"));
      await act(async () => editor.current?.flushSave());
      expect(lastSaved(onUpdate)).toEqual(["开场", "正文改过", "另一台设备加的一页"]);
    });

    it("DCC-004: a late echo of an earlier deck save does not undo newer typing", async () => {
      const onUpdate = vi.fn();
      const editor = React.createRef<React.ComponentRef<typeof PptDocumentEditor>>();
      const note = makePptNote({ content: deckOf("开场"), version: 3 });
      const render = (current: Note) => <PptDocumentEditor ref={editor} note={current} onUpdate={onUpdate} editable />;
      await act(async () => root.render(render(note)));
      await act(async () => setControlValue(slideTitle(), "开场一"));
      await act(async () => editor.current?.flushSave());
      const first = onUpdate.mock.calls[0][0];
      expect(first._saveGeneration).toBeGreaterThan(0);

      await act(async () => setControlValue(slideTitle(), "开场一二"));
      await act(async () => editor.current?.acknowledgeSave?.({
        noteId: note.id, version: 4, content: first.content, saveGeneration: first._saveGeneration, preserveLocalEditor: true,
      }));
      await act(async () => root.render(render({ ...note, content: first.content, version: 4 })));
      expect(slideTitle().value).toBe("开场一二");
      await act(async () => editor.current?.flushSave());
      expect(lastSaved(onUpdate)).toEqual(["开场一二"]);
    });

    it("DCC-002: closing the deck editor right after typing still hands over the last words", async () => {
      const onUpdate = vi.fn();
      await act(async () => root.render(<PptDocumentEditor note={makePptNote({ content: deckOf("开场") })} onUpdate={onUpdate} editable />));
      await act(async () => setControlValue(slideTitle(), "刚打完就关"));
      expect(onUpdate).not.toHaveBeenCalled();
      await act(async () => root.render(<div />));
      expect(onUpdate).toHaveBeenCalledTimes(1);
      expect(lastSaved(onUpdate)).toEqual(["刚打完就关"]);
    });

    it("只读时切换高对比只改显示，不改演示文稿", async () => {
      const onUpdate = vi.fn();
      const editor = React.createRef<React.ComponentRef<typeof PptDocumentEditor>>();
      const note = makePptNote({ content: deckOf("开场") });
      await act(async () => root.render(<PptDocumentEditor ref={editor} note={note} onUpdate={onUpdate} editable={false} />));
      const contrast = [...host.querySelectorAll("button")].find((button) => button.textContent?.includes("无障碍"))!;
      await act(async () => contrast.click());
      await act(async () => editor.current?.flushSave());
      expect(onUpdate).not.toHaveBeenCalled();
      expect(editor.current?.getSnapshot?.()?.content).toBe(note.content);
      expect(host.querySelector('[data-ppt-theme="high-contrast"]')).toBeTruthy();
    });

    it("两份演示文稿并排时，F5 只放映正在编辑的那一份", async () => {
      await act(async () => root.render(<>
        <PptDocumentEditor note={makePptNote({ id: "left", content: deckOf("左边") })} onUpdate={vi.fn()} editable />
        <PptDocumentEditor note={makePptNote({ id: "right", content: deckOf("右边") })} onUpdate={vi.fn()} editable />
      </>));
      const overlays = () => [...document.querySelectorAll('[aria-label="PPT 全屏放映模式"]')].map((overlay) => overlay.textContent);
      const press = (key: string) => act(async () => {
        (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      });
      host.querySelectorAll<HTMLInputElement>('input[aria-label="幻灯片标题"]')[1].focus();
      await press("F5");
      expect(overlays()).toHaveLength(1);
      expect(overlays()[0]).toContain("右边");
      await press("Escape");
      expect(overlays()).toHaveLength(0);
      (document.activeElement as HTMLElement | null)?.blur();
      await press("F5");
      expect(overlays()).toHaveLength(1);
      expect(overlays()[0]).toContain("左边");
    });

    it("分屏时光标在另一栏的正文里，F5 不会放映旁边的演示文稿", async () => {
      await act(async () => root.render(<>
        <textarea aria-label="另一栏正文" />
        <PptDocumentEditor note={makePptNote({ content: deckOf("右边") })} onUpdate={vi.fn()} editable />
      </>));
      host.querySelector<HTMLTextAreaElement>("textarea[aria-label='另一栏正文']")!.focus();
      const event = new KeyboardEvent("keydown", { key: "F5", bubbles: true, cancelable: true });
      await act(async () => { document.activeElement!.dispatchEvent(event); });
      expect(document.querySelector('[aria-label="PPT 全屏放映模式"]')).toBeNull();
      expect(event.defaultPrevented).toBe(false);
    });
  });

  it("支持默认双页初始化、新增/切换版式、大纲生成与全屏放映键盘翻页", async () => {
    const onUpdate = vi.fn();
    const onHeadingsChange = vi.fn();

    await act(async () => {
      root.render(
        <PptDocumentEditor
          note={makePptNote()}
          onUpdate={onUpdate}
          onHeadingsChange={onHeadingsChange}
          editable
        />,
      );
    });

    // 默认初始化为 2 页幻灯片，且大纲同步回调收到 2 项
    expect(host.querySelectorAll('[role="option"]').length).toBe(2);
    expect(onHeadingsChange).toHaveBeenCalled();

    // 点击新建页 → 变为 3 页
    const addBtn = Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
      b.textContent?.includes("新建页"),
    );
    expect(addBtn).toBeTruthy();
    await act(async () => addBtn!.click());
    expect(host.querySelectorAll('[role="option"]').length).toBe(3);

    // 切换当前页版式为「引用金句」
    const layoutSelect = host.querySelector<HTMLSelectElement>('select[aria-label="选择当前页版式"]');
    expect(layoutSelect).toBeTruthy();
    await act(async () => setControlValue(layoutSelect!, "quote"));
    expect(host.querySelector('[data-ppt-layout="quote"]')).toBeTruthy();

    // 开启无障碍高对比模式
    const contrastBtn = Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
      b.textContent?.includes("无障碍"),
    );
    expect(contrastBtn).toBeTruthy();
    await act(async () => contrastBtn!.click());
    expect(host.querySelector('.ppt-editor-root[data-high-contrast="true"]')).toBeTruthy();
    expect(host.querySelector('[data-ppt-theme="high-contrast"]')).toBeTruthy();

    // 进入全屏放映并用方向键翻页、Esc 退出
    const presentBtn = Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent?.trim() === "放映",
    );
    expect(presentBtn).toBeTruthy();
    await act(async () => presentBtn!.click());

    const overlay = document.body.querySelector('[aria-label="PPT 全屏放映模式"]');
    expect(overlay).toBeTruthy();
    expect(overlay!.textContent).toContain("2 / 3");

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    });
    expect(overlay!.textContent).toContain("3 / 3");

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(document.body.querySelector('[aria-label="PPT 全屏放映模式"]')).toBeNull();
  });
});
