import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function source(relativeUrl: string) {
  return readFileSync(new URL(relativeUrl, import.meta.url), "utf8");
}

describe("startup chunking contract", () => {
  it("keeps heavy workspace routes behind exact lazy aliases", () => {
    const config = source("../../../vite.config.ts");

    for (const runtime of [
      "LazySharedNoteViewRuntime.tsx",
      "LazyCommandPaletteRuntime.tsx",
      "LazySidebarRuntime.tsx",
      "LazyNavRailRuntime.tsx",
      "LazyNoteListRuntime.tsx",
      "LazyEditorSplitViewRuntime.tsx",
      "LazyNotebookShareJoinViewRuntime.tsx",
    ]) {
      expect(config).toContain(runtime);
    }
  });

  it("loads built-in modules only through the module registry", () => {
    const app = source("../../App.tsx");
    const pages = [...source("../builtinModules.ts").matchAll(/import\("([^"]+)"\)/g)].map((match) => match[1]);
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) expect(app).not.toMatch(new RegExp(`import (?!type )[^;]*"${page}"`));
  });

  it("does not combine first-screen UI with archive and Markdown export vendors", () => {
    const config = source("../../../vite.config.ts");

    expect(config).toContain("'vendor-ui'");
    expect(config).toContain("'vendor-archive'");
    // Tiptap and Markdown dependencies are owned by lazy editor/workspace imports.
    // Manual chunks for these vendors were hoisted into the login entry by Rollup.
    expect(config).not.toContain("'vendor-markdown'");
    expect(config).not.toContain("'vendor-tiptap'");
    expect(config).not.toContain("'vendor-tiptap-emoji'");
    expect(config).not.toContain("'vendor-lib'");
  });

  it("loads the editor body and the split dialog on demand, a failure stays in its own place", () => {
    const runtime = source("../../components/EditorPaneRuntime.tsx");

    expect(runtime).toContain('const loadEditorPane = () => import("./FormatAwareEditorPane")');
    expect(runtime).toContain("load={loadEditorPane}");
    expect(runtime).toContain('lazyDialog(() => import("./NoteSplitDialog"))');
    expect(runtime).not.toContain('import FormatAwareEditorPane from "./FormatAwareEditorPane"');
  });

  it("keeps AI and public sharing implementations outside the login chunk", () => {
    const sharedRuntime = source("../../components/LazySharedNoteViewRuntime.tsx");

    expect(source("../builtinModules.ts")).toContain('import("@/components/AIChatReliabilityShell")');
    expect(sharedRuntime).toContain('React.lazy(() => import("./SharedNoteCommentDisplayRuntime"))');
  });

  it("loads command search only when the palette is open", () => {
    const runtime = source("../../components/common/LazyCommandPaletteRuntime.tsx");

    expect(runtime).toContain('lazyDialog(() => import("./CommandPalette"))');
    expect(runtime).toContain("if (!props.open) return null");
  });

  it("loads sheet and Excel editors only on demand with retry protection", () => {
    const app = source("../../App.tsx");

    expect(app).not.toMatch(/^import (?!type )[^;]*"@\/components\/(?:Sheet|Excel)Editor"/m);
    expect(app).toContain('import("@/components/SheetEditor")');
    expect(app).toContain('import("@/components/ExcelEditor")');
    expect(app).toContain("<LoadOnDemand<SheetEditorProps>");
    expect(app).toContain("<LoadOnDemand<ExcelEditorProps>");
  });

  it("downloads the flowchart canvas only when a flowchart is opened", () => {
    const editor = source("../../components/MindMapEditor.tsx");

    expect(editor).toContain('const loadFlowchartCanvas = () => import("@/components/flowchart/FlowchartCanvas")');
    expect(editor).not.toMatch(/import (?!type )[^;]*["'](?:@xyflow\/|@\/components\/flowchart\/FlowchartCanvas)/);
    // 只读快照在笔记里也会用到，不能顺带把 React Flow 拉进来。
    expect(source("../../components/flowchart/FlowchartSnapshot.tsx")).not.toContain("@xyflow/");
  });

  it("does not statically import low-frequency feature centers from the entry module", () => {
    const main = source("../../main.tsx");
    const deferredMount = source("../../components/DeferredGlobalFeatureCentersMount.tsx");
    const deferredCenters = source("../../components/DeferredGlobalFeatureCenters.tsx");

    const globalBridges = source("../../components/GlobalBridges.tsx");
    const coreRuntime = source("../coreRuntimeInstallers.ts");

    expect(main).toContain('import("./lib/coreRuntimeInstallers")');
    expect(main).not.toContain('import { installNoteSyncSafety }');
    expect(main).not.toContain('import { installEditorMediaScopeGuard }');
    expect(coreRuntime).toContain('installOptionalRuntime("android-native-http", installAndroidNativeHttpBridge)');
    expect(coreRuntime).toContain('installOptionalRuntime("note-sync-safety", installNoteSyncSafety)');
    expect(coreRuntime).toContain('installOptionalRuntime("non-blocking-note-fetch", installNonBlockingNoteFetch)');
    expect(coreRuntime.indexOf('installOptionalRuntime("android-native-http"')).toBeLessThan(coreRuntime.indexOf('installOptionalRuntime("note-sync-safety"'));
    expect(coreRuntime.indexOf('installOptionalRuntime("attachment-access-upstream"')).toBeLessThan(coreRuntime.indexOf('installOptionalRuntime("note-attachment-access"'));
    expect(main).toContain('coreRuntimeInstalled = true');
    expect(main).not.toContain("<DeferredGlobalFeatureCentersMount />");
    expect(main).toContain('React.lazy(() => import("./components/GlobalBridges"))');
    expect(main).toContain("<React.Suspense fallback={null}>");
    expect(main).toContain('const loadImageTransformBootstrap = () => import("./lib/imageNodeTransformBootstrap")');
    expect(main).toContain("await loadImageTransformBootstrap()");
    expect(main).toContain('return import("./App")');
    expect(main).toContain('return import("./components/PublicNotebookView")');
    expect(globalBridges).toContain("<DeferredGlobalFeatureCentersMount />");
    expect(globalBridges).toContain("<InlineCommentBridge />");
    for (const staticImport of [
      'import AIProfileSwitcherBridge from "./components/AIProfileSwitcherBridge"',
      'import EmbeddingIndexTaskCopyBridge from "./components/EmbeddingIndexTaskCopyBridge"',
      'import MarkdownExperienceBridge from "./components/MarkdownExperienceBridge"',
      'import MindMapAppearanceBridge from "./components/MindMapAppearanceBridge"',
      'import NoteImageExportCenter from "./components/NoteImageExportCenter"',
      'import DocxImportCenter from "./components/DocxImportCenter"',
    ]) {
      expect(main).not.toContain(staticImport);
    }
    expect(deferredMount).toContain('import("./DeferredGlobalFeatureCenters")');
    expect(deferredMount).toContain("nowen:token-changed");
    expect(deferredMount).toContain("isMobileLocalMode()");
    for (const deferredImport of [
      'import AIProfileSwitcherBridge from "./AIProfileSwitcherBridge"',
      'import MarkdownExperienceBridge from "./MarkdownExperienceBridge"',
      'import MindMapAppearanceBridge from "./MindMapAppearanceBridge"',
      'import DocxImportCenter from "./DocxImportCenter"',
    ]) {
      expect(deferredCenters).toContain(deferredImport);
    }
    // 这几个窗口带着打包、图片渲染等大依赖，等用户第一次打开时再下载。
    for (const onDemand of ["./NoteImageExportCenter", "./TaskDataTransferBridgeV2", "./NoteTransferCenter"]) {
      expect(deferredCenters).toContain(`import("${onDemand}")`);
      expect(deferredCenters).not.toMatch(new RegExp(`^import (?!type )[^;]*"${onDemand}"`, "m"));
    }
  });

  it("downloads the phone database and sync engine only inside the native app", () => {
    const main = source("../../main.tsx");
    expect(main).toContain('await import("./lib/mobileLocalFirstRuntime")');
    for (const entry of [main, source("../../App.tsx"), source("../hotUpdate/bootGate.ts"), source("../mobileTaskWidget.ts")]) {
      expect(entry).not.toMatch(/^import (?!type )[^;]*["'][^"']*\/(?:mobileLocalFirstRuntime|nativeDatabase|mobileSyncEngine|nativeLocalRepository)["']/m);
    }
  });

  it("downloads rarely opened dialogs when they are first opened", () => {
    const dialogs = [...source("../../components/lazyDialogs.ts").matchAll(/export const (\w+) = lazyDialog\(\(\) => import\(/g)].map((match) => match[1]);
    expect(dialogs.length).toBeGreaterThan(5);
    for (const file of ["KnowledgeTreePanel", "MobileKnowledgeTreePanel", "KnowledgeTreeNodeMenu", "WorkspaceSwitcher", "TiptapEditor", "NoteAttachmentsPanel", "EditorPane", "NoteList"]) {
      for (const dialog of dialogs) expect(source(`../../components/${file}.tsx`), `${file} → ${dialog}`).not.toContain(`import ${dialog} from`);
    }
  });

  it("downloads note export only after the user asks for it", () => {
    for (const menu of ["../../components/ContextMenu.tsx", "../../components/KnowledgeTreeNodeMenu.tsx", "../../components/editorPane/useNoteExport.ts", "../../components/noteList/useNoteContextActions.ts"]) {
      expect(source(menu)).toContain('"@/lib/exportServiceLazy"');
      expect(source(menu)).not.toMatch(/"@\/lib\/exportService(?:Core)?"/);
    }
  });

  it("reserves top safe-area inset for tablet md+ main views and global toasts", () => {
    const app = source("../../App.tsx");
    const toaster = source("../../components/Toaster.tsx");
    expect(app).toContain('data-app-main-content=""');
    expect(app).toContain("md:pt-[var(--safe-area-top)]");
    expect(toaster).toContain("calc(var(--safe-area-top, 0px) + 1rem)");
  });
});
