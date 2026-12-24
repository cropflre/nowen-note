/**
 * EditorErrorBoundary —— 把编辑器（Tiptap / Markdown / HtmlPreview）的渲染期
 * 异常拦在 React 树之外，避免一篇脏笔记把整个应用打挂。
 *
 * 触发场景（已知）：
 *   - 历史导入路径写入了 schema 不合法的 Tiptap JSON，setContent 不立刻报错，
 *     但任何后续 transaction 走到 `Node.contentMatchAt` 都会抛
 *     "Called contentMatchAt on a node with invalid content"；
 *   - 旧 Android WebView 缺少依赖使用的运行时 API；
 *   - 此前没有 boundary，错误冒到 React root，整个页面变白屏。
 *
 * 行为：
 *   - 捕获后展示一个最小的"加载失败 + 重试"卡片；
 *   - resetKey 变化时自动重置（用 activeNote.id 作 key，切笔记自动重置）；
 *   - 把 error 与诊断窗口对象一起暴露到 console，方便排查。
 */
import { Component, type ErrorInfo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import fixedChinese from "@/i18n/locales/zh-CN/protocol.json";
import type { TFunction } from "i18next";
import { buildReactBoundaryErrorDetails, recordClientError } from "@/lib/clientErrorLog";

interface Props {
  /** 切换它会让 boundary 自动重置；通常传 activeNote.id */
  resetKey?: string | number | null;
  children: ReactNode;
  /** 可选：自定义 fallback 渲染；默认是一个简单卡片 */
  fallback?: (err: Error, retry: () => void) => ReactNode;
}

interface State {
  error: Error | null;
}

export interface EditorErrorPresentation {
  description: string;
  hint: ReactNode;
}

const RUNTIME_COMPATIBILITY_ERROR_RE = /(?:\.(?:findLast(?:Index)?|toSorted|toReversed|toSpliced|at|replaceAll)\s+is not a function|Object\.hasOwn\s+is not a function|Promise\.withResolvers\s+is not a function|structuredClone\s+is not defined|randomUUID\s+is not a function)/i;

/**
 * 保留这个纯函数的既有中文输出，避免改变诊断测试和非 React 调用方的契约。
 * 真正展示给用户的默认 fallback 使用下方 LocalizedEditorErrorFallback。
 */
export function getEditorErrorPresentation(error: Error, t: TFunction = ((key: string) => fixedChinese.editorError[key.slice("editorError.".length) as keyof typeof fixedChinese.editorError] ?? key) as TFunction): EditorErrorPresentation {
  if (RUNTIME_COMPATIBILITY_ERROR_RE.test(error.message)) {
    return {
      description: t("editorError.runtimeDescription"),
      hint: t("editorError.runtimeHint"),
    };
  }

  return {
    description: t("editorError.invalidDescription"),
    hint: (
      <>
        {t("editorError.invalidHintPrefix")} {" "}<code className="font-mono">window.__lastDirtyDoc</code>{" "}{t("editorError.invalidHintSuffix")}
      </>
    ),
  };
}

function LocalizedEditorErrorFallback({ error, retry }: { error: Error; retry: () => void }) {
  const { t } = useTranslation();
  const runtimeCompatibilityError = RUNTIME_COMPATIBILITY_ERROR_RE.test(error.message);

  return (
    <div className="flex flex-col items-center justify-center h-full p-6 text-center">
      <div className="max-w-md">
        <div className="w-12 h-12 mx-auto rounded-full bg-red-500/10 flex items-center justify-center mb-3">
          <span className="text-red-500 text-xl">!</span>
        </div>
        <h3 className="text-base font-semibold text-tx-primary mb-2">
          {t("editorError.title")}
        </h3>
        <p className="text-sm text-tx-secondary mb-4 break-words">
          {runtimeCompatibilityError
            ? t("editorError.runtimeDescription")
            : t("editorError.invalidDescription")}
          <br />
          <span className="text-xs text-tx-tertiary font-mono mt-1 block">
            {error.message}
          </span>
        </p>
        <div className="flex gap-2 justify-center">
          <button
            onClick={retry}
            className="px-3 py-1.5 text-sm rounded-md bg-accent-primary text-white hover:opacity-90 transition-opacity"
          >
            {t("editorError.retry")}
          </button>
        </div>
        <p className="text-xs text-tx-tertiary mt-3">
          {runtimeCompatibilityError ? (
            t("editorError.runtimeHint")
          ) : (
            <>
              {t("editorError.invalidHintPrefix")} {" "}
              <code className="font-mono">window.__lastDirtyDoc</code>{" "}
              {t("editorError.invalidHintSuffix")}
            </>
          )}
        </p>
      </div>
    </div>
  );
}

export class EditorErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[EditorErrorBoundary] caught:", error, info);
    recordClientError({
      level: "error",
      source: "react_boundary",
      module: "editor",
      message: `${error.name || "Error"}: ${error.message || "Editor render failed"}`,
      details: buildReactBoundaryErrorDetails(error, info?.componentStack),
    });
    // 把脏 doc 也提示一下，便于 console 里直接 inspect
    try {
      const dirty = (window as any).__lastDirtyDoc;
      if (dirty) {
        console.error(
          "[EditorErrorBoundary] window.__lastDirtyDoc 存在 —— 可在 console 直接查看脏 JSON",
        );
      }
    } catch { /* ignore */ }
  }

  componentDidUpdate(prev: Props) {
    if (prev.resetKey !== this.props.resetKey && this.state.error) {
      // 切笔记 / 外部强制重置 → 清错重新挂载
      this.setState({ error: null });
    }
  }

  retry = () => this.setState({ error: null });

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    if (this.props.fallback) return this.props.fallback(error, this.retry);

    return <LocalizedEditorErrorFallback error={error} retry={this.retry} />;
  }
}

export default EditorErrorBoundary;
