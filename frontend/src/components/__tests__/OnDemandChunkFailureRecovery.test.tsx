// @vitest-environment jsdom
import React, { act, forwardRef, useImperativeHandle } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { HTML_ATTACHMENT_CONVERT_EVENT } from "@/lib/htmlAttachmentConvertEvents";

const toastError = vi.hoisted(() => vi.fn());
const reloadApp = vi.hoisted(() => vi.fn());

const commandPaletteState = vi.hoisted(() => ({
  failCount: 0,
  calls: 0,
}));
const htmlConvertState = vi.hoisted(() => ({
  failCount: 0,
  calls: 0,
}));
const splitViewState = vi.hoisted(() => ({
  failCount: 0,
  calls: 0,
}));
const deferredCentersState = vi.hoisted(() => ({
  failCount: 0,
  calls: 0,
}));
const docxPreviewState = vi.hoisted(() => ({
  failCount: 0,
  calls: 0,
}));

vi.mock("@/lib/toast", () => ({
  toast: {
    error: toastError,
    success: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    dismiss: vi.fn(),
  },
}));

vi.mock("@/lib/nativeRuntimeReload", () => ({
  reloadApp,
}));

vi.mock("../common/CommandPalette", () => {
  commandPaletteState.calls += 1;
  if (commandPaletteState.calls <= commandPaletteState.failCount) {
    return Promise.reject(new TypeError("Failed to fetch dynamically imported module: CommandPalette.js"));
  }
  return { default: () => <div data-testid="palette-loaded">palette</div> };
});

vi.mock("../HtmlAttachmentConvertDialog", () => {
  htmlConvertState.calls += 1;
  if (htmlConvertState.calls <= htmlConvertState.failCount) {
    return Promise.reject(new TypeError("Failed to fetch dynamically imported module: HtmlAttachmentConvertDialog.js"));
  }
  return { default: ({ noteId }: { noteId: string }) => <div data-testid="html-convert-loaded">{noteId}</div> };
});

vi.mock("../EditorSplitView", () => {
  splitViewState.calls += 1;
  if (splitViewState.calls <= splitViewState.failCount) {
    return Promise.reject(new TypeError("Failed to fetch dynamically imported module: EditorSplitView.js"));
  }
  return { default: () => <div data-testid="split-view-loaded">split</div> };
});

vi.mock("../DeferredGlobalFeatureCenters", () => {
  deferredCentersState.calls += 1;
  if (deferredCentersState.calls <= deferredCentersState.failCount) {
    return Promise.reject(new TypeError("Failed to fetch dynamically imported module: DeferredGlobalFeatureCenters.js"));
  }
  return { default: () => <div data-testid="deferred-centers-loaded">centers</div> };
});

vi.mock("@/office/word/DocxAttachmentPreview", () => {
  docxPreviewState.calls += 1;
  if (docxPreviewState.calls <= docxPreviewState.failCount) {
    return Promise.reject(new TypeError("Failed to fetch dynamically imported module: DocxAttachmentPreview.js"));
  }
  return { default: ({ filename }: { filename: string }) => <div data-testid="docx-preview-loaded">{filename}</div> };
});

class CatchAllBoundary extends React.Component<{ children: React.ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (this.state.error) {
      return <div data-testid="root-crashed">{this.state.error.message}</div>;
    }
    return this.props.children;
  }
}

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("按需模块下载失败保护与重试", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    await i18n.changeLanguage("zh-CN");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    toastError.mockReset();
    reloadApp.mockReset();
    commandPaletteState.failCount = 0;
    commandPaletteState.calls = 0;
    htmlConvertState.failCount = 0;
    htmlConvertState.calls = 0;
    splitViewState.failCount = 0;
    splitViewState.calls = 0;
    deferredCentersState.failCount = 0;
    deferredCentersState.calls = 0;
    docxPreviewState.failCount = 0;
    docxPreviewState.calls = 0;
    window.localStorage.clear();
    window.localStorage.setItem("nowen-language", "zh-CN");
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("命令面板分块下载失败时不白屏，提示带刷新按钮并可再次打开重试", async () => {
    commandPaletteState.failCount = 1;
    const { default: LazyCommandPaletteRuntime } = await import("../common/LazyCommandPaletteRuntime");
    const onClose = vi.fn();

    await act(async () => {
      root.render(
        <CatchAllBoundary>
          <p>workspace-alive</p>
          <LazyCommandPaletteRuntime open onClose={onClose} />
        </CatchAllBoundary>,
      );
    });

    expect(host.querySelector('[data-testid="root-crashed"]')).toBeNull();
    expect(host.textContent).toContain("workspace-alive");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(toastError).toHaveBeenCalledTimes(1);
    const action = toastError.mock.calls[0]?.[2] as { label?: string; onClick?: () => void } | undefined;
    expect(action?.label).toBe("刷新页面");
    action?.onClick?.();
    expect(reloadApp).toHaveBeenCalledTimes(1);
  });

  it("HTML 附件转笔记向导分块下载失败时不白屏，提示带刷新按钮并可再次触发重试", async () => {
    htmlConvertState.failCount = 1;
    const { default: HtmlAttachmentConvertHost } = await import("../HtmlAttachmentConvertHost");

    await act(async () => {
      root.render(
        <CatchAllBoundary>
          <p>workspace-alive</p>
          <HtmlAttachmentConvertHost />
        </CatchAllBoundary>,
      );
    });

    await act(async () => {
      window.dispatchEvent(new CustomEvent(HTML_ATTACHMENT_CONVERT_EVENT, { detail: { noteId: "note-1" } }));
    });

    expect(host.querySelector('[data-testid="root-crashed"]')).toBeNull();
    expect(host.textContent).toContain("workspace-alive");
    expect(toastError).toHaveBeenCalledTimes(1);
    const action = toastError.mock.calls[0]?.[2] as { label?: string; onClick?: () => void } | undefined;
    expect(action?.label).toBe("刷新页面");
  });

  it("分屏编辑器分块下载失败时不白屏，原地提示并支持重试与刷新", async () => {
    splitViewState.failCount = 1;
    const { default: LazyEditorSplitViewRuntime } = await import("../LazyEditorSplitViewRuntime");

    await act(async () => {
      root.render(
        <CatchAllBoundary>
          <p>workspace-alive</p>
          <LazyEditorSplitViewRuntime />
        </CatchAllBoundary>,
      );
    });

    expect(host.querySelector('[data-testid="root-crashed"]')).toBeNull();
    expect(host.textContent).toContain("workspace-alive");
    const alert = host.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    const retryBtn = alert!.querySelector<HTMLButtonElement>("button");
    expect(retryBtn).not.toBeNull();

    await act(async () => retryBtn!.click());
    expect(host.querySelector('[data-testid="split-view-loaded"]')).not.toBeNull();
  });

  it("空闲加载的后台功能中心下载失败时静默隔离，不拖垮主工作区", async () => {
    deferredCentersState.failCount = 1;
    window.localStorage.setItem("nowen-token", "test-token");
    const idleTarget = window as unknown as { requestIdleCallback?: (cb: IdleRequestCallback) => number };
    const origIdle = idleTarget.requestIdleCallback;
    idleTarget.requestIdleCallback = (cb) => {
      cb({ didTimeout: false, timeRemaining: () => 50 });
      return 1;
    };
    try {
      const { default: DeferredGlobalFeatureCentersMount } = await import("../DeferredGlobalFeatureCentersMount");
      await act(async () => {
        root.render(
          <CatchAllBoundary>
            <p>workspace-alive</p>
            <DeferredGlobalFeatureCentersMount />
          </CatchAllBoundary>,
        );
      });

      expect(host.querySelector('[data-testid="root-crashed"]')).toBeNull();
      expect(host.textContent).toContain("workspace-alive");
    } finally {
      if (origIdle === undefined) {
        delete idleTarget.requestIdleCallback;
      } else {
        idleTarget.requestIdleCallback = origIdle;
      }
    }
  });

  it("DOCX 附件预览分块下载失败时不白屏，原地提示并可重试", async () => {
    docxPreviewState.failCount = 1;
    const { default: AttachmentPreview } = await import("../attachmentPreview/AttachmentPreview");

    await act(async () => {
      root.render(
        <CatchAllBoundary>
          <p>workspace-alive</p>
          <AttachmentPreview
            url="/api/attachments/a1"
            filename="report.docx"
            mimeType="application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            size={1024}
          />
        </CatchAllBoundary>,
      );
    });

    expect(host.querySelector('[data-testid="root-crashed"]')).toBeNull();
    expect(host.textContent).toContain("workspace-alive");
    const retryBtn = host.querySelector<HTMLButtonElement>('[role="alert"] button');
    expect(retryBtn).not.toBeNull();

    await act(async () => retryBtn!.click());
    expect(host.querySelector('[data-testid="docx-preview-loaded"]')?.textContent).toBe("report.docx");
  });

  it("LoadOnDemand 正确透传 ref 给 forwardRef 编辑器组件", async () => {
    const { LoadOnDemand } = await import("../BuiltinModuleView");
    const handleRef = React.createRef<{ flush: () => string }>();
    const FakeEditor = forwardRef<{ flush: () => string }, { label: string }>(function FakeEditor(
      { label },
      ref,
    ) {
      useImperativeHandle(ref, () => ({ flush: () => `flushed:${label}` }), [label]);
      return <div data-testid="fake-editor">{label}</div>;
    });

    await act(async () => {
      root.render(
        <LoadOnDemand<{ label: string; ref?: React.Ref<{ flush: () => string }> }>
          id="fake-editor"
          name="测试编辑器"
          load={async () => ({ default: FakeEditor as React.ComponentType<never> })}
          label="word"
          ref={handleRef}
        />,
      );
    });

    expect(host.querySelector('[data-testid="fake-editor"]')?.textContent).toBe("word");
    expect(handleRef.current?.flush()).toBe("flushed:word");
  });

  it("启动完成后的根错误边界渲染可见恢复卡片并提供刷新按钮，不再整页空白", async () => {
    const bootWin = window as Window & { __NOWEN_BOOT_READY__?: boolean };
    const prevReady = bootWin.__NOWEN_BOOT_READY__;
    bootWin.__NOWEN_BOOT_READY__ = true;
    const Boom = () => {
      throw new TypeError("Failed to fetch dynamically imported module");
    };
    try {
      const [{ default: freshI18n }, { ApplicationBootErrorBoundary }] = await Promise.all([
        import("@/i18n"),
        import("../ApplicationBootErrorBoundary"),
      ]);
      await freshI18n.changeLanguage("zh-CN");
      await act(async () => {
        root.render(
          <ApplicationBootErrorBoundary>
            <Boom />
          </ApplicationBootErrorBoundary>,
        );
      });

      const alert = host.querySelector('[role="alert"]');
      expect(alert).not.toBeNull();
      const reloadBtn = alert!.querySelector<HTMLButtonElement>("button");
      expect(reloadBtn?.textContent).toContain("刷新页面");
      await act(async () => reloadBtn!.click());
      expect(reloadApp).toHaveBeenCalledTimes(1);
    } finally {
      bootWin.__NOWEN_BOOT_READY__ = prevReady;
    }
  });

  it("启动阶段且 HTML 启动卡片仍在时，根错误边界保持静默交由启动卡片接管", async () => {
    const bootWin = window as Window & { __NOWEN_BOOT_READY__?: boolean };
    const prevReady = bootWin.__NOWEN_BOOT_READY__;
    bootWin.__NOWEN_BOOT_READY__ = false;
    const splash = document.body.appendChild(document.createElement("div"));
    splash.id = "app-boot-splash";
    const Boom = () => {
      throw new Error("boot failure");
    };
    try {
      const [{ default: freshI18n }, { ApplicationBootErrorBoundary }] = await Promise.all([
        import("@/i18n"),
        import("../ApplicationBootErrorBoundary"),
      ]);
      await freshI18n.changeLanguage("zh-CN");
      await act(async () => {
        root.render(
          <ApplicationBootErrorBoundary>
            <Boom />
          </ApplicationBootErrorBoundary>,
        );
      });

      expect(host.querySelector('[role="alert"]')).toBeNull();
      expect(host.innerHTML).toBe("");
    } finally {
      splash.remove();
      bootWin.__NOWEN_BOOT_READY__ = prevReady;
    }
  });
});
