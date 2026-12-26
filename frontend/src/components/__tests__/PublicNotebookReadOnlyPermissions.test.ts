import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { canWriteNote } from "../../lib/notePermissions";

const editorPaneSource = readFileSync(path.resolve(__dirname, "../EditorPane.tsx"), "utf8");
const splitViewSource = readFileSync(path.resolve(__dirname, "../EditorSplitView.tsx"), "utf8");
const publicViewSource = readFileSync(path.resolve(__dirname, "../PublicNotebookView.tsx"), "utf8");
const publicRendererSource = readFileSync(path.resolve(__dirname, "../PublicKnowledgeResourceRenderer.tsx"), "utf8");
const tiptapSource = readFileSync(path.resolve(__dirname, "../TiptapEditor.tsx"), "utf8");

describe("shared note read-only permissions", () => {
  it("only grants write access to explicit write/manage permissions", () => {
    expect(canWriteNote(undefined)).toBe(true);
    expect(canWriteNote({ permission: undefined } as any)).toBe(true);
    expect(canWriteNote({ permission: "manage" } as any)).toBe(true);
    expect(canWriteNote({ permission: "write" } as any)).toBe(true);
    expect(canWriteNote({ permission: "comment" } as any)).toBe(false);
    expect(canWriteNote({ permission: "read" } as any)).toBe(false);
  });

  it("gates every main editor mode with the active note permission", () => {
    expect(editorPaneSource).toContain('import { canWriteNote } from "@/lib/notePermissions";');
    expect(editorPaneSource).toContain("const canEditActiveNote = canWriteNote(activeNote);");
    // PPT 和 Word 编辑器用到时才下载，名字在 load 里。
    const editors = Array.from(
      editorPaneSource.matchAll(/<(PlainTextEditor|MarkdownEditor|TiptapEditor|LoadOnDemand<NoteEditorProps)\b[\s\S]*?\/>/g),
      ([props, tag]) => [props, /load=\{load(\w+)\}/.exec(props)?.[1] ?? tag],
    );
    expect(editors.map(([, name]) => name)).toEqual([
      "PlainTextEditor",
      "MarkdownEditor",
      "PptDocumentEditor",
      "WordDocumentEditor",
      "MarkdownEditor",
      "TiptapEditor",
    ]);
    // 主编辑器统一走 editorEditable；PPT 编辑器仍内联同一权限门禁
    expect(editorPaneSource).toContain(
      "const editorEditable = canEditActiveNote && !effectiveLocked && !modeSwitching;",
    );
    for (const [props, name] of editors) {
      expect(props, name).toMatch(/editable=\{(editorEditable|canEditActiveNote && !effectiveLocked && !modeSwitching)\}/);
    }
  });

  it("keeps the split editor read-only and ignores stale update callbacks", () => {
    expect(splitViewSource).toContain('import { canWriteNote } from "@/lib/notePermissions";');
    expect(splitViewSource).toContain(
      "const editable = !!note && canWriteNote(note) && note.id === noteId && !readOnly && !viewOnly && state.activeNote?.id !== noteId && !closed && !loadingState.pendingNoteId;",
    );
    expect(splitViewSource).toContain("const closed = tabMeta ? tabMeta.isLocked || tabMeta.isTrashed : note?.isLocked || note?.isTrashed;");
    // 实际效果见 EditorSplitView.autosaveEcho.test.tsx。
    expect(splitViewSource).toMatch(/savesRef\.current && [^;]*canWriteNote\(noteRef\.current\)\) await handleUpdate\(data\);/);
  });

  it("uses a chrome-free Tiptap presentation mode on public pages", () => {
    expect(publicViewSource).toContain('<PublicKnowledgeResourceRenderer resource={activeResource} />');
    expect(publicRendererSource).toContain("presentationMode");
    expect(publicRendererSource).toContain("editable={false}");
    expect(tiptapSource).toContain("presentationMode?: boolean;");
    expect(tiptapSource).toContain('presentationMode && "tiptap-presentation-mode"');
    expect(tiptapSource).toContain("{!presentationMode && (");
    expect(tiptapSource).toContain("editor && !presentationMode");
  });

  it("does not bind format painter DOM listeners for an unmounted read-only guest editor", () => {
    // 只在格式刷激活时绑定；未挂载的编辑器读取 view.dom 会抛错，由 try/catch 兜底后直接返回
    const painter = readFileSync(path.resolve(__dirname, "../tiptap/useFormatPainter.ts"), "utf8");
    expect(tiptapSource).toContain("useFormatPainter(");
    expect(painter).toContain(
      "if (!formatPainterArmed || !editor || !editable || isGuest || editor.isDestroyed) return;",
    );
    expect(painter).toMatch(/try \{\s*editorDom = editor\.view\.dom;\s*\} catch \{\s*return;\s*\}/);
    expect(painter).toContain(
      'editorDom.removeEventListener("pointerdown", handlePointerDown);',
    );
  });

  it("registers underline only once", () => {
    const extensions = readFileSync(path.resolve(__dirname, "../tiptap/editorExtensions.ts"), "utf8");
    expect(extensions).toContain("underline: false,");
    expect(extensions).toMatch(/^\s*Underline,$/m);
  });

  it("does not request comments when the publication is read-only with comments disabled", () => {
    expect(publicViewSource).toContain(
      "info.allowComment || info.permission !== \"read\"",
    );
    expect(publicViewSource).toMatch(/const nextComments = canComment\s+\? await notebookPublicationApi\.getComments\([^;]+\s+: \[\];/);
  });
});
