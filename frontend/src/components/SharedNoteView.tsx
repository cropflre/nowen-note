import React, { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { SourceLink } from "./SourceLink";
import i18n from "@/i18n";
import { Globe, Lock, AlertCircle, Loader2, FileText, MessageCircle, Send, RefreshCw, Edit3, Check, UserCircle2, ListTree, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api, resolveAttachmentUrl } from "@/lib/api";
import { getPersistentAttachmentUrl, requiresVerifiedAttachmentAccess } from "@/lib/noteAttachmentAccessBridge";
import { formatAppDate } from "@/lib/dateTime";
import VoiceMemoAudio from "@/components/VoiceMemoAudio";
import { ShareInfo, SharedNoteContent, ShareComment, Note } from "@/types";
import ExcelWorkbookPreview from "@/components/ExcelWorkbookPreview";
import SharedMindMapPreview from "@/components/SharedMindMapPreview";
import { cn } from "@/lib/utils";
import { sharePageWidthClass } from "@/lib/sharePageWidth";
import { useSiteSettings } from "@/hooks/useSiteSettings";
import { toast } from "@/lib/toast";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import { sanitizeForShare, sanitizeSvg } from "@/lib/sanitizeHtml";
import { MotionPhotoOverlay, SharedPhotoMotionBridge } from "@/components/MotionPhotoOverlay";
import { AttachmentPhotoPreview } from "@/components/attachmentPreview/AttachmentPhotoPreview";
import type { NoteEditorUpdatePayload } from "@/components/editors/types";
import { detectFormat } from "@/lib/detectContentFormat";
import MermaidView from "@/components/MermaidView";
import { isMermaidLang, renderMermaid } from "@/lib/mermaidRenderer";
import { renderKatex } from "@/lib/katexRenderer";
import { projectMarkdownForUser } from "@/lib/markdownUserContent";
import { remarkPreserveLineBreaks } from "@/lib/markdownLineBreaks";
import { normalizeIndentValue } from "@/lib/indentValue";
import { isTableCellBackgroundToken, tableCellBackgroundStyle } from "@/lib/tableCellBackground";
import { renderSharedRichBlock } from "@/lib/sharedRichBlocks";
import "./sharedRichBlocks.css";
import type { FullscreenImageItem } from "@/components/FullscreenImageViewer";
import {
  hydrateSharedMindMapPlaceholders,
  preprocessSharedMindMapMarkdown,
  renderSharedMindMapPlaceholder,
} from "@/lib/sharedMindMapSnapshots";

// Reading a share must not download the editor or image lightbox.
const PlainTextEditor = React.lazy(async () => {
  const { initializeSharedEditorRuntime } = await import("@/lib/sharedEditorRuntime");
  await initializeSharedEditorRuntime();
  return import("@/components/PlainTextEditor");
});
const TiptapEditor = React.lazy(async () => {
  const { initializeSharedEditorRuntime } = await import("@/lib/sharedEditorRuntime");
  await initializeSharedEditorRuntime();
  return import("@/components/TiptapEditor");
});
const FullscreenImageViewer = React.lazy(async () => {
  await import("@/i18n");
  return import("@/components/FullscreenImageViewer");
});

/** 访客昵称本地存储 key，用户在同一浏览器上只需要填写一次 */
const GUEST_NAME_KEY = "nowen-guest-name";
const SHARE_HEADER_OFFSET_PX = 72;

interface SharedOutlineHeading {
  id: string;
  level: number;
  text: string;
}

interface SharedNoteViewProps {
  shareToken: string;
}

export function isExternalHttpLink(href: string): boolean {
  const trimmed = href.trim();
  if (!trimmed) return false;

  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith("#") ||
    lower.startsWith("note:") ||
    lower.startsWith("mailto:") ||
    lower.startsWith("tel:") ||
    lower.startsWith("sms:")
  ) {
    return false;
  }

  return /^https?:\/\//i.test(trimmed) || /^\/\//.test(trimmed);
}

export function normalizeExternalHref(href: string): string {
  const trimmed = href.trim();
  if (/^\/\//.test(trimmed)) {
    const protocol = typeof window !== "undefined" ? window.location.protocol : "https:";
    return `${protocol}${trimmed}`;
  }
  return trimmed;
}

/** Remove Nowen's persisted Markdown block identity markers from public presentation only. */
export function prepareSharedMarkdownForDisplay(markdown: string): string {
  return projectMarkdownForUser(markdown);
}

/** The legacy API supplies these known Chinese messages without stable error codes.
 * Map only exact messages; preserve all other server diagnostics.
 */
const SHARED_ERROR_KEYS: Record<string, string> = {
  "分享不存在": "shareMissing",
  "分享不存在或已失效": "shareMissing",
  "分享链接不存在或已失效": "shareMissing",
  "分享已被撤销": "shareRevoked",
  "分享链接已过期": "shareExpired",
  "验证尝试过于频繁，请稍后再试": "verifyRateLimit",
  "请输入访问密码": "passwordPlaceholder",
  "访问凭证错误": "accessInvalid",
  "思维导图不存在或已被删除": "mindmapMissing",
  "分享链接已达到最大访问会话数": "shareViewLimit",
  "需要密码验证": "passwordRequired",
  "访问令牌无效或已过期，请重新验证密码": "accessTokenExpired",
  "访问令牌无效或已过期": "accessTokenExpired",
  "笔记已被所有者锁定，暂不可编辑": "noteLocked",
};

function localizedSharedError(message: string): string {
  if (message.startsWith("sharedReader.") && i18n.exists(message)) return i18n.t(message);
  const known = SHARED_ERROR_KEYS[message];
  if (known) return i18n.t(`sharedReader.${known}`);
  const http = /^请求失败[:：]\s*(\d{3})$/.exec(message);
  if (http) return i18n.t("sharedReader.requestFailed", { status: http[1] });
  return message;
}

export default function SharedNoteView({ shareToken }: SharedNoteViewProps) {
  const { t } = useTranslation();
  const { siteConfig } = useSiteSettings();
  const [shareInfo, setShareInfo] = useState<ShareInfo | null>(null);
  const [content, setContent] = useState<SharedNoteContent | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [needPassword, setNeedPassword] = useState(false);
  const [password, setPassword] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [passwordError, setPasswordError] = useState("");
  const [accessToken, setAccessToken] = useState<string | null>(null);

  // Phase 4: 同步轮询
  const [currentVersion, setCurrentVersion] = useState<number | null>(null);
  const [hasUpdate, setHasUpdate] = useState(false);
  const pollIntervalRef = useRef<NodeJS.Timeout | null>(null);

  // Phase 3: 评论
  const [comments, setComments] = useState<ShareComment[]>([]);
  const [showComments, setShowComments] = useState(false);
  const [newComment, setNewComment] = useState("");
  const [submittingComment, setSubmittingComment] = useState(false);

  // ===== 访客编辑相关状态 =====
  /** 访客昵称（从 localStorage 恢复），作为编辑身份标记 */
  const [guestName, setGuestName] = useState<string>(() => {
    try { return localStorage.getItem(GUEST_NAME_KEY) || ""; } catch { return ""; }
  });
  /** 是否已进入编辑模式（仅 permission='edit' 时可用） */
  const [isEditing, setIsEditing] = useState(false);
  /** 是否显示昵称输入弹窗 */
  const [showNicknameModal, setShowNicknameModal] = useState(false);
  /** 昵称输入框临时值 */
  const [nicknameDraft, setNicknameDraft] = useState("");
  /** 昵称输入校验错误 */
  const [nicknameError, setNicknameError] = useState("");
  /** 保存状态：idle/saving/saved/error */
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [saveError, setSaveError] = useState<string>("");
  /** 用最新的 version / accessToken / guestName / content 供 debounce 回调使用 */
  const latestVersionRef = useRef<number | null>(null);
  const accessTokenRef = useRef<string | null>(null);
  const guestNameRef = useRef<string>(guestName);
  const saveTimerRef = useRef<NodeJS.Timeout | null>(null);
  const savedIdleTimerRef = useRef<NodeJS.Timeout | null>(null);
  // PM HTML 渲染容器 ref：用于在内容注入后扫描 .shared-mermaid-block 占位，
  // 异步把每个占位替换为 mermaid 渲染出的 SVG（避开 dangerouslySetInnerHTML
  // 无法挂载 React 子树的限制）
  const pageScrollRef = useRef<HTMLDivElement | null>(null);
  const pmRenderRef = useRef<HTMLDivElement | null>(null);
  const desktopOutlineScrollRef = useRef<HTMLDivElement | null>(null);
  const mobileOutlineScrollRef = useRef<HTMLDivElement | null>(null);
  const desktopOutlineItemRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const mobileOutlineItemRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const [outlineHeadings, setOutlineHeadings] = useState<SharedOutlineHeading[]>([]);
  const [activeOutlineId, setActiveOutlineId] = useState<string>("");
  const [isDesktopOutlineOpen, setIsDesktopOutlineOpen] = useState(true);
  const [isMobileOutlineOpen, setIsMobileOutlineOpen] = useState(false);
  const [imageViewer, setImageViewer] = useState<{
    images: FullscreenImageItem[];
    initialIndex: number;
  } | null>(null);
  const isReadOnlyContent = !(isEditing && (content?.permission === "edit" || content?.permission === "edit_auth"));
  const sharedMarkdownForDisplay = useMemo(
  () => content && content.contentFormat !== "plaintext" && detectFormat(content.content) === "md"
    ? preprocessSharedMindMapMarkdown(prepareSharedMarkdownForDisplay(content.content))
    : "",
  [content?.content, content?.contentFormat],
);

  const sharedHtmlForDisplay = useMemo(
    () => content?.content && content.contentFormat !== "plaintext" && detectFormat(content.content) !== "md"
      ? sanitizeForShare(renderContent(content.content))
      : "",
    [content?.content, content?.contentFormat],
  );

  useEffect(() => {
    const root = pmRenderRef.current;
    if (!root || !isReadOnlyContent) return;
    root.querySelectorAll<HTMLElement>(".shared-code-copy").forEach((button) => {
      button.setAttribute("aria-label", t("sharedReader.copyCode"));
      const label = button.querySelector<HTMLElement>(".shared-code-copy-label");
      if (label) {
        label.textContent = t("sharedReader.copy");
        label.setAttribute("data-copied-label", t("sharedReader.copied"));
      }
    });
    root.querySelectorAll<HTMLElement>(".shared-mermaid-loading").forEach(node => { node.textContent = t("sharedReader.mermaidLoading"); });
    root.querySelectorAll<HTMLElement>(".shared-mermaid-error-title").forEach(node => { node.textContent = t("sharedReader.mermaidError"); });
    root.querySelectorAll<HTMLElement>(".shared-math-error-title").forEach(node => { node.textContent = t("sharedReader.latexError"); });
    root.querySelectorAll<HTMLElement>(".shared-footnote-back").forEach(node => node.setAttribute("title", t("sharedReader.footnoteBack")));
  }, [t, content?.content, isReadOnlyContent, isEditing]);

  useEffect(() => {
    const blocks = pmRenderRef.current?.querySelectorAll<HTMLElement>(".shared-code-content");
    if (!blocks?.length || !isReadOnlyContent) return;
    let cancelled = false;
    void import("@/lib/sharedCodeHighlight").then(({ highlightSharedCode }) => {
      if (cancelled) return;
      for (const block of blocks) {
        const language = /language-([\w-]+)/.exec(block.className)?.[1] || "auto";
        block.innerHTML = sanitizeForShare(highlightSharedCode(block.textContent || "", language));
      }
    }).catch(() => { /* The escaped code remains readable if highlighting fails. */ });
    return () => { cancelled = true; };
  }, [content?.content, isEditing, isReadOnlyContent]);

  // DOM 后处理 + DEBUG：统一给分享页正文图片补 width style
  useEffect(() => {
    const root = pmRenderRef.current;
    if (!root) return;
    const raf = requestAnimationFrame(() => {
      const imgs = Array.from(root.querySelectorAll<HTMLImageElement>("img"));
      for (const img of imgs) {
        const raw =
          img.style.width ||
          img.getAttribute("width") ||
          img.getAttribute("data-width") ||
          img.getAttribute("data-image-width") ||
          "";
        const num = typeof raw === "number"
          ? raw
          : typeof raw === "string"
            ? parseFloat(raw.replace(/px$/i, ""))
            : NaN;
        const w = Number.isFinite(num) && num > 0 ? Math.round(num) : null;
        img.style.maxWidth = "100%";
        img.style.height = "auto";
        img.style.cursor = "zoom-in";
        if (w) {
          img.style.width = `${w}px`;
          img.setAttribute("width", String(w));
        }
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [content?.content]);

  // #790：分享页只使用 /shared/:token/content 随响应下发的静态脑图快照。
  // 不从公开页面请求 /api/mindmaps/:id，避免把私有导图 API 暴露给访客。
  useEffect(() => {
    const root = pmRenderRef.current;
    if (!root || !content?.content || !isReadOnlyContent) return;
    const frame = requestAnimationFrame(() => {
      hydrateSharedMindMapPlaceholders(root, content.mindMapSnapshots);
    });
    return () => cancelAnimationFrame(frame);
  }, [content?.content, content?.mindMapSnapshots, isReadOnlyContent, isEditing]);

  // 分享页只读内容里的外部链接默认新标签页打开；HTML/PM 路径需要 DOM 后处理。
  useEffect(() => {
    const root = pmRenderRef.current;
    if (!root || !content?.content || !isReadOnlyContent) return;

    const anchors = Array.from(root.querySelectorAll<HTMLAnchorElement>("a[href]"));
    for (const anchor of anchors) {
      const href = anchor.getAttribute("href") || "";
      if (!isExternalHttpLink(href)) continue;

      anchor.setAttribute("target", "_blank");
      anchor.setAttribute("rel", "noopener noreferrer");
      if (!anchor.getAttribute("title") || anchor.dataset.sharedGeneratedLinkTitle === "1") {
        anchor.setAttribute("title", t("sharedReader.openNewTab"));
        anchor.dataset.sharedGeneratedLinkTitle = "1";
      }
    }
  }, [content?.content, isReadOnlyContent, t]);

  useEffect(() => { guestNameRef.current = guestName; }, [guestName]);
  useEffect(() => { accessTokenRef.current = accessToken; }, [accessToken]);
  useEffect(() => { latestVersionRef.current = currentVersion; }, [currentVersion]);

  /**
   * 当前登录用户 id（仅当浏览器有 nowen-token 时尝试获取）。
   *
   * 用途：判断访问者是否就是这条笔记的作者本人。如果是，则：
   *   - 跳过"请填写访客昵称"弹窗
   *   - 自动用作者的 displayName/username 作为 guestName 提交
   *
   * 实现要点：
   *   - 只在 mount 时调一次 /api/me；未登录(没 token)直接 null，不发请求
   *   - 失败（token 过期等）静默忽略，按访客流程处理
   *   - 不依赖 AppContext（分享页是独立路由，外面没有 AppProvider）
   */
  const [viewerUserId, setViewerUserId] = useState<string | null>(null);
  const [viewerDisplayName, setViewerDisplayName] = useState<string>("");
  useEffect(() => {
    let cancelled = false;
    let hasToken = false;
    try { hasToken = !!localStorage.getItem("nowen-token"); } catch { /* ignore */ }
    if (!hasToken) return;
    api.getMe()
      .then((u) => {
        if (cancelled || !u) return;
        setViewerUserId(u.id);
        // 作者身份提交时优先用 displayName，否则 username
        setViewerDisplayName((u as any).displayName || u.username || "");
      })
      .catch(() => { /* 未登录 / token 失效都按游客处理 */ });
    return () => { cancelled = true; };
  }, []);

  /** 当前访问者是否是这条笔记的作者本人 */
  const isOwnerViewing = !!(viewerUserId && content?.ownerId && viewerUserId === content.ownerId);

  /**
   * 分享页 PM 路径下 mermaid 块的异步渲染。
   *
   * 流程：
   *   1. `renderCodeBlock` 把 mermaid 代码块输出为带 `data-mermaid-source`
   *      的占位 div，源码 base64 编码塞在 attr 里。
   *   2. 内容 mount 后，这个 effect 扫描容器内所有占位，逐个解码源码、调
   *      `renderMermaid` 拿 SVG，再注入 innerHTML。
   *   3. 已渲染过的占位会被打上 `data-rendered`，避免重复工作。
   *
   * 失败处理：单个块出错只显示该块的错误条，不影响其它内容。
   */
  useEffect(() => {
    const host = pmRenderRef.current;
    if (!host || !content?.content) return;
    // detectFormat 是 md 或编辑模式时，这个容器不存在/不会渲染 mermaid 占位
    const blocks = host.querySelectorAll<HTMLDivElement>(".shared-mermaid-block:not([data-rendered])");
    if (blocks.length === 0) return;

    let cancelled = false;
    blocks.forEach((block) => {
      const encoded = block.getAttribute("data-mermaid-source") || "";
      let source = "";
      try {
        source = decodeURIComponent(escape(atob(encoded)));
      } catch {
        source = "";
      }
      block.setAttribute("data-rendered", "1");
      renderMermaid(source).then((res) => {
        if (cancelled) return;
        if (res.error) {
          block.innerHTML = `
            <div class="shared-mermaid-error">
              <div class="shared-mermaid-error-title">${escapeHtml(i18n.t("sharedReader.mermaidError"))}</div>
              <div class="shared-mermaid-error-msg">${escapeHtml(res.error)}</div>
            </div>
          `;
        } else {
          // SEC-XSS-01-E: Mermaid SVG 兜底清洗
          block.innerHTML = sanitizeSvg(res.svg);
        }
      });
    });

    return () => {
      cancelled = true;
    };
    // content?.content 变化时重新扫描；isEditing 切换时容器会被卸载，自然清空
  }, [content?.content, isEditing]);

  /**
   * 分享页 LaTeX 公式的异步渲染（PM 路径 + MD 路径共用）。
   *
   * 两条路径都把 math 输出为占位元素：
   *   - PM 路径：`.shared-math-block / .shared-math-inline` + `data-math-source`
   *     （base64 编码的 LaTeX 源码） + `data-math-display`
   *   - MD 路径：同样类名，但属性名 `data-math-source-md`（防止冲突 / 区分来源）
   *
   * 这里统一扫描，调 renderKatex 拿 HTML 注入。已渲染过的打 `data-rendered`。
   *
   * 失败处理：单个公式出错只显示该处的错误条，不影响其它内容。
   */
  useEffect(() => {
    const host = pmRenderRef.current;
    if (!host || !content?.content) return;
    const blocks = host.querySelectorAll<HTMLElement>(
      ".shared-math-block:not([data-rendered]), .shared-math-inline:not([data-rendered])"
    );
    if (blocks.length === 0) return;

    let cancelled = false;
    blocks.forEach((block) => {
      const encoded =
        block.getAttribute("data-math-source") ||
        block.getAttribute("data-math-source-md") ||
        "";
      const display = block.getAttribute("data-math-display") === "1";
      let source = "";
      try {
        source = decodeURIComponent(escape(atob(encoded)));
      } catch {
        source = "";
      }
      block.setAttribute("data-rendered", "1");
      renderKatex(source, { displayMode: display }).then((res) => {
        if (cancelled) return;
        if (res.error) {
          // 错误展示：行内/块级共用同一类名，由 CSS 控制差异
          block.innerHTML = `
            <span class="shared-math-error">
              <span class="shared-math-error-title">${escapeHtml(i18n.t("sharedReader.latexError"))}</span>
              <code class="shared-math-error-src">${escapeHtml(source)}</code>
              <span class="shared-math-error-msg">${escapeHtml(res.error)}</span>
            </span>
          `;
        } else {
          // SEC-XSS-01-E: KaTeX HTML 兜底清洗
          block.innerHTML = sanitizeForShare(res.html);
        }
      });
    });

    return () => {
      cancelled = true;
    };
  }, [content?.content, isEditing]);





  // 修复分享页面滚动问题：覆盖 #root 和 html/body 的 overflow:hidden
  useEffect(() => {
    const root = document.getElementById("root");
    const html = document.documentElement;
    const body = document.body;

    // 保存原始样式
    const originalRootOverflow = root?.style.overflow || "";
    const originalRootHeight = root?.style.height || "";
    const originalHtmlOverflow = html.style.overflow;
    const originalBodyOverflow = body.style.overflow;

    // 分享页面需要允许滚动
    if (root) {
      root.style.overflow = "auto";
      root.style.height = "auto";
      root.style.minHeight = "100vh";
    }
    html.style.overflow = "auto";
    body.style.overflow = "auto";

    return () => {
      // 卸载时恢复原始样式
      if (root) {
        root.style.overflow = originalRootOverflow;
        root.style.height = originalRootHeight;
        root.style.minHeight = "";
      }
      html.style.overflow = originalHtmlOverflow;
      body.style.overflow = originalBodyOverflow;
    };
  }, []);

  // 加载分享信息
  useEffect(() => {
    const load = async () => {
      try {
        const info = await api.getShareInfo(shareToken);
        setShareInfo(info);
        if (info.needPassword) {
          setNeedPassword(true);
          setLoading(false);
        } else {
          // 无密码保护，直接加载内容
          const data = await api.getSharedContent(shareToken);
          setContent(data);
          setCurrentVersion(data.version || null);
          setLoading(false);
          // 加载评论
          if (info.permission !== "view") {
            const cmts = await api.getSharedComments(shareToken);
            setComments(cmts);
          }
        }
      } catch (e: any) {
        setError(e.message || "sharedReader.loadFailed");
        setLoading(false);
      }
    };
    load();
  }, [shareToken]);

  // 密码验证
  const handleVerify = async () => {
    if (!password.trim() || verifying) return;
    setVerifying(true);
    setPasswordError("");
    try {
      const result = await api.verifySharePassword(shareToken, password.trim());
      setAccessToken(result.accessToken);
      setNeedPassword(false);

      // 加载内容
      const data = await api.getSharedContent(shareToken, result.accessToken);
      setContent(data);
      setCurrentVersion(data.version || null);
      // 加载评论
      if (shareInfo?.permission !== "view") {
        const cmts = await api.getSharedComments(shareToken, result.accessToken);
        setComments(cmts);
      }
    } catch (e: any) {
      setPasswordError(e.message || "sharedReader.verifyFailed");
    } finally {
      setVerifying(false);
    }
  };

  // 处理回车提交
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") handleVerify();
  };

  // Phase 4: 同步轮询（每 5 秒检测一次更新）
  useEffect(() => {
    if (!content || loading || needPassword) return;

    const poll = async () => {
      try {
        const data = await api.pollSharedNote(shareToken, accessToken || undefined);
        if (currentVersion !== null && data.version > currentVersion) {
          setHasUpdate(true);
        }
      } catch {
        // 轮询失败不处理（可能过期等）
      }
    };

    pollIntervalRef.current = setInterval(poll, 5000);
    return () => {
      if (pollIntervalRef.current) clearInterval(pollIntervalRef.current);
    };
  }, [shareToken, accessToken, content, loading, needPassword, currentVersion]);

  // 手动刷新内容
  const handleRefresh = async () => {
    try {
      const data = await api.getSharedContent(shareToken, accessToken || undefined);
      setContent(data);
      setCurrentVersion(data.version || null);
      setHasUpdate(false);
    } catch (e: any) {
      console.error("刷新内容失败:", e);
    }
  };

  // 提交评论
  const handleSubmitComment = async () => {
    if (!newComment.trim() || submittingComment) return;
    setSubmittingComment(true);
    try {
      // 评论也带上访客昵称（如果有），让所有者看到是哪个访客
      const comment = await api.addSharedComment(
        shareToken,
        { content: newComment.trim(), guestName: guestNameRef.current || undefined },
        accessToken || undefined,
      );
      setComments((prev) => [...prev, comment]);
      setNewComment("");
    } catch (e: any) {
      console.error("提交评论失败:", e);
    } finally {
      setSubmittingComment(false);
    }
  };

  // ===== 访客编辑相关 handler =====

  /**
   * 点击"开始编辑"按钮：
   * - 如果当前访问者就是笔记作者本人，**跳过昵称弹窗**直接进入编辑模式，
   *   保存时会自动以作者的 displayName/username 作为 guestName 提交。
   * - 否则：没有昵称弹昵称输入框；提交后才真正进入编辑模式
   * - 已有昵称：直接进入编辑模式
   */
  const handleStartEditing = useCallback(() => {
    if (!content) return;
    // 支持 edit / edit_auth 两档；其他权限拒绝
    const isEditable = content.permission === "edit" || content.permission === "edit_auth";
    if (!isEditable) return;
    if (content.isLocked) {
      setSaveError("sharedReader.noteLocked");
      setSaveStatus("error");
      return;
    }
    // edit_auth 前置门禁：检查浏览器是否已有 nowen-token；没有就直接跳登录页，
    // 不要让用户输完昵称再被服务端 401 弹回——体验会很差。
    // 真正的合法性校验在后端 PUT /shared/:token/content 里二次确认（防绕过）。
    if (content.permission === "edit_auth") {
      let hasToken = false;
      try { hasToken = !!localStorage.getItem("nowen-token"); } catch { /* ignore */ }
      if (!hasToken) {
        const redirect = encodeURIComponent(`/share/${shareToken}`);
        window.location.assign(`/login?redirect=${redirect}`);
        return;
      }
    }
    // 作者本人访问自己的分享链接：免填昵称
    if (isOwnerViewing) {
      // 给 guestName 兜底一个值（用于审计 changeSummary）：
      // 优先 displayName/username，否则给个固定 "作者" 字样，避免后端 GUEST_NAME_REQUIRED
      const ownerLabel = viewerDisplayName.trim() || "作者";
      if (!guestNameRef.current.trim()) {
        // 注意：这里**不**写入 localStorage，避免污染同浏览器的访客昵称缓存
        setGuestName(ownerLabel);
        guestNameRef.current = ownerLabel;
      }
      setIsEditing(true);
      return;
    }
    if (!guestNameRef.current.trim()) {
      setNicknameDraft("");
      setNicknameError("");
      setShowNicknameModal(true);
      return;
    }
    setIsEditing(true);
  }, [content, isOwnerViewing, viewerDisplayName, shareToken]);

  /**
   * 昵称弹窗提交：
   * - 校验非空、长度 ≤ 32
   * - 写入 localStorage，供下次自动回填
   * - 关闭弹窗并进入编辑模式
   */
  const handleConfirmNickname = useCallback(() => {
    const name = nicknameDraft.trim();
    if (!name) {
      setNicknameError("sharedReader.nicknameRequired");
      return;
    }
    if (name.length > 32) {
      setNicknameError("sharedReader.nicknameTooLong");
      return;
    }
    try { localStorage.setItem(GUEST_NAME_KEY, name); } catch { /* 忽略存储失败 */ }
    setGuestName(name);
    setShowNicknameModal(false);
    setIsEditing(true);
  }, [nicknameDraft]);

  /**
   * 访客端 onUpdate 回调：
   * - TiptapEditor 内部已做 500ms debounce，这里直接调 API
   * - 发生 409 版本冲突时，自动拉取最新内容刷新（注意：这会丢弃本地未保存改动，所以先提示）
   */
  const handleGuestSave = useCallback(async (data: NoteEditorUpdatePayload) => {
    if (!content) return;
    if (!guestNameRef.current.trim()) {
      // 正常流程里不会走到这，但防御一下
      setShowNicknameModal(true);
      return;
    }
    setSaveStatus("saving");
    setSaveError("");
    try {
      const result = await api.updateSharedContent(
        shareToken,
        {
          title: data.title,
          // NoteEditorUpdatePayload.content / contentText 在 CRDT 模式下可能缺省；
          // updateSharedContent 目前签名要求 string，这里兜底为 ""（相当于无变更提交）。
          content: data.content ?? "",
          contentText: data.contentText ?? "",
          contentFormat: content.contentFormat || "tiptap-json",
          version: latestVersionRef.current ?? undefined,
          guestName: guestNameRef.current.trim(),
        },
        accessTokenRef.current || undefined,
        content.permission === "edit_auth",
      );
      latestVersionRef.current = result.version;
      setCurrentVersion(result.version);
      // 仅更新内容对象中的元数据字段，避免把刚刚输入的 content/contentText 回塞到 state
      // 否则会触发 TiptapEditor 的 note.content 变化 → 可能引起光标抖动（与先前修复思路一致）
      setContent((prev) => prev ? {
        ...prev,
        version: result.version,
        updatedAt: result.updatedAt,
        contentFormat: result.contentFormat ?? prev.contentFormat,
      } : prev);
      setHasUpdate(false); // 自己刚保存过，清掉"有新版本"提示
      setSaveStatus("saved");
      if (savedIdleTimerRef.current) clearTimeout(savedIdleTimerRef.current);
      savedIdleTimerRef.current = setTimeout(() => setSaveStatus("idle"), 2000);
    } catch (e: any) {
      console.error("访客保存失败:", e);
      setSaveStatus("error");
      if (e?.code === "VERSION_CONFLICT") {
        setSaveError("sharedReader.versionConflict");
      } else if (e?.code === "NOTE_LOCKED") {
        setSaveError("sharedReader.noteLockedDuringEdit");
        setIsEditing(false);
      } else if (e?.code === "GUEST_NAME_REQUIRED") {
        setSaveError("sharedReader.guestNameRequired");
        setShowNicknameModal(true);
      } else if (e?.code === "LOGIN_REQUIRED") {
        // edit_auth 权限：未登录用户的写入会被后端拒绝。
        // 引导用户跳到登录页，附带 redirect 参数让登录成功后自动回到本分享页。
        // 用 window.location.assign 而非 history.pushState：因为登录页是
        // AuthGate 接管的整页路由，需要硬切才能正确触发；返回时也借浏览器
        // 后退或登录成功后的 redirect 跳转回来。
        setSaveError("sharedReader.loginRedirect");
        setIsEditing(false);
        const redirect = encodeURIComponent(`/share/${shareToken}`);
        // 给用户一点时间看到提示再跳
        setTimeout(() => {
          window.location.assign(`/login?redirect=${redirect}`);
        }, 800);
      } else {
        setSaveError(e?.message || "sharedReader.saveFailed");
      }
    }
  }, [content, shareToken]);

  const handleGuestMindMapSave = useCallback(async (payload: { title: string; mindmapData: string }) => {
    if (!content) return;
    if (!guestNameRef.current.trim()) {
      setShowNicknameModal(true);
      return;
    }
    setSaveStatus("saving");
    setSaveError("");
    try {
      const result = await api.updateSharedContent(
        shareToken,
        {
          title: payload.title,
          mindmapData: payload.mindmapData,
          expectedUpdatedAt: content.updatedAt,
          guestName: guestNameRef.current.trim(),
        },
        accessTokenRef.current || undefined,
        content.permission === "edit_auth",
      );
      setContent((prev) => prev ? {
        ...prev,
        title: result.title || prev.title,
        mindmapData: result.mindmapData ?? payload.mindmapData,
        updatedAt: result.updatedAt,
      } : prev);
      setHasUpdate(false);
      setSaveStatus("saved");
      if (savedIdleTimerRef.current) clearTimeout(savedIdleTimerRef.current);
      savedIdleTimerRef.current = setTimeout(() => setSaveStatus("idle"), 2000);
    } catch (cause) {
      const e = cause as { code?: string; message?: string } | null;
      setSaveStatus("error");
      if (e?.code === "VERSION_CONFLICT") {
        setSaveError("sharedReader.mapConflict");
      } else if (e?.code === "GUEST_NAME_REQUIRED") {
        setSaveError("sharedReader.guestNameRequired");
        setShowNicknameModal(true);
      } else if (e?.code === "LOGIN_REQUIRED") {
        setSaveError("sharedReader.loginRedirect");
        setIsEditing(false);
        const redirect = encodeURIComponent(`/share/${shareToken}`);
        setTimeout(() => { window.location.assign(`/login?redirect=${redirect}`); }, 800);
      } else {
        setSaveError(e?.message || "sharedReader.saveFailed");
      }
    }
  }, [content, shareToken]);

  // 卸载时清理定时器
  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      if (savedIdleTimerRef.current) clearTimeout(savedIdleTimerRef.current);
    };
  }, []);

  // 构造一个供 TiptapEditor 使用的"伪 Note"。TiptapEditor 只用到
  // note.id（用作 effect key）、note.title、note.content、note.contentText、note.isLocked 等字段，
  // 其他字段给予合理默认值即可。
  // 注意：id 用 noteId ?? shareToken，保证在分享会话内稳定、不会每次 re-render 变化（否则编辑器会 re-init）。
  const fakeNoteForEditing = useMemo<Note | null>(() => {
    if (!content) return null;
    return {
      id: content.noteId || shareToken,
      userId: "",
      notebookId: "",
      workspaceId: null,
      title: content.title || "",
      content: content.content || "{}",
      contentText: content.contentText || "",
      isPinned: 0,
      isFavorite: 0,
      isLocked: content.isLocked ? 1 : 0,
      isArchived: 0,
      isTrashed: 0,
      trashedAt: null,
      sortOrder: 0,
      version: content.version || 0,
      createdAt: content.updatedAt,
      updatedAt: content.updatedAt,
      contentFormat: content.contentFormat || "tiptap-json",
      tags: [],
    } as Note;
    // 仅当 noteId/permission 变化时重建；content 的 title/正文 在编辑态下由编辑器自己管理，
    // 避免把 debounce 保存回塞的数据再次喂给编辑器导致光标抖动。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content?.noteId, shareToken, content?.permission, content?.isLocked, content?.contentFormat]);

  useEffect(() => {
    if (!isReadOnlyContent) {
      setOutlineHeadings([]);
      setActiveOutlineId("");
      desktopOutlineItemRefs.current.clear();
      mobileOutlineItemRefs.current.clear();
      return;
    }

    const host = pmRenderRef.current;
    if (!host || !content?.content) {
      setOutlineHeadings([]);
      setActiveOutlineId("");
      return;
    }

    const usedIds = new Set<string>();
    const headings = Array.from(host.querySelectorAll<HTMLHeadingElement>("h1, h2, h3, h4, h5, h6"))
      .map((heading, index) => {
        const level = Number(heading.tagName.slice(1)) || 1;
        const currentId = heading.id.trim();
        let id = currentId || `shared-heading-${index}`;
        let fallbackIndex = index;
        while (usedIds.has(id)) {
          id = `shared-heading-${fallbackIndex++}`;
        }
        usedIds.add(id);
        if (heading.id !== id) heading.id = id;
        return {
          id,
          level,
          text: heading.textContent?.trim() || `H${level}`,
        };
      });

    setOutlineHeadings((prev) => {
      const unchanged =
        prev.length === headings.length &&
        prev.every((item, index) => {
          const next = headings[index];
          return item.id === next.id && item.level === next.level && item.text === next.text;
        });
      return unchanged ? prev : headings;
    });
    setActiveOutlineId((prev) => headings.some((heading) => heading.id === prev) ? prev : headings[0]?.id || "");
  }, [content?.content, isReadOnlyContent]);

  useEffect(() => {
    const root = pageScrollRef.current;
    if (!root || outlineHeadings.length === 0 || !isReadOnlyContent) return;

    let rafId = 0;
    const updateActiveHeading = () => {
      rafId = 0;
      const rootTop = root.getBoundingClientRect().top;
      const activationLine = rootTop + SHARE_HEADER_OFFSET_PX + 24;
      let nextActive = outlineHeadings[0]?.id || "";

      for (const heading of outlineHeadings) {
        const el = document.getElementById(heading.id);
        if (!el) continue;
        if (el.getBoundingClientRect().top <= activationLine) {
          nextActive = heading.id;
        } else {
          break;
        }
      }

      setActiveOutlineId((prev) => (prev === nextActive ? prev : nextActive));
    };
    const scheduleUpdate = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(updateActiveHeading);
    };

    scheduleUpdate();
    root.addEventListener("scroll", scheduleUpdate, { passive: true });
    window.addEventListener("resize", scheduleUpdate);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      root.removeEventListener("scroll", scheduleUpdate);
      window.removeEventListener("resize", scheduleUpdate);
    };
  }, [outlineHeadings, isReadOnlyContent]);

  useEffect(() => {
    if (!activeOutlineId) return;
    const keepVisible = (
      container: HTMLDivElement | null,
      item: HTMLButtonElement | undefined
    ) => {
      if (!container || !item) return;
      const containerRect = container.getBoundingClientRect();
      const itemRect = item.getBoundingClientRect();
      if (itemRect.top < containerRect.top) {
        container.scrollTop -= containerRect.top - itemRect.top;
      } else if (itemRect.bottom > containerRect.bottom) {
        container.scrollTop += itemRect.bottom - containerRect.bottom;
      }
    };

    keepVisible(desktopOutlineScrollRef.current, desktopOutlineItemRefs.current.get(activeOutlineId));
    keepVisible(mobileOutlineScrollRef.current, mobileOutlineItemRefs.current.get(activeOutlineId));
  }, [activeOutlineId]);

  useEffect(() => {
    if (isReadOnlyContent && outlineHeadings.length > 0) return;
    setIsMobileOutlineOpen(false);
  }, [isReadOnlyContent, outlineHeadings.length]);

  useEffect(() => {
    if (!isMobileOutlineOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setIsMobileOutlineOpen(false);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isMobileOutlineOpen]);

  const handleOutlineSelect = useCallback((headingId: string, closeMobile = false) => {
    const target = document.getElementById(headingId);
    if (!target) return;
    setActiveOutlineId(headingId);
    if (closeMobile) setIsMobileOutlineOpen(false);
    target.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);


  // 分享页内的复制代码按钮事件委托，以及 mailto/tel 链接拦截、图片预览
  const handleSharedContentClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;

    // ---- 0. 点击图片时打开 lightbox 预览 ----
    const img = target.closest("img") as HTMLImageElement | null;
    if (img && img.closest(".shared-note-content")) {
      e.preventDefault();
      const root = img.closest(".shared-note-content");
      const elements = Array.from(root?.querySelectorAll<HTMLImageElement>("img") || []);
      const images = elements
        .map<FullscreenImageItem>((item) => ({
          src: item.currentSrc || item.src || item.getAttribute("src") || "",
          alt: item.alt || "",
        }))
        .filter((item) => !!item.src);
      setImageViewer({
        images: images.length ? images : [{ src: img.currentSrc || img.src, alt: img.alt || "" }],
        initialIndex: Math.max(0, elements.indexOf(img)),
      });
      return;
    }

    // ---- 1. 拦截 mailto: / tel: / sms: 等会唤起系统客户端的链接 ----
    // 笔记里常会出现邮箱地址（作者信息、联系方式等），autolink 后变成
    // <a href="mailto:xxx">；用户在阅读时若误点，会直接唤起邮件客户端，
    // 非常打断体验。改为阻止默认行为，把地址写入剪贴板并 toast 提示。
    const anchor = target.closest("a") as HTMLAnchorElement | null;
    if (anchor) {
      const href = anchor.getAttribute("href") || "";
      const lower = href.toLowerCase();
      // ---- 1a. 脚注跳转：`<a href="#fn-id" data-footnote-jump>` 或
      //          `<a href="#fnref-id" data-footnote-back>` ----
      // 阻止默认的 hash 跳转（会刷新 URL 且无平滑动画），改为手动滚动 + 高亮
      const fnJump = anchor.getAttribute("data-footnote-jump");
      const fnBack = anchor.getAttribute("data-footnote-back");
      if (fnJump || fnBack) {
        e.preventDefault();
        const id = fnJump || fnBack || "";
        const targetId = fnJump ? `fn-${id}` : `fnref-${id}`;
        // 使用 getElementById 比 querySelector + CSS.escape 更稳，identifier
        // 在生成 HTML 时已经过 escapeHtml 但作为 id 选择器仍可能不合法
        const dest = document.getElementById(targetId);
        if (dest) {
          dest.scrollIntoView({ behavior: "smooth", block: "center" });
          dest.classList.add("shared-footnote-flash");
          window.setTimeout(
            () => dest.classList.remove("shared-footnote-flash"),
            1200
          );
        }
        return;
      }
      if (lower.startsWith("mailto:") || lower.startsWith("tel:") || lower.startsWith("sms:")) {
        e.preventDefault();
        // 去掉协议头展示更友好的明文
        const plain = href.replace(/^(mailto:|tel:|sms:)/i, "").split("?")[0];
        const label = lower.startsWith("mailto:") ? i18n.t("sharedReader.email") : lower.startsWith("tel:") ? i18n.t("sharedReader.phone") : i18n.t("sharedReader.number");
        try {
          if (navigator.clipboard && window.isSecureContext) {
            navigator.clipboard.writeText(plain).then(
              () => toast.success(i18n.t("sharedReader.copiedContact", { label, value: plain })),
              () => toast.info(i18n.t("sharedReader.contactInfo", { label, value: plain })),
            );
          } else {
            toast.info(i18n.t("sharedReader.contactInfo", { label, value: plain }));
          }
        } catch {
          toast.info(i18n.t("sharedReader.contactInfo", { label, value: plain }));
        }
        return;
      }

      if (isExternalHttpLink(href)) {
        e.preventDefault();
        window.open(normalizeExternalHref(href), "_blank", "noopener,noreferrer");
        return;
      }
    }

    // ---- 2. 代码块复制按钮 ----
    const btn = target.closest("[data-copy-code]") as HTMLElement | null;
    if (!btn) return;
    e.preventDefault();
    const wrapper = btn.closest(".shared-code-block") as HTMLElement | null;
    const codeEl = wrapper?.querySelector("code");
    const text = codeEl?.textContent ?? "";
    const done = () => {
      btn.setAttribute("data-copied", "1");
      setTimeout(() => btn.removeAttribute("data-copied"), 1500);
    };
    try {
      if (navigator.clipboard && window.isSecureContext) {
        navigator.clipboard.writeText(text).then(done).catch(() => {});
      } else {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand("copy"); done(); } finally { document.body.removeChild(ta); }
      }
    } catch (err) {
      console.error("复制代码失败:", err);
    }
  }, []);

  // 加载中
  if (loading) {
    return (
      <div className="relative min-h-screen flex items-center justify-center overflow-hidden bg-gradient-to-br from-slate-50 via-indigo-50/40 to-sky-50/50 dark:from-[#070a12] dark:via-[#0b1020] dark:to-[#0a1322]">
        <div className="relative flex flex-col items-center gap-3 rounded-3xl border border-white/75 bg-white/82 px-8 py-6 shadow-xl backdrop-blur-2xl dark:border-white/[0.09] dark:bg-zinc-900/75">
          <Loader2 size={24} className="animate-spin text-indigo-500" />
          <p className="text-sm font-medium text-zinc-500 dark:text-zinc-400">{t("sharedReader.loading")}</p>
        </div>
      </div>
    );
  }

  // 错误
  if (error) {
    return (
      <div className="relative min-h-screen flex items-center justify-center overflow-hidden bg-gradient-to-br from-slate-50 via-indigo-50/40 to-sky-50/50 px-4 dark:from-[#070a12] dark:via-[#0b1020] dark:to-[#0a1322]">
        <div className="relative flex w-full max-w-sm flex-col items-center gap-4 overflow-hidden rounded-[28px] border border-white/75 bg-white/85 p-7 text-center shadow-[0_24px_64px_-20px_rgba(15,23,42,0.16)] backdrop-blur-2xl dark:border-white/[0.09] dark:bg-zinc-900/78">
          <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-transparent via-rose-500/55 to-transparent" />
          <div className="w-14 h-14 rounded-2xl bg-rose-500/12 ring-1 ring-inset ring-rose-500/20 flex items-center justify-center">
            <AlertCircle size={28} className="text-rose-500" />
          </div>
          <div>
            <h2 className="text-base font-bold tracking-tight text-zinc-900 dark:text-zinc-100 mb-1">{t("sharedReader.cannotAccess")}</h2>
            <p className="text-sm text-zinc-500 dark:text-zinc-400">{localizedSharedError(error)}</p>
          </div>
          <a
            href="/"
            className="inline-flex items-center justify-center rounded-xl border border-zinc-200/80 bg-white/90 px-4 py-2 text-sm font-medium text-indigo-600 shadow-sm transition-all hover:-translate-y-[1px] hover:border-indigo-300 hover:text-indigo-700 dark:border-white/10 dark:bg-zinc-800/80 dark:text-indigo-300"
          >
            {t("sharedReader.backHome")}
          </a>
        </div>
      </div>
    );
  }

  // 密码验证页
  if (needPassword) {
    return (
      <div className="relative min-h-screen flex items-center justify-center overflow-hidden bg-gradient-to-br from-slate-50 via-indigo-50/40 to-sky-50/50 px-4 dark:from-[#070a12] dark:via-[#0b1020] dark:to-[#0a1322]">
        <div className="pointer-events-none fixed inset-0 overflow-hidden" aria-hidden="true">
          <div className="absolute -top-36 -left-24 h-96 w-96 rounded-full bg-indigo-400/16 blur-3xl dark:bg-indigo-500/22" />
          <div className="absolute -bottom-36 -right-24 h-96 w-96 rounded-full bg-amber-400/12 blur-3xl dark:bg-violet-500/16" />
        </div>
        <div className="relative w-full max-w-sm mx-auto">
          <div className="relative overflow-hidden rounded-[28px] border border-white/75 bg-white/85 p-7 shadow-[0_24px_64px_-20px_rgba(15,23,42,0.16)] backdrop-blur-2xl dark:border-white/[0.09] dark:bg-zinc-900/78 dark:shadow-[0_28px_72px_-16px_rgba(0,0,0,0.68)]">
            <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-transparent via-amber-500/60 to-transparent" />
            <div className="flex flex-col items-center mb-6">
              <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-amber-500/18 to-orange-500/15 ring-1 ring-inset ring-amber-500/25 shadow-sm flex items-center justify-center mb-3.5">
                <Lock size={26} className="text-amber-500 dark:text-amber-400" />
              </div>
              <h2 className="text-base font-bold tracking-tight text-zinc-900 dark:text-zinc-100">{t("sharedReader.passwordRequired")}</h2>
              {shareInfo && (
                <p className="text-xs text-zinc-500 mt-1.5">
                  <span className="font-semibold text-zinc-700 dark:text-zinc-300">{t("sharedReader.noteSharedBy", { name: shareInfo.ownerName })}</span>
                </p>
              )}
              {shareInfo?.noteTitle && (
                <p className="text-xs text-zinc-400 mt-0.5 truncate max-w-[240px]">「{shareInfo.noteTitle}」</p>
              )}
            </div>

            <div className="space-y-3">
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={t("sharedReader.passwordPlaceholder")}
                autoFocus
                className="w-full h-10 px-4 text-sm rounded-xl border border-zinc-200/85 bg-white/80 text-zinc-800 placeholder:text-zinc-400 shadow-inner shadow-black/[0.02] transition-all focus:outline-none focus:ring-4 focus:ring-indigo-500/15 focus:border-indigo-500 dark:border-white/10 dark:bg-zinc-950/55 dark:text-zinc-200"
              />
              {passwordError && (
                <p className="text-xs text-rose-500 text-center">{localizedSharedError(passwordError)}</p>
              )}
              <Button
                onClick={handleVerify}
                disabled={!password.trim() || verifying}
                className="w-full h-10 rounded-xl bg-gradient-to-r from-indigo-600 via-indigo-500 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-semibold shadow-md shadow-indigo-500/25"
              >
                {verifying ? <Loader2 size={16} className="animate-spin mr-1.5" /> : null}
                {verifying ? t("sharedReader.verifying") : t("sharedReader.confirmAccess")}
              </Button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // 显示分享内容
  if (!content) return null;

  const showOutline = isReadOnlyContent && outlineHeadings.length > 0;
  const showDesktopOutline = showOutline && isDesktopOutlineOpen;
  const renderOutlineItems = (
    itemRefs: React.MutableRefObject<Map<string, HTMLButtonElement>>,
    closeMobileOnSelect = false
  ) => outlineHeadings.map((heading) => {
    const active = heading.id === activeOutlineId;
    return (
      <button
        key={heading.id}
        ref={(node) => {
          if (node) itemRefs.current.set(heading.id, node);
          else itemRefs.current.delete(heading.id);
        }}
        type="button"
        aria-current={active ? "true" : undefined}
        title={heading.text}
        onClick={() => handleOutlineSelect(heading.id, closeMobileOnSelect)}
        className={cn(
          "shared-note-outline-item",
          active && "shared-note-outline-item-active",
          heading.level === 1 && "font-semibold text-zinc-800 dark:text-zinc-100",
          heading.level > 1 && "text-zinc-500 dark:text-zinc-400"
        )}
        style={{ paddingLeft: `${(heading.level - 1) * 12 + 12}px` }}
      >
        <span className="shared-note-outline-dot" />
        <span className="truncate">{heading.text}</span>
      </button>
    );
  });

  return (
    <div
      ref={pageScrollRef}
      className="min-h-screen bg-gradient-to-b from-slate-50 via-zinc-50/95 to-indigo-50/35 dark:from-[#070a12] dark:via-[#0b0f1a] dark:to-[#0d1324] overflow-y-auto"
      style={{ height: "100vh", "--share-header-offset": `${SHARE_HEADER_OFFSET_PX}px` } as React.CSSProperties}
    >
      {/* 顶部信息栏 */}
      <header className="sticky top-0 z-10 bg-white/80 dark:bg-zinc-900/78 backdrop-blur-2xl border-b border-zinc-200/75 dark:border-white/[0.08]">
        <div className={cn(sharePageWidthClass(siteConfig.sharePageWidth), "mx-auto px-4 py-3 flex items-center justify-between gap-3")}>
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-indigo-500/18 via-sky-500/12 to-violet-500/18 ring-1 ring-inset ring-indigo-500/20 shadow-sm flex items-center justify-center shrink-0">
              <FileText size={16} className="text-indigo-600 dark:text-indigo-300" />
            </div>
            <div className="min-w-0">
              <h1 className="text-sm font-bold tracking-tight text-zinc-900 dark:text-zinc-100 truncate">
                {content.title || t("sharedReader.untitledNote")}
              </h1>
              {shareInfo && (
                <p className="text-[11px] text-zinc-400">
                  <span className="font-medium text-zinc-600 dark:text-zinc-300">{t("sharedReader.sharedBy", { name: shareInfo.ownerName })}</span>
                  {content.updatedAt && (
                    <> · {t("sharedReader.updatedAt", { date: formatAppDate(content.updatedAt) })}</>
                  )}
                </p>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {showOutline && (
              <button
                type="button"
                onClick={() => setIsMobileOutlineOpen(true)}
                className="lg:hidden flex items-center gap-1.5 px-2.5 py-1 text-[10px] font-medium rounded-xl border border-zinc-200/80 bg-white/85 text-zinc-600 shadow-sm hover:text-zinc-900 dark:border-white/10 dark:bg-zinc-800/80 dark:text-zinc-300 dark:hover:text-zinc-100 transition-all"
                aria-haspopup="dialog"
                aria-expanded={isMobileOutlineOpen}
              >
                <ListTree size={12} />
                {t("sharedReader.outline")}
              </button>
            )}
            {/* 更新提示 */}
            {hasUpdate && (
              <button
                onClick={handleRefresh}
                className="flex items-center gap-1.5 px-2.5 py-1 text-[10px] rounded-full bg-sky-500/12 text-sky-600 ring-1 ring-inset ring-sky-500/20 hover:bg-sky-500/20 dark:text-sky-300 transition-colors font-semibold"
              >
                <RefreshCw size={11} />
                {t("sharedReader.newVersion")}
              </button>
            )}
            {/* 评论按钮 */}
            {shareInfo && shareInfo.permission !== "view" && (
              <button
                onClick={() => setShowComments(!showComments)}
                aria-label={t("sharedReader.toggleComments")}
                className={cn(
                  "flex items-center gap-1 px-2.5 py-1 text-[10px] font-medium rounded-xl transition-all",
                  showComments ? "bg-indigo-500/12 text-indigo-600 ring-1 ring-inset ring-indigo-500/20 dark:text-indigo-300" : "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                )}
              >
                <MessageCircle size={12} />
                {comments.length > 0 && <span>{comments.length}</span>}
              </button>
            )}

            {/* 访客编辑：入口按钮 / 昵称徽章 / 保存状态
                permission === 'edit'      ：访客填昵称即可编辑
                permission === 'edit_auth' ：必须登录；点击编辑后若未登录会被后端 401，
                                              前端在 handleGuestSave 里捕获 LOGIN_REQUIRED 跳登录页 */}
            {(content.permission === "edit" || content.permission === "edit_auth") && !content.isLocked && (
              <>
                {isEditing ? (
                  <>
                    {/* 当前昵称小标签：
                        - 作者本人：显示"作者"徽章，不可改（点也没意义）
                        - 访客：可点击修改 */}
                    {isOwnerViewing ? (
                      <span className="hidden sm:flex items-center gap-1 px-2.5 py-1 text-[10px] font-medium rounded-xl bg-indigo-500/12 text-indigo-600 ring-1 ring-inset ring-indigo-500/20 dark:text-indigo-300" title={t("sharedReader.ownerTitle")}>
                        <UserCircle2 size={11} />
                        <span>{t("sharedReader.authorBadge", { name: viewerDisplayName || t("sharedReader.author") })}</span>
                      </span>
                    ) : (
                      guestName && (
                        <span className="hidden sm:flex items-center gap-1 px-2.5 py-1 text-[10px] rounded-xl bg-zinc-100 dark:bg-zinc-800 text-zinc-500" title={t("sharedReader.changeNickname")}>
                          <UserCircle2 size={11} />
                          <button
                            onClick={() => { setNicknameDraft(guestName); setNicknameError(""); setShowNicknameModal(true); }}
                            className="hover:text-zinc-700 dark:hover:text-zinc-300"
                          >
                            {guestName}
                          </button>
                        </span>
                      )
                    )}
                    {/* 保存状态 */}
                    <span className={cn(
                      "flex items-center gap-1 px-2.5 py-1 text-[10px] rounded-xl font-semibold",
                      saveStatus === "saving" && "bg-amber-500/12 text-amber-600 dark:text-amber-300",
                      saveStatus === "saved" && "bg-emerald-500/12 text-emerald-600 dark:text-emerald-300",
                      saveStatus === "error" && "bg-rose-500/12 text-rose-600 dark:text-rose-300",
                      saveStatus === "idle" && "bg-zinc-100 dark:bg-zinc-800 text-zinc-400",
                    )}>
                      {saveStatus === "saving" && <><Loader2 size={11} className="animate-spin" />{t("sharedReader.saving")}</>}
                      {saveStatus === "saved" && <><Check size={11} />{t("sharedReader.saved")}</>}
                      {saveStatus === "error" && <><AlertCircle size={11} />{t("sharedReader.saveFailed")}</>}
                      {saveStatus === "idle" && <>{t("sharedReader.ready")}</>}
                    </span>
                  </>
                ) : (
                  <button
                    onClick={handleStartEditing}
                    className="flex items-center gap-1.5 px-3 py-1.5 text-[11px] rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-semibold shadow-sm shadow-indigo-500/25 transition-all hover:-translate-y-[1px] active:translate-y-[0.5px]"
                  >
                    <Edit3 size={11} />
                    {t("sharedReader.startEditing")}
                  </button>
                )}
              </>
            )}

            <span className="px-2.5 py-1 text-[10px] rounded-full bg-indigo-500/12 text-indigo-600 ring-1 ring-inset ring-indigo-500/20 dark:text-indigo-300 font-semibold">
              {content.permission === "view"
                ? t("sharedReader.readOnly")
                : content.permission === "edit"
                ? t("sharedReader.editable")
                : content.permission === "edit_auth"
                ? t("sharedReader.editableAuth")
                : t("sharedReader.canComment")}
            </span>
          </div>
        </div>
        {/* 保存失败时的错误提示条 */}
        {saveStatus === "error" && saveError && (
          <div className={cn(sharePageWidthClass(siteConfig.sharePageWidth), "mx-auto px-4 pb-2 -mt-1")}>
            <p className="text-[11px] text-rose-500 flex items-center gap-1">
              <AlertCircle size={11} />
              {localizedSharedError(saveError)}
            </p>
          </div>
        )}
      </header>

      {siteConfig.shareBannerEnabled && siteConfig.shareBannerImage && (
        <div className={cn(sharePageWidthClass(siteConfig.sharePageWidth), "mx-auto px-4 pt-6")} data-shared-note-banner="">
          <div className="aspect-[3/1] sm:aspect-[4/1] overflow-hidden rounded-2xl ring-1 ring-black/[0.06] shadow-lg dark:ring-white/10">
            <img src={siteConfig.shareBannerImage} alt="" className="h-full w-full object-cover" />
          </div>
        </div>
      )}

      {/* 笔记内容：edit / edit_auth + isEditing 时走 TiptapEditor；否则继续走只读 HTML 渲染 */}
      <main
        className={cn(
          "mx-auto px-4 py-6 sm:py-8",
          sharePageWidthClass(siteConfig.sharePageWidth, showDesktopOutline)
        )}
      >
        <section className="min-w-0 rounded-[24px] border border-zinc-200/75 bg-white/88 px-5 py-6 shadow-[0_14px_40px_-24px_rgba(15,23,42,0.16)] backdrop-blur-md sm:px-9 sm:py-9 dark:border-white/[0.08] dark:bg-zinc-900/72 dark:shadow-[0_20px_56px_-24px_rgba(0,0,0,0.68)]">
          {content.resourceType === "mindmap" && content.mindmapData ? (
            <SharedMindMapPreview
              data={content.mindmapData}
              title={content.title}
              editable={isEditing && (content.permission === "edit" || content.permission === "edit_auth")}
              saving={saveStatus === "saving"}
              onSave={handleGuestMindMapSave}
            />
          ) : content.noteType === "excel" && content.excelData ? (
            <ExcelWorkbookPreview data={content.excelData} title={content.title} />
          ) : isEditing && (content.permission === "edit" || content.permission === "edit_auth") && fakeNoteForEditing ? (
            <div className="shared-note-editor">
              <React.Suspense fallback={<div role="status">{t("sharedReader.editorLoading")}</div>}>
                {content.contentFormat === "plaintext" ? <PlainTextEditor key={fakeNoteForEditing.id} note={fakeNoteForEditing} onUpdate={handleGuestSave} editable={!content.isLocked} isGuest /> : <TiptapEditor
                  note={fakeNoteForEditing}
                  onUpdate={handleGuestSave}
                  editable={!content.isLocked}
                  isGuest
                />}
              </React.Suspense>
            </div>
          ) : content.contentFormat === "plaintext" ? (
            <pre className="whitespace-pre-wrap break-words text-tx-primary" style={{ fontFamily: "inherit" }}>{content.content}</pre>
          ) : detectFormat(content.content) === "md" ? (
            // 新编辑器保存的 Markdown：用 react-markdown 渲染
            <div
              ref={pmRenderRef}
              className="shared-note-content prose prose-sm dark:prose-invert max-w-none
                prose-headings:text-zinc-800 dark:prose-headings:text-zinc-200
                prose-p:text-zinc-600 dark:prose-p:text-zinc-300
                prose-a:text-indigo-500
                prose-code:text-indigo-600 dark:prose-code:text-indigo-400
                prose-blockquote:border-indigo-300 dark:prose-blockquote:border-indigo-700
                prose-pre:bg-zinc-900 prose-pre:text-zinc-100
                prose-img:rounded-lg prose-img:border prose-img:border-zinc-200 dark:prose-img:border-zinc-800"
              onClick={handleSharedContentClick}
            >
              <ReactMarkdown
                remarkPlugins={[remarkGfm, remarkPreserveLineBreaks]}
                // rehype-raw 让 raw HTML（math 占位）能透传过 mdast→hast 阶段，
                // 否则 ReactMarkdown 默认会丢弃 raw HTML 节点。
                // SEC-XSS-01-C: rehype-raw 后接 rehype-sanitize，防止 raw HTML 中的 XSS
                rehypePlugins={[rehypeRaw, [
                  rehypeSanitize,
                  {
                    tagNames: [
                      "h1", "h2", "h3", "h4", "h5", "h6",
                      "p", "br", "hr", "div", "span", "section", "article",
                      "blockquote", "pre", "code",
                      "ul", "ol", "li", "dl", "dt", "dd",
                      "table", "thead", "tbody", "tfoot", "tr", "th", "td", "colgroup", "col",
                      "a", "strong", "em", "b", "i", "u", "s", "sub", "sup", "mark", "small",
                      "img", "video", "source", "audio", "picture",
                      "details", "summary", "figure", "figcaption",
                      "abbr", "kbd", "var", "samp", "del", "ins", "time", "address",
                    ],
                    attributes: {
                      "*": [
                        "className", "id", "title", "dir", "lang", "style",
                        "dataMermaidSource", "dataMathSource", "dataMathSourceMd",
                        "dataFootnoteId", "dataRendered", "dataWidth", "dataSharedMindmapId",
                      ],
                      "a": ["href", "target", "rel", "name"],
                      "img": ["src", "alt", "width", "height", "loading", "referrerpolicy"],
                      "video": ["src", "controls", "width", "height", "preload", "poster"],
                      "source": ["src", "type"],
                      "audio": ["src", "controls", "preload"],
                      // rehype 使用驼峰属性名，写成小写不会匹配
                      "td": ["colSpan", "rowSpan"],
                      "th": ["colSpan", "rowSpan", "scope"],
                      "blockquote": ["cite"],
                      "code": ["className"],
                      "time": ["datetime"],
                      "input": [["disabled", true], ["type", "checkbox"]],
                    },
                    protocols: {
                      href: ["http", "https", "mailto", "note"],
                      src: ["http", "https"],
                    },
                  },
                ]]}
                components={{
                  a({ href, children, ...props }: any) {
                    const rawHref = String(href || "");
                    const isExternal = isExternalHttpLink(rawHref);
                    return (
                      <a
                        {...props}
                        href={rawHref}
                        target={isExternal ? "_blank" : props.target}
                        rel={isExternal ? "noopener noreferrer" : props.rel}
                      >
                        {children}
                      </a>
                    );
                  },
                  // 拦截 mermaid 围栏代码块：react-markdown 把 ```mermaid 渲染成
                  // <pre><code class="language-mermaid">...</code></pre>。我们识别
                  // 出 language-mermaid 后用 MermaidView 直接出 SVG，其它语言保持
                  // 默认行为（依赖 prose 样式）。
                  code({ inline, className, children, ...props }: any) {
                    const langMatch = /language-([\w-]+)/.exec(className || "");
                    const lang = langMatch?.[1] || "";
                    if (!inline && isMermaidLang(lang)) {
                      return <MermaidView source={String(children).replace(/\n$/, "")} debounceMs={0} />;
                    }
                    return (
                      <code className={className} {...props}>
                        {children}
                      </code>
                    );
                  },
                  // 图片：有 width 时输出 inline style 控制缩放宽度
                  audio({ src, node }) {
                    const sourceNode = node?.children?.find((child) => child.type === "element" && child.tagName === "source");
                    const source = String(src || (sourceNode?.type === "element" ? sourceNode.properties?.src : "") || "");
                    return <VoiceMemoAudio src={source} />;
                  },
                  img({ src, alt, ...imgProps }: any) {
                    const resolvedSrc = resolveAttachmentUrl(String(src || ""));
                    const rawW = imgProps?.width || imgProps?.["data-width"];
                    const w = typeof rawW === "number" && rawW > 0
                      ? Math.round(rawW)
                      : typeof rawW === "string" && /^\d+(?:\.\d+)?$/.test(rawW.trim())
                        ? Math.round(Number(rawW))
                        : null;
                    if (/\/(?:api|publicapi)\/attachments\//.test(String(src || ""))) {
                      return <span className="inline-block max-w-full" style={{ width: w ? `${w}px` : undefined }}>
                        <AttachmentPhotoPreview url={String(src)} filename={String(alt || t("sharedReader.photo"))} imgMaxHeightClass="max-h-none" />
                      </span>;
                    }
                    return (
                      <span className="relative inline-block max-w-full">
                      <img
                        {...imgProps}
                        src={resolvedSrc}
                        alt={String(alt || "")}
                        width={w || undefined}
                        style={{
                          display: "inline-block",
                          width: w ? `${w}px` : undefined,
                          maxWidth: "100%",
                          height: "auto",
                          cursor: "zoom-in",
                          verticalAlign: "middle",
                          borderRadius: "8px",
                          margin: "0.25rem 0.375rem",
                        }}
                      />
                      <MotionPhotoOverlay source={String(src || "")} />
                      </span>
                    );
                  },
                }}
              >
                {preprocessMarkdownMath(
                  preprocessMarkdownFootnotes(
                    sharedMarkdownForDisplay,
                    computeFootnoteOrderFromMarkdown(sharedMarkdownForDisplay)
                  )
                )}
              </ReactMarkdown>
            </div>
          ) : (
            <>
            <div
              ref={pmRenderRef}
              className="shared-note-content prose prose-sm dark:prose-invert max-w-none
                prose-headings:text-zinc-800 dark:prose-headings:text-zinc-200
                prose-p:text-zinc-600 dark:prose-p:text-zinc-300
                prose-a:text-indigo-500
                prose-code:text-indigo-600 dark:prose-code:text-indigo-400
                prose-blockquote:border-indigo-300 dark:prose-blockquote:border-indigo-700"
              onClick={handleSharedContentClick}
              // SEC-XSS-01-C: sanitizeForShare 防止 stored XSS（H1 修复）
              dangerouslySetInnerHTML={{ __html: sharedHtmlForDisplay }}
            />
            <SharedPhotoMotionBridge rootRef={pmRenderRef} revision={content.content} />
            </>
          )}
        </section>

        {showDesktopOutline && (
          <aside className="shared-note-outline hidden lg:block">
            <div className="shared-note-outline-header">
              <div className="flex items-center gap-2 min-w-0">
                <ListTree size={14} className="text-indigo-500" />
                <span className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">{t("sharedReader.outline")}</span>
              </div>
              <button
                type="button"
                onClick={() => setIsDesktopOutlineOpen(false)}
                className="shared-note-outline-collapse"
                aria-label={t("sharedReader.collapseOutline")}
              >
                {t("sharedReader.collapse")}
              </button>
            </div>
            <div ref={desktopOutlineScrollRef} className="shared-note-outline-scroll py-2">
              {renderOutlineItems(desktopOutlineItemRefs)}
            </div>
          </aside>
        )}
      </main>

      {showOutline && !isDesktopOutlineOpen && (
        <button
          type="button"
          onClick={() => setIsDesktopOutlineOpen(true)}
          className="shared-note-outline-floating hidden lg:flex"
          aria-label={t("sharedReader.expandOutline")}
        >
          <ListTree size={14} />
          {t("sharedReader.outline")}
        </button>
      )}

      {showOutline && isMobileOutlineOpen && (
        <div
          className="shared-note-outline-mobile lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label={t("sharedReader.outline")}
          onClick={() => setIsMobileOutlineOpen(false)}
        >
          <div className="shared-note-outline-mobile-panel" onClick={(event) => event.stopPropagation()}>
            <div className="shared-note-outline-header">
              <div className="flex items-center gap-2 min-w-0">
                <ListTree size={15} className="text-indigo-500" />
                <span className="text-sm font-semibold text-zinc-800 dark:text-zinc-100">{t("sharedReader.outline")}</span>
              </div>
              <button
                type="button"
                onClick={() => setIsMobileOutlineOpen(false)}
                className="shared-note-outline-close"
                aria-label={t("sharedReader.closeOutline")}
              >
                <X size={15} />
              </button>
            </div>
            <div ref={mobileOutlineScrollRef} className="shared-note-outline-scroll shared-note-outline-mobile-scroll py-2">
              {renderOutlineItems(mobileOutlineItemRefs, true)}
            </div>
          </div>
        </div>
      )}

      {/* 评论区域 */}
      {showComments && (
        <div className={cn(sharePageWidthClass(siteConfig.sharePageWidth), "mx-auto px-4 pb-8")}>
          <div className="rounded-[24px] border border-zinc-200/75 bg-white/85 p-5 shadow-sm backdrop-blur-md sm:p-6 dark:border-white/[0.08] dark:bg-zinc-900/72">
            <h3 className="text-sm font-bold text-zinc-800 dark:text-zinc-100 mb-4 flex items-center gap-2">
              <MessageCircle size={16} className="text-indigo-500" />
              {t("sharedReader.comments", { count: comments.length })}
            </h3>

            {/* 评论列表 */}
            {comments.length === 0 ? (
              <p className="text-xs text-zinc-400 mb-4">{t("sharedReader.noComments")}</p>
            ) : (
              <div className="space-y-3 mb-4">
                {comments.map((comment) => (
                  <div key={comment.id} className="rounded-2xl border border-zinc-200/75 bg-zinc-50/75 p-3.5 dark:border-white/[0.07] dark:bg-zinc-950/45">
                    <div className="flex items-center gap-2 mb-1.5">
                      <div className="w-6 h-6 rounded-full bg-gradient-to-br from-indigo-500/20 to-violet-500/20 ring-1 ring-indigo-500/20 flex items-center justify-center text-[10px] font-semibold text-indigo-600 dark:text-indigo-300">
                        {(comment.username || "?")[0]?.toUpperCase()}
                      </div>
                      <span className="text-xs font-semibold text-zinc-700 dark:text-zinc-200">{comment.username || t("sharedReader.anonymous")}</span>
                      <span className="font-mono text-[10px] text-zinc-400">
                        {formatAppDate(comment.createdAt, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                      </span>
                    </div>
                    <p className="text-xs text-zinc-600 dark:text-zinc-300 leading-relaxed whitespace-pre-wrap">{comment.content}</p>
                  </div>
                ))}
              </div>
            )}

            {/* 评论输入 */}
            <div className="flex gap-2">
              <input
                type="text"
                value={newComment}
                onChange={(e) => setNewComment(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); handleSubmitComment(); } }}
                placeholder={t("sharedReader.commentPrompt")}
                className="flex-1 h-10 px-3.5 text-xs rounded-xl border border-zinc-200/85 dark:border-white/10 bg-white/80 dark:bg-zinc-950/55 text-zinc-800 dark:text-zinc-200 placeholder:text-zinc-400 focus:outline-none focus:ring-4 focus:ring-indigo-500/15 focus:border-indigo-500"
              />
              <Button
                onClick={handleSubmitComment}
                aria-label={t("sharedReader.sendComment")}
                disabled={!newComment.trim() || submittingComment}
                size="icon"
                className="h-10 w-10 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white rounded-xl shadow-sm shrink-0"
              >
                {submittingComment ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* 底部 */}
      <footer className="border-t border-zinc-200/75 dark:border-white/[0.08] py-6 text-center">
        <p className="text-xs text-zinc-400 px-4 break-words">
          <Globe size={12} className="inline mr-1" />
          {siteConfig.shareFooterText?.trim() || t("sharedReader.footer")}
        </p>
        <SourceLink />
      </footer>

      {/* 访客昵称输入弹窗：首次点击"开始编辑"或服务端要求昵称时出现 */}
      {showNicknameModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-md px-4"
          onClick={(e) => { if (e.target === e.currentTarget) setShowNicknameModal(false); }}
        >
          <div className="relative w-full max-w-sm overflow-hidden bg-white/90 dark:bg-zinc-900/90 rounded-[28px] shadow-2xl border border-white/75 dark:border-white/10 backdrop-blur-2xl p-7">
            <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-transparent via-indigo-500/60 to-transparent" />
            <div className="flex flex-col items-center mb-5">
              <div className="w-13 h-13 rounded-2xl bg-gradient-to-br from-indigo-500/18 to-sky-500/14 ring-1 ring-inset ring-indigo-500/20 flex items-center justify-center mb-3 p-3">
                <UserCircle2 size={24} className="text-indigo-500 dark:text-indigo-300" />
              </div>
              <h2 className="text-base font-bold tracking-tight text-zinc-900 dark:text-zinc-100">{t("sharedReader.nicknameTitle")}</h2>
              <p className="text-xs text-zinc-500 mt-1 text-center">
                {t("sharedReader.nicknameHint")}
              </p>
            </div>
            <div className="space-y-3">
              <input
                type="text"
                value={nicknameDraft}
                onChange={(e) => { setNicknameDraft(e.target.value); if (nicknameError) setNicknameError(""); }}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); handleConfirmNickname(); } }}
                placeholder={t("sharedReader.nicknameExample")}
                maxLength={32}
                autoFocus
                className="w-full h-10 px-4 text-sm rounded-xl border border-zinc-200/85 dark:border-white/10 bg-white/80 dark:bg-zinc-950/55 text-zinc-800 dark:text-zinc-200 placeholder:text-zinc-400 focus:outline-none focus:ring-4 focus:ring-indigo-500/15 focus:border-indigo-500"
              />
              {nicknameError && (
                <p className="text-xs text-rose-500">{localizedSharedError(nicknameError)}</p>
              )}
              <div className="flex gap-2">
                <Button
                  onClick={() => setShowNicknameModal(false)}
                  variant="ghost"
                  className="flex-1 h-10 rounded-xl text-sm"
                >
                  {t("common.cancel")}
                </Button>
                <Button
                  onClick={handleConfirmNickname}
                  disabled={!nicknameDraft.trim()}
                  className="flex-1 h-10 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-semibold rounded-xl shadow-md shadow-indigo-500/25"
                >
                  {t("sharedReader.startEditing")}
                </Button>
              </div>
              <p className="text-[10px] text-zinc-400 text-center">
                {t("sharedReader.nicknameStored")}
              </p>
            </div>
          </div>
        </div>
      )}

      {imageViewer && (
        <React.Suspense fallback={null}>
          <FullscreenImageViewer
            open
            images={imageViewer.images}
            initialIndex={imageViewer.initialIndex}
            onClose={() => setImageViewer(null)}
          />
        </React.Suspense>
      )}
    </div>
  );
}

export function renderSharedIndentAttribute(node: any): string {
  const indent = normalizeIndentValue(node?.attrs?.indent);
  return indent > 0 ? ` data-indent="${indent}"` : "";
}

/** 单元格合并、背景色与对齐；取值都经过校验，不会把任意字符串写进属性。 */
export function renderSharedCellAttributes(node: { attrs?: Record<string, unknown> | null }): string {
  // 上限与块补丁校验一致
  const span = (name: "colspan" | "rowspan", max: number) => {
    const value = node?.attrs?.[name];
    return typeof value === "number" && Number.isInteger(value) && value > 1 && value <= max ? ` ${name}="${value}"` : "";
  };
  const background = node?.attrs?.backgroundColor;
  const align = node?.attrs?.align;
  const styles = [
    tableCellBackgroundStyle(background),
    align === "left" || align === "center" || align === "right" ? `text-align: ${align}` : null,
  ].filter(Boolean);
  const token = isTableCellBackgroundToken(background) ? ` data-nowen-cell-bg="${background}"` : "";
  return `${span("colspan", 200)}${span("rowspan", 500)}${token}${styles.length ? ` style="${styles.join("; ")}"` : ""}`;
}

/**
 * 将编辑器的 JSON content 渲染为 HTML
 * 如果 content 是 JSON 格式（Tiptap），尝试简单渲染
 * 如果是纯 HTML 字符串，直接返回
 *
 * 注意：此函数会被 dangerouslySetInnerHTML 消费，任何抛出都会让分享页白屏。
 * 因此无论 JSON 解析还是 Tiptap 节点遍历失败，都要兜底返回可显示的文本。
 */
function renderContent(content: string): string {
  if (!content) return "";

  const trimmed = content.trim();

  // 尝试解析 JSON (Tiptap editor JSON format)
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const json = JSON.parse(trimmed);
      if (json && typeof json === "object" && json.type === "doc" && json.content) {
        try {
          return renderTiptapJSON(json);
        } catch (err) {
          console.error("[SharedNoteView] renderTiptapJSON failed, fallback to escaped text:", err);
          return `<p>${escapeHtml(content)}</p>`;
        }
      }
    } catch {
      // 不是合法 JSON，继续当作 HTML / 纯文本处理
    }
  }

  // 如果明显是 HTML（<tag> 开头），直接透传；否则做转义后包一层 <p>
  if (trimmed.startsWith("<") && /<\w+[\s>]/.test(trimmed)) {
    return content;
  }
  return `<p>${escapeHtml(content)}</p>`;
}

/** 简单的 Tiptap JSON → HTML 渲染器 */
export function renderTiptapJSON(doc: any): string {
  if (!doc.content) return "";
  // 预扫文档：建立 footnote identifier → 显示序号映射，供 renderNode 同步读取
  _footnoteOrderMap = computeFootnoteOrderFromTiptap(doc);
  // 顶层：把紧邻的 codeBlock 节点合并为一个，兼容历史笔记里被粘贴 bug 拆散的数据
  const merged: any[] = [];
  for (const node of doc.content) {
    const last = merged[merged.length - 1];
    if (
      node?.type === "codeBlock" &&
      last?.type === "codeBlock" &&
      (last.attrs?.language || null) === (node.attrs?.language || null)
    ) {
      const lastText = (last.content || []).map((c: any) => c.text || "").join("");
      const curText = (node.content || []).map((c: any) => c.text || "").join("");
      const mergedText = lastText + "\n" + curText;
      last.content = mergedText ? [{ type: "text", text: mergedText }] : [];
      continue;
    }
    merged.push(node);
  }
  return merged.map((node: any) => renderNode(node)).join("");
}

/**
 * 分享页 MD 路径专用：把 Markdown 文本里的 `$...$` / `$$...$$` 数学公式
 * 在交给 ReactMarkdown 之前替换成 raw HTML 占位（`<span data-math-source-md=...>`
 * / `<div data-math-source-md=...>`）。配合 rehype-raw 让 ReactMarkdown 透传
 * 这些 HTML 元素，最后由统一的 useEffect 扫描并异步注入 KaTeX。
 *
 * 与 contentFormat.ts 里的 `extractMathPlaceholders` 思路一致，但这里直接
 * 输出 raw HTML（而不是 NUL 占位），因为 ReactMarkdown 不接受非标准占位符。
 *
 * 启发式与编辑器侧一致：
 *   - 先抽块级 `$$...$$`（允许跨行）
 *   - 再抽行内 `$...$`（不允许换行，且前一字符非 `\`，避免 `\$` 转义）
 *   - 在围栏代码块（```...```）内部不处理，避免代码示例里的 `$ ` 被误识别
 */
function preprocessMarkdownMath(md: string): string {
  if (!md) return md;
  // 把 fenced code 段抠出来用占位先保存，处理完 math 再还原。
  // 这一步必须，否则代码示例（如 shell 提示符 `$ ls`）会被吞。
  const codeStash: string[] = [];
  let text = md.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, (m) => {
    const idx = codeStash.push(m) - 1;
    return `\u0000CODE${idx}\u0000`;
  });

  // 块级公式
  text = text.replace(/\$\$([\s\S]+?)\$\$/g, (_m, body) => {
    let encoded = "";
    try {
      encoded = window.btoa(unescape(encodeURIComponent(String(body).trim())));
    } catch {
      encoded = "";
    }
    // 注意：data-math-source-md 与 PM 路径的 data-math-source 区分，避免 useEffect
    // 同时扫到两套占位（PM 路径生成的占位用 data-math-source）。
    // 用 `<div>` 块级 + 前后空行确保被 markdown 当独立块级 HTML。
    return `\n\n<div class="shared-math-block" data-math-source-md="${encoded}" data-math-display="1"></div>\n\n`;
  });

  // 行内公式
  text = text.replace(
    /(^|[^\\$\w])\$([^\s$][^$\n]*?[^\s$]|[^\s$])\$(?=$|[^\w$])/g,
    (_m, pre, body) => {
      let encoded = "";
      try {
        encoded = window.btoa(unescape(encodeURIComponent(String(body))));
      } catch {
        encoded = "";
      }
      return `${pre}<span class="shared-math-inline" data-math-source-md="${encoded}" data-math-display="0"></span>`;
    }
  );

  // 还原代码段
  text = text.replace(/\u0000CODE(\d+)\u0000/g, (_m, idx) => codeStash[Number(idx)] || "");
  return text;
}

/**
 * 分享页 MD 路径专用：把 Markdown 文本里的脚注引用 `[^id]` 与定义 `[^id]: ...`
 * 替换成 raw HTML 占位（`<sup data-footnote-ref>` / `<div data-footnote-def>`），
 * 配合 rehype-raw 让 ReactMarkdown 透传。renderContent 时还要先扫一遍 markdown
 * 决定 identifier → 显示序号映射（按引用出现顺序），随后的 useEffect 再做点击
 * 跳转交互。
 *
 * 与编辑器侧的 `extractFootnotePlaceholders` 思路一致，但这里直接输出 raw HTML
 * （ReactMarkdown 不接受非标准占位符）。
 *
 * 调用方需要先调用 `computeFootnoteOrderFromMarkdown` 拿到序号 map，然后传进来。
 */
function preprocessMarkdownFootnotes(
  md: string,
  orderMap: Record<string, number>
): string {
  if (!md) return md;
  // 保护围栏代码块
  const codeStash: string[] = [];
  let text = md.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, (m) => {
    const idx = codeStash.push(m) - 1;
    return `\u0000FNMDCODE${idx}\u0000`;
  });

  // 抽脚注定义（行首），按行扫
  const lines = text.split("\n");
  const outLines: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = line.match(/^\[\^([A-Za-z0-9_-]+)\]:\s?(.*)$/);
    if (m) {
      const id = m[1];
      const parts: string[] = [m[2] || ""];
      let j = i + 1;
      while (j < lines.length) {
        const nxt = lines[j];
        if (/^(\s{4}|\t)/.test(nxt)) {
          parts.push(nxt.replace(/^(\s{4}|\t)/, ""));
          j++;
        } else if (nxt.trim() === "") {
          if (j + 1 < lines.length && /^(\s{4}|\t)/.test(lines[j + 1])) {
            parts.push("");
            j++;
          } else {
            break;
          }
        } else {
          break;
        }
      }
      const content = parts.join("\n").trim();
      const order = orderMap[id] || 0;
      const encId = String(id).replace(/"/g, "&quot;");
      const encContent = escapeHtml(content);
      // 用 raw HTML 块表示一个脚注定义。前后空行确保 ReactMarkdown 当独立块。
      outLines.push(
        `\n<div class="shared-footnote-def" data-footnote-def="${encId}" data-footnote-order="${order}"><span class="shared-footnote-def-marker"><a href="#fnref-${encId}" class="shared-footnote-back" data-footnote-back="${encId}" title="${escapeHtml(i18n.t("sharedReader.footnoteBack"))}">↩</a><span class="shared-footnote-def-index">${order || "?"}.</span></span><span class="shared-footnote-def-content">${encContent}</span></div>\n`
      );
      i = j - 1;
    } else {
      outLines.push(line);
    }
  }
  text = outLines.join("\n");

  // 抽脚注引用 `[^id]`（保护行内代码）
  const inlineCodeStash: string[] = [];
  text = text.replace(/`[^`\n]+`/g, (m) => {
    const idx = inlineCodeStash.push(m) - 1;
    return `\u0000FNMDICODE${idx}\u0000`;
  });
  text = text.replace(/\[\^([A-Za-z0-9_-]+)\]/g, (_m, id) => {
    const order = orderMap[id] || 0;
    const encId = String(id).replace(/"/g, "&quot;");
    return `<sup class="shared-footnote-ref" id="fnref-${encId}" data-footnote-ref="${encId}" data-footnote-order="${order}"><a href="#fn-${encId}" data-footnote-jump="${encId}">[${order || "?"}]</a></sup>`;
  });
  text = text.replace(/\u0000FNMDICODE(\d+)\u0000/g, (_m, idx) => inlineCodeStash[Number(idx)] || "");
  text = text.replace(/\u0000FNMDCODE(\d+)\u0000/g, (_m, idx) => codeStash[Number(idx)] || "");

  return text;
}

/**
 * 扫描 markdown 文本，按 `[^id]` 引用首次出现顺序生成 identifier → 序号 map。
 * 同步扫描定义里被引用但未在正文显示的脚注（仍然按其在 markdown 中第一次
 * 见到的顺序编号，与 Pandoc 保持一致）。
 */
function computeFootnoteOrderFromMarkdown(md: string): Record<string, number> {
  if (!md) return {};
  // 移除围栏代码块再扫
  const stripped = md.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, "");
  const order: string[] = [];
  // 先扫引用
  const refRe = /\[\^([A-Za-z0-9_-]+)\](?!:)/g;
  let m: RegExpExecArray | null;
  while ((m = refRe.exec(stripped)) !== null) {
    if (!order.includes(m[1])) order.push(m[1]);
  }
  // 再扫定义（兜底：只有定义无引用的也给序号）
  const defRe = /^\[\^([A-Za-z0-9_-]+)\]:/gm;
  while ((m = defRe.exec(stripped)) !== null) {
    if (!order.includes(m[1])) order.push(m[1]);
  }
  const out: Record<string, number> = {};
  order.forEach((id, idx) => (out[id] = idx + 1));
  return out;
}

/**
 * 扫描 Tiptap PM 文档，按 footnoteReference 出现顺序生成序号 map。
 * 用于 PM 路径 renderNode 时统一编号。
 */
function computeFootnoteOrderFromTiptap(doc: any): Record<string, number> {
  const order: string[] = [];
  const walk = (node: any) => {
    if (!node) return;
    if (node.type === "footnoteReference") {
      const id = node.attrs?.identifier || "";
      if (id && !order.includes(id)) order.push(id);
    }
    if (Array.isArray(node.content)) node.content.forEach(walk);
  };
  walk(doc);
  // 兜底：扫一遍 def，让无引用的 def 也有序号
  const walkDefs = (node: any) => {
    if (!node) return;
    if (node.type === "footnoteDefinition") {
      const id = node.attrs?.identifier || "";
      if (id && !order.includes(id)) order.push(id);
    }
    if (Array.isArray(node.content)) node.content.forEach(walkDefs);
  };
  walkDefs(doc);
  const out: Record<string, number> = {};
  order.forEach((id, idx) => (out[id] = idx + 1));
  return out;
}

// 模块级：renderTiptapJSON 入口时填好的序号 map，供 renderNode 同步读取
let _footnoteOrderMap: Record<string, number> = {};

function renderNode(node: any): string {
  if (!node) return "";


  switch (node.type) {
    case "paragraph": {
      const inner = renderChildren(node);
      // Tiptap 空段落渲染为空 <p>，保留段落间距
      return `<p${renderSharedIndentAttribute(node)}>${inner || "<br/>"}</p>`;
    }
    case "heading": {
      const level = node.attrs?.level || 1;
      return `<h${level}${renderSharedIndentAttribute(node)}>${renderChildren(node)}</h${level}>`;
    }
    case "bulletList":
      return `<ul${renderSharedIndentAttribute(node)}>${renderChildren(node)}</ul>`;
    case "orderedList":
      return `<ol${renderSharedIndentAttribute(node)}>${renderChildren(node)}</ol>`;
    case "listItem":
      return `<li>${renderChildren(node)}</li>`;
    case "taskList":
      return `<ul class="task-list"${renderSharedIndentAttribute(node)}>${renderChildren(node)}</ul>`;
    case "taskItem": {
      const checked = node.attrs?.checked ? "checked" : "";
      const status = node.attrs?.checked ? "true" : "false";
      return `<li class="task-item" data-checked="${status}"><input type="checkbox" ${checked} disabled />${renderChildren(node)}</li>`;
    }
    case "codeBlock":
      return renderCodeBlock(node);
    case "mathInline":
    case "mathBlock": {
      // 数学公式：与 mermaid 同套路——renderNode 是同步 string 输出，没法在这
      // 里直接 await katex 渲染，所以先吐占位 + base64 编码的源码，外面的
      // useEffect 扫描后异步注入 KaTeX HTML。
      const latex = node.attrs?.latex || "";
      const display = node.type === "mathBlock";
      let encoded = "";
      try {
        encoded =
          typeof window !== "undefined"
            ? window.btoa(unescape(encodeURIComponent(latex)))
            : Buffer.from(latex, "utf-8").toString("base64");
      } catch {
        encoded = "";
      }
      const tag = display ? "div" : "span";
      const cls = display ? "shared-math-block" : "shared-math-inline";
      return `<${tag} class="${cls}" data-math-source="${encoded}" data-math-display="${display ? "1" : "0"}"><${tag} class="shared-math-loading">$${display ? "$" : ""}${escapeHtml(latex)}$${display ? "$" : ""}</${tag}></${tag}>`;
    }
    case "footnoteReference": {
      const id = node.attrs?.identifier || "";
      const order = _footnoteOrderMap[id] || 0;
      const encId = escapeHtml(id);
      return `<sup class="shared-footnote-ref" id="fnref-${encId}" data-footnote-ref="${encId}" data-footnote-order="${order}"><a href="#fn-${encId}" data-footnote-jump="${encId}">[${order || "?"}]</a></sup>`;
    }
    case "footnoteDefinition": {
      const id = node.attrs?.identifier || "";
      const content = node.attrs?.content || "";
      const order = _footnoteOrderMap[id] || 0;
      const encId = escapeHtml(id);
      return `<div class="shared-footnote-def" id="fn-${encId}" data-footnote-def="${encId}" data-footnote-order="${order}"><span class="shared-footnote-def-marker"><a href="#fnref-${encId}" class="shared-footnote-back" data-footnote-back="${encId}" title="${escapeHtml(i18n.t("sharedReader.footnoteBack"))}">↩</a><span class="shared-footnote-def-index">${order || "?"}.</span></span><span class="shared-footnote-def-content">${escapeHtml(content)}</span></div>`;
    }
    case "blockEmbed": {
      const placeholder = renderSharedMindMapPlaceholder(String(node.attrs?.href || ""));
      return placeholder || "";
    }
    case "blockquote":
      return `<blockquote${renderSharedIndentAttribute(node)}>${renderChildren(node)}</blockquote>`;
    // 高亮块（含文本框）、分栏、折叠块：以前落到 default，只剩里面的段落。
    case "callout":
    case "column_container":
    case "column":
    case "details":
      return renderSharedRichBlock(node, renderChildren) ?? renderChildren(node);
    case "horizontalRule":
      return "<hr />";
    case "image": {
      const src = resolveAttachmentUrl(node.attrs?.src || "");
      const alt = node.attrs?.alt || "";
      const raw = node.attrs?.width;
      const w = typeof raw === "number" && Number.isFinite(raw) && raw > 0
        ? Math.round(raw)
        : typeof raw === "string" && /^\d+(?:\.\d+)?$/.test(raw.trim())
          ? Math.round(Number(raw))
          : null;
      const wAttr = w ? ` width="${w}"` : "";
      const style = w
        ? ` style="width:${w}px;max-width:100%;height:auto"`
        : ` style="max-width:100%;height:auto"`;
      return `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}"${wAttr}${style} />`;
    }
    case "video": {
      if (node.attrs?.kind !== "file") return "";
      // Only render a managed file using the current share grant, never a stored host or iframe.
      const path = getPersistentAttachmentUrl(node.attrs.src) || getPersistentAttachmentUrl(node.attrs.originalUrl);
      if (!path) return "";
      const src = resolveAttachmentUrl(path + "?inline=1");
      if (!src || requiresVerifiedAttachmentAccess(src)) return "";
      return `<video controls preload="metadata" style="max-width:100%" src="${escapeHtml(src)}"></video>`;
    }
    case "voiceMemo": {
      const rawSrc = String(node.attrs?.src || "").trim();
      if (/^(?!https?:)[a-z][a-z\d+.-]*:/i.test(rawSrc)) return "";
      const src = resolveAttachmentUrl(rawSrc);
      const inline = src ? `${src}${src.includes("?") ? "&" : "?"}inline=1` : "";
      return `<audio controls preload="metadata" src="${escapeHtml(inline)}"></audio>`;
    }
    case "table":
      return `<table>${renderChildren(node)}</table>`;
    case "tableRow":
      return `<tr>${renderChildren(node)}</tr>`;
    case "tableHeader":
      return `<th${renderSharedCellAttributes(node)}>${renderChildren(node)}</th>`;
    case "tableCell":
      return `<td${renderSharedCellAttributes(node)}>${renderChildren(node)}</td>`;
    case "text": {
      let text = escapeHtml(node.text || "");
      if (node.marks) {
        for (const mark of node.marks) {
          switch (mark.type) {
            case "bold":
              text = `<strong>${text}</strong>`;
              break;
            case "italic":
              text = `<em>${text}</em>`;
              break;
            case "strike":
              text = `<del>${text}</del>`;
              break;
            case "code":
              text = `<code>${text}</code>`;
              break;
            case "link":
              {
                const href = String(mark.attrs?.href || "");
                const attrs = isExternalHttpLink(href) ? ` target="_blank" rel="noopener noreferrer"` : "";
                text = `<a href="${escapeHtml(href)}"${attrs}>${text}</a>`;
              }
              break;
            case "highlight":
              text = `<mark>${text}</mark>`;
              break;
            case "textStyle": {
              // 字号 / 前景色：渲染为 <span style="font-size:..;color:..">
              // 与编辑器侧 FontSizeExtension 的 renderHTML 输出保持一致
              const styles: string[] = [];
              const fs = mark.attrs?.fontSize;
              const color = mark.attrs?.color;
              if (fs && /^[\d.]+(px|em|rem|%)$/.test(String(fs))) {
                styles.push(`font-size:${fs}`);
              }
              if (color && /^[#a-zA-Z0-9(),.\s%]+$/.test(String(color))) {
                styles.push(`color:${color}`);
              }
              if (styles.length) {
                text = `<span style="${escapeHtml(styles.join(";"))}">${text}</span>`;
              }
              break;
            }
          }
        }
      }
      return text;
    }
    case "hardBreak":
      return "<br />";
    default:
      return renderChildren(node);
  }
}

function renderChildren(node: any): string {
  if (!node.content) return node.text || "";
  return node.content.map((child: any) => renderNode(child)).join("");
}

/**
 * 渲染代码块，视觉与编辑器内的 CodeBlockView 一致：
 *   - mac 风格三色小圆点 + 语言徽章
 *   - 右上角复制按钮（由 onClick 事件委托处理）
 *   - 暗色代码区 + 等宽字体
 *
 * 特殊处理 mermaid：分享页 PM 路径整段是 dangerouslySetInnerHTML 输出，
 * 没法直接渲染 React 子树，所以这里只输出一个带 `data-mermaid-source`
 * 的占位 div + 原始源码（base64 编码避免 HTML 注入冲突）。
 * 真正的 SVG 由 useEffect 扫描后用 renderMermaid 注入。
 */
function renderCodeBlock(node: any): string {
  const rawLang = node.attrs?.language;
  const langLabel = !rawLang || rawLang === "auto" ? "auto" : String(rawLang).toLowerCase();
  const codeText = (node.content || []).map((c: any) => c.text || "").join("");

  // mermaid 分支：输出占位让外层异步注入 SVG
  if (isMermaidLang(langLabel)) {
    // base64 编码源码，避免双引号、& 等字符破坏属性
    let encoded = "";
    try {
      encoded =
        typeof window !== "undefined"
          ? window.btoa(unescape(encodeURIComponent(codeText)))
          : Buffer.from(codeText, "utf-8").toString("base64");
    } catch {
      encoded = "";
    }
    return `
<div class="shared-mermaid-block" data-mermaid-source="${encoded}">
  <div class="shared-mermaid-loading">${escapeHtml(i18n.t("sharedReader.mermaidLoading"))}</div>
</div>
`.trim();
  }

  const languageClass = langLabel && langLabel !== "auto" ? ` language-${escapeHtml(langLabel)}` : "";

  // Code stays readable while the optional syntax highlighter downloads.
  const highlighted = escapeHtml(codeText);

  return `
<div class="shared-code-block"${renderSharedIndentAttribute(node)}>
  <div class="shared-code-toolbar">
    <div class="shared-code-toolbar-left">
      <span class="shared-code-dots">
        <span class="shared-code-dot" style="background:#ff5f57"></span>
        <span class="shared-code-dot" style="background:#febc2e"></span>
        <span class="shared-code-dot" style="background:#28c840"></span>
      </span>
      <span class="shared-code-lang">${escapeHtml(langLabel)}</span>
    </div>
    <button type="button" class="shared-code-copy" data-copy-code aria-label="${escapeHtml(i18n.t("sharedReader.copyCode"))}">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>
      <span class="shared-code-copy-label" data-copied-label="${escapeHtml(i18n.t("sharedReader.copied"))}">${escapeHtml(i18n.t("sharedReader.copy"))}</span>
    </button>
  </div>
  <pre class="shared-code-pre"><code class="shared-code-content hljs${languageClass}">${highlighted}</code></pre>
</div>
`.trim();
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
