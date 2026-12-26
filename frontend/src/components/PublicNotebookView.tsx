import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  BrainCircuit,
  ChevronRight,
  FileSpreadsheet,
  FileText,
  Globe2,
  KeyRound,
  ListTree,
  Loader2,
  LockKeyhole,
  MessageCircle,
  Pin,
  Search,
  Send,
  ShieldCheck,
  Table2,
  UserPlus,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTranslation } from "react-i18next";
import { SourceLink } from "./SourceLink";
import appI18n from "@/i18n";
import type { TFunction } from "i18next";
import { formatAppDateTime } from "@/lib/dateTime";
import { Input } from "@/components/ui/input";
import PublicKnowledgeResourceRenderer from "@/components/PublicKnowledgeResourceRenderer";
import { cn } from "@/lib/utils";
import { toast } from "@/lib/toast";
import { navigateToAppPath } from "@/lib/appPathNavigation";
import {
  notebookPublicationApi,
  type PublicComment,
  type PublicKnowledgeResourceContent,
  type PublicKnowledgeResourceSummary,
  type PublicNotebookIndexItem,
  type PublicNotebookInfo,
  type PublicNotebookNode,
} from "@/lib/notebookPublicationApi";

interface PublicNotebookViewProps {
  token?: string;
}

interface PublicNotebookTreeItem {
  notebook: PublicNotebookNode;
  children: PublicNotebookTreeItem[];
}

interface OutlineItem {
  id: string;
  level: number;
  text: string;
}

function buildPublicNotebookTree(notebooks: PublicNotebookNode[]): PublicNotebookTreeItem[] {
  const byId = new Map(notebooks.map((notebook) => [notebook.id, notebook]));
  const childrenByParent = new Map<string, PublicNotebookNode[]>();
  const roots: PublicNotebookNode[] = [];
  for (const notebook of notebooks) {
    if (notebook.parentId && byId.has(notebook.parentId)) {
      const children = childrenByParent.get(notebook.parentId) || [];
      children.push(notebook);
      childrenByParent.set(notebook.parentId, children);
    } else {
      roots.push(notebook);
    }
  }
  const visited = new Set<string>();
  const buildItem = (notebook: PublicNotebookNode): PublicNotebookTreeItem => {
    visited.add(notebook.id);
    const children = (childrenByParent.get(notebook.id) || [])
      .filter((child) => !visited.has(child.id))
      .map(buildItem);
    return { notebook, children };
  };
  const tree = roots.filter((notebook) => !visited.has(notebook.id)).map(buildItem);
  for (const notebook of notebooks) {
    if (!visited.has(notebook.id)) tree.push(buildItem(notebook));
  }
  return tree;
}

function publicationAccessKey(token: string): string {
  return `nowen-public-notebook:${token}`;
}

const TREE_REFRESH_MIN_INTERVAL_MS = 1500;

function hasLoginToken(): boolean {
  try {
    return !!localStorage.getItem("nowen-token");
  } catch {
    return false;
  }
}

function ResourceIcon({ type }: { type: PublicKnowledgeResourceSummary["resourceType"] }) {
  if (type === "mindmap") return <BrainCircuit size={13} className="shrink-0" />;
  if (type === "sheet") return <Table2 size={13} className="shrink-0" />;
  if (type === "excel") return <FileSpreadsheet size={13} className="shrink-0 text-emerald-600" />;
  return <FileText size={13} className="shrink-0" />;
}

function resourceLabel(t: TFunction, type: PublicKnowledgeResourceSummary["resourceType"]): string {
  if (type === "mindmap") return t("publicNotebook.mindmap");
  if (type === "sheet") return t("publicNotebook.sheet");
  if (type === "excel") return t("publicNotebook.excel");
  return t("publicNotebook.document");
}

// Server error messages from older releases may be Chinese. Render a localized,
// operation-specific error instead of leaking raw server diagnostics to public visitors.
function publicErrorKey(error: unknown, fallback: string): string {
  const failure = error as { code?: string; status?: number } | null;
  switch (failure?.code) {
    case "PUBLICATION_NOT_FOUND": return "publicNotebook.publicationMissing";
    case "PUBLICATION_REVOKED": return "publicNotebook.publicationRevoked";
    case "PUBLICATION_EXPIRED": return "publicNotebook.publicationExpired";
    case "PUBLIC_RESOURCE_NOT_FOUND":
    case "PUBLIC_NOTE_NOT_FOUND": return "publicNotebook.resourceMissing";
    case "PUBLICATION_SECRET_REQUIRED": return "publicNotebook.secretRequired";
    case "PUBLIC_COMMENT_FORBIDDEN": return "publicNotebook.commentForbidden";
    case "LOGIN_REQUIRED": return "publicNotebook.loginRequired";
    case "SHARE_CREDENTIAL_RATE_LIMIT": return "publicNotebook.rateLimited";
  }
  if (failure?.status === 429) return "publicNotebook.rateLimited";
  if (fallback === "publicNotebook.verifyFailed" && failure?.status === 403) return "publicNotebook.invalidSecret";
  if (fallback === "publicNotebook.joinFailed" && failure?.status === 401) return "publicNotebook.secretRequired";
  return fallback;
}

function PublicNotebookIndex() {
  const { t } = useTranslation();
  const [items, setItems] = useState<PublicNotebookIndexItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    notebookPublicationApi.getPublicIndex()
      .then(setItems)
      .catch((err: unknown) => setError(publicErrorKey(err, "publicNotebook.indexFailed")))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="relative min-h-screen overflow-y-auto bg-gradient-to-br from-slate-50 via-app-bg to-indigo-50/40 text-tx-primary dark:from-[#070a12] dark:via-app-bg dark:to-[#0d1324]">
      <div className="pointer-events-none fixed inset-0 overflow-hidden" aria-hidden="true">
        <div className="absolute -top-36 left-1/4 h-80 w-80 rounded-full bg-indigo-400/12 blur-3xl dark:bg-indigo-500/18" />
        <div className="absolute -bottom-32 right-1/5 h-80 w-80 rounded-full bg-sky-400/12 blur-3xl dark:bg-cyan-500/14" />
      </div>

      <header className="sticky top-0 z-10 border-b border-app-border/75 bg-app-surface/80 backdrop-blur-2xl">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-5 py-4">
          <div className="flex items-center gap-3.5">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-500/18 via-sky-500/14 to-violet-500/18 text-accent-primary ring-1 ring-inset ring-accent-primary/20 shadow-[inset_0_1px_0_rgba(255,255,255,0.6),0_3px_0_rgba(15,23,42,0.06)]">
              <Globe2 size={21} />
            </div>
            <div>
              <h1 className="text-base font-bold tracking-tight">{t("publicNotebook.title")}</h1>
              <p className="text-xs text-tx-tertiary">{t("publicNotebook.subtitle")}</p>
            </div>
          </div>
          {hasLoginToken() && (
            <Button variant="outline" className="rounded-xl border-app-border/80 bg-app-surface/85 shadow-sm hover:-translate-y-[1px] hover:border-accent-primary/40 hover:text-accent-primary" onClick={() => navigateToAppPath("/")}>{t("publicNotebook.backToWorkspace")}</Button>
          )}
        </div>
      </header>

      <main className="relative mx-auto max-w-6xl px-5 py-8">
        {loading ? (
          <div className="flex min-h-[40vh] items-center justify-center gap-2 text-sm text-tx-secondary">
            <Loader2 size={17} className="animate-spin text-accent-primary" /> {t("publicNotebook.loadingIndex")}
          </div>
        ) : error ? (
          <div className="rounded-2xl border border-rose-400/35 bg-rose-500/8 p-6 text-sm text-rose-600 dark:text-rose-300">{t(error)}</div>
        ) : items.length === 0 ? (
          <div className="flex min-h-[45vh] flex-col items-center justify-center rounded-[28px] border border-dashed border-app-border/80 bg-app-surface/60 px-6 py-12 text-center backdrop-blur-md">
            <span className="mb-4 inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-500/12 text-indigo-500 ring-1 ring-indigo-500/20 dark:text-indigo-300">
              <Globe2 size={28} />
            </span>
            <h2 className="text-base font-semibold">{t("publicNotebook.emptyTitle")}</h2>
            <p className="mt-1.5 text-sm text-tx-tertiary">{t("publicNotebook.emptyDescription")}</p>
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {items.map((item) => (
              <button
                key={item.token}
                type="button"
                onClick={() => navigateToAppPath(`/public/${item.token}`)}
                className="group relative overflow-hidden rounded-[22px] border border-app-border/75 bg-app-surface/85 p-5 text-left shadow-[0_10px_30px_-18px_rgba(15,23,42,0.16)] backdrop-blur-md transition-all duration-200 hover:-translate-y-1 hover:border-accent-primary/40 hover:shadow-[0_18px_40px_-18px_rgba(99,102,241,0.28)] active:translate-y-0 dark:shadow-[0_14px_34px_-18px_rgba(0,0,0,0.6)]"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-500/12 via-sky-500/10 to-violet-500/12 text-2xl ring-1 ring-inset ring-app-border/70 transition-transform duration-200 group-hover:scale-105 group-hover:-rotate-3">{item.icon || "📚"}</div>
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2.5 py-1 text-[10px] font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-500/20 dark:text-emerald-300">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
                    {t("publicNotebook.publiclyPublished")}
                  </span>
                </div>
                <h2 className="mt-4 truncate text-base font-bold tracking-tight transition-colors group-hover:text-accent-primary">{item.name}</h2>
                <p className="mt-1 text-xs text-tx-tertiary">
                  {t("publicNotebook.publishedBy", { name: item.ownerDisplayName || item.ownerUsername })}
                </p>
                <div className="mt-4 flex items-center justify-between border-t border-app-border/55 pt-3 text-xs text-tx-secondary">
                  <span className="font-medium">{item.permission === "write" ? t("publicNotebook.canEditAfterSignIn") : item.permission === "comment" ? t("publicNotebook.canComment") : t("publicNotebook.readOnly")}</span>
                  <span className="inline-flex h-6 w-6 items-center justify-center rounded-lg bg-app-hover/80 text-tx-tertiary transition-all group-hover:translate-x-0.5 group-hover:bg-accent-primary/12 group-hover:text-accent-primary">
                    <ChevronRight size={14} />
                  </span>
                </div>
              </button>
            ))}
          </div>
        )}
        <footer className="py-4 text-center"><SourceLink /></footer>
      </main>
    </div>
  );
}

export default function PublicNotebookView({ token }: PublicNotebookViewProps) {
  return token ? <PublicNotebookReader token={token} /> : <PublicNotebookIndex />;
}

function PublicNotebookReader({ token }: { token: string }) {
  const { t } = useTranslation();
  const [info, setInfo] = useState<PublicNotebookInfo | null>(null);
  const [notebooks, setNotebooks] = useState<PublicNotebookNode[]>([]);
  const [resources, setResources] = useState<PublicKnowledgeResourceSummary[]>([]);
  const [activeNodeId, setActiveNodeId] = useState("");
  const [activeResource, setActiveResource] = useState<PublicKnowledgeResourceContent | null>(null);
  const [accessToken, setAccessToken] = useState(() => {
    try { return sessionStorage.getItem(publicationAccessKey(token)) || ""; } catch { return ""; }
  });
  const [secret, setSecret] = useState("");
  const [needsSecret, setNeedsSecret] = useState(false);
  const [loading, setLoading] = useState(true);
  const [resourceLoading, setResourceLoading] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [expandedNotebookIds, setExpandedNotebookIds] = useState<Set<string>>(() => new Set());
  const [outline, setOutline] = useState<OutlineItem[]>([]);
  const [comments, setComments] = useState<PublicComment[]>([]);
  const [nickname, setNickname] = useState(() => {
    try { return localStorage.getItem("nowen-public-nickname") || ""; } catch { return ""; }
  });
  const [commentText, setCommentText] = useState("");
  const [commentWebsite, setCommentWebsite] = useState("");
  const [commenting, setCommenting] = useState(false);
  const [joining, setJoining] = useState(false);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);
  const treeRefreshInFlightRef = useRef(false);
  const treeRequestSeqRef = useRef(0);
  const lastBackgroundRefreshAtRef = useRef(0);
  const resourcesRef = useRef<PublicKnowledgeResourceSummary[]>([]);
  const activeNodeIdRef = useRef("");
  const activeResourceSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      treeRequestSeqRef.current += 1;
      activeResourceSeqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    activeNodeIdRef.current = activeNodeId;
  }, [activeNodeId]);

  // 访问验证只管一小时，过期后就地重新输入，写到一半的评论还在。
  const needSecret = info?.needSecret;
  const asksForSecretAgain = useCallback((err: { status?: number; code?: string } | null) => {
    if (err?.status !== 401 || err.code === "LOGIN_REQUIRED" || !needSecret) return false;
    setNeedsSecret(true);
    return true;
  }, [needSecret]);

  const loadTree = useCallback(async (
    nextInfo: PublicNotebookInfo,
    nextAccessToken: string,
    options?: { preserveExpansion?: boolean },
  ) => {
    const requestSeq = ++treeRequestSeqRef.current;
    try {
      const tree = await notebookPublicationApi.getPublicTree(token, nextAccessToken || undefined);
      if (!mountedRef.current || requestSeq !== treeRequestSeqRef.current) return;
      const resourceItems = tree.resources && tree.resources.length > 0
        ? tree.resources.filter((resource) => resource.resourceType !== "notebook")
        : [];
      const resourceNoteIds = new Set(
        resourceItems
          .filter((resource) => resource.resourceType !== "mindmap")
          .map((resource) => resource.resourceId),
      );
      const fallbackNotes = (tree.notes || [])
        .filter((note) => !resourceNoteIds.has(note.id))
        .map((note) => ({
          nodeId: `note:${note.id}`,
          parentNodeId: `notebook:${note.notebookId}`,
          resourceType: "note" as const,
          resourceId: note.id,
          notebookId: note.notebookId,
          title: note.title,
          contentText: note.contentText || "",
          contentFormat: note.contentFormat || null,
          updatedAt: note.updatedAt,
          isPinned: note.isPinned || 0,
          sortOrder: note.sortOrder || 0,
          depth: 1,
        }));
      const unified = [...resourceItems, ...fallbackNotes];
      const notebookOrder = new Map(tree.notebooks.map((notebook, index) => [notebook.id, index]));
      const orderedUnified = [...unified].sort((a, b) => {
        const notebookRankA = a.notebookId ? (notebookOrder.get(a.notebookId) ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
        const notebookRankB = b.notebookId ? (notebookOrder.get(b.notebookId) ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
        const sortOrderA = Number(a.sortOrder ?? 0);
        const sortOrderB = Number(b.sortOrder ?? 0);
        const updatedAtA = a.updatedAt || "";
        const updatedAtB = b.updatedAt || "";
        const titleA = (a.title || "").toLowerCase();
        const titleB = (b.title || "").toLowerCase();
        return notebookRankA - notebookRankB
          || Number(b.isPinned || 0) - Number(a.isPinned || 0)
          || sortOrderA - sortOrderB
          || (updatedAtB < updatedAtA ? -1 : updatedAtB > updatedAtA ? 1 : 0)
          || (titleA < titleB ? -1 : titleA > titleB ? 1 : 0)
          || (a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0);
      });
      const previousResources = resourcesRef.current;
      resourcesRef.current = orderedUnified;
      setNotebooks(tree.notebooks);
      setResources(orderedUnified);
      setNeedsSecret(false);
      const parentById = new Map(tree.notebooks.map((notebook) => [notebook.id, notebook.parentId]));
      const firstNotebook = tree.notebooks.find((notebook) => !notebook.parentId || !parentById.has(notebook.parentId)) || tree.notebooks[0];
      const defaultExpanded = new Set<string>();
      if (firstNotebook) defaultExpanded.add(firstNotebook.id);
      const firstResource = orderedUnified[0];
      let parentNotebookId = firstResource?.notebookId || null;
      while (parentNotebookId && parentById.has(parentNotebookId) && !defaultExpanded.has(parentNotebookId)) {
        defaultExpanded.add(parentNotebookId);
        parentNotebookId = parentById.get(parentNotebookId) || null;
      }
      if (!options?.preserveExpansion) setExpandedNotebookIds(defaultExpanded);
      const currentActiveId = activeNodeIdRef.current;
      const nextActiveId = currentActiveId && orderedUnified.some((resource) => resource.nodeId === currentActiveId)
        ? currentActiveId
        : orderedUnified[0]?.nodeId || "";
      activeNodeIdRef.current = nextActiveId;
      setActiveNodeId(nextActiveId);

      // 切回静默刷新时，若当前阅读条目的更新时间或标题变化，后台无感拉取最新正文，避免闪烁。
      if (options?.preserveExpansion && currentActiveId && nextActiveId === currentActiveId) {
        const prevSummary = previousResources.find((resource) => resource.nodeId === currentActiveId);
        const nextSummary = orderedUnified.find((resource) => resource.nodeId === currentActiveId);
        if (
          prevSummary
          && nextSummary
          && (prevSummary.updatedAt !== nextSummary.updatedAt || prevSummary.title !== nextSummary.title)
        ) {
          const resourceSeq = ++activeResourceSeqRef.current;
          void notebookPublicationApi.getPublicResource(token, currentActiveId, nextAccessToken || undefined)
            .then((resource) => {
              if (!mountedRef.current || resourceSeq !== activeResourceSeqRef.current || activeNodeIdRef.current !== currentActiveId) {
                return;
              }
              setActiveResource(resource);
            })
            .catch(() => {});
        }
      }
    } catch (err: any) {
      if (!mountedRef.current || requestSeq !== treeRequestSeqRef.current) return;
      if (err?.status === 401 && nextInfo.needSecret) {
        setNeedsSecret(true);
        return;
      }
      throw err;
    }
  }, [token]);

  useEffect(() => {
    let cancelled = false;
    lastBackgroundRefreshAtRef.current = 0;
    resourcesRef.current = [];
    setLoading(true);
    notebookPublicationApi.getPublicInfo(token)
      .then(async (nextInfo) => {
        if (cancelled) return;
        setInfo(nextInfo);
        await loadTree(nextInfo, accessToken);
      })
      .catch((err: any) => {
        if (!cancelled) setError(publicErrorKey(err, "publicNotebook.unavailable"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [token, accessToken, loadTree]);

  useEffect(() => {
    if (!info || needsSecret) return;
    const refreshTree = () => {
      if (document.visibilityState === "hidden" || treeRefreshInFlightRef.current) return;
      const now = Date.now();
      if (now - lastBackgroundRefreshAtRef.current < TREE_REFRESH_MIN_INTERVAL_MS) return;
      lastBackgroundRefreshAtRef.current = now;
      treeRefreshInFlightRef.current = true;
      void loadTree(info, accessToken, { preserveExpansion: true })
        .catch(() => {})
        .finally(() => { treeRefreshInFlightRef.current = false; });
    };
    window.addEventListener("focus", refreshTree);
    document.addEventListener("visibilitychange", refreshTree);
    return () => {
      window.removeEventListener("focus", refreshTree);
      document.removeEventListener("visibilitychange", refreshTree);
    };
  }, [info, needsSecret, accessToken, loadTree]);

  useEffect(() => {
    if (!activeNodeId || needsSecret) {
      setActiveResource(null);
      setComments([]);
      return;
    }
    let cancelled = false;
    const resourceSeq = ++activeResourceSeqRef.current;
    setResourceLoading(true);
    notebookPublicationApi.getPublicResource(token, activeNodeId, accessToken || undefined)
      .then(async (resource) => {
        if (cancelled || resourceSeq !== activeResourceSeqRef.current) return;
        setActiveResource(resource);
        const canComment = resource.resourceType !== "mindmap"
          && info
          && (info.allowComment || info.permission !== "read");
        const nextComments = canComment
          ? await notebookPublicationApi.getComments(token, resource.resourceId, accessToken || undefined).catch(() => [])
          : [];
        if (!cancelled && resourceSeq === activeResourceSeqRef.current) setComments(nextComments);
      })
      .catch((err: any) => {
        if (!cancelled && resourceSeq === activeResourceSeqRef.current) {
          setActiveResource(null);
          setComments([]);
          if (!asksForSecretAgain(err)) toast.error(appI18n.t(publicErrorKey(err, "publicNotebook.resourceFailed")));
        }
      })
      .finally(() => {
        if (!cancelled && resourceSeq === activeResourceSeqRef.current) setResourceLoading(false);
      });
    return () => { cancelled = true; };
  }, [token, activeNodeId, accessToken, needsSecret, info, asksForSecretAgain]);

  useEffect(() => {
    const host = contentRef.current;
    if (!host || !activeResource || activeResource.resourceType !== "note") {
      setOutline([]);
      return;
    }
    const timer = window.setTimeout(() => {
      const headings = Array.from(host.querySelectorAll<HTMLHeadingElement>("h1,h2,h3,h4,h5,h6"));
      setOutline(headings.map((heading, index) => {
        const id = heading.id || `public-heading-${index}`;
        heading.id = id;
        return { id, level: Number(heading.tagName.slice(1)) || 1, text: heading.textContent?.trim() || "" };
      }));
    }, 80);
    return () => window.clearTimeout(timer);
  }, [activeResource]);

  const filteredResources = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    return keyword
      ? resources.filter((resource) =>
          `${resource.title} ${resource.contentText || ""}`.toLowerCase().includes(keyword))
      : resources;
  }, [resources, query]);

  const searchVisibleNotebookIds = useMemo(() => {
    if (!query.trim()) return null;
    const parentById = new Map(notebooks.map((notebook) => [notebook.id, notebook.parentId]));
    const visible = new Set<string>();
    for (const resource of filteredResources) {
      let notebookId = resource.notebookId;
      while (notebookId && !visible.has(notebookId)) {
        visible.add(notebookId);
        notebookId = parentById.get(notebookId) || null;
      }
    }
    return visible;
  }, [filteredResources, notebooks, query]);

  // 展开匹配笔记的整条上级路径：目录自身已展开时，它的上级仍可能被手动收起
  useEffect(() => {
    if (!searchVisibleNotebookIds) return;
    setExpandedNotebookIds((current) => {
      const next = new Set([...current, ...searchVisibleNotebookIds]);
      return next.size === current.size ? current : next;
    });
  }, [searchVisibleNotebookIds]);

  const notebookTree = useMemo(() => buildPublicNotebookTree(notebooks), [notebooks]);

  const toggleNotebookExpanded = useCallback((notebookId: string) => {
    setExpandedNotebookIds((current) => {
      const next = new Set(current);
      if (next.has(notebookId)) next.delete(notebookId);
      else next.add(notebookId);
      return next;
    });
  }, []);

  const resourcesByNotebook = useMemo(() => {
    const grouped = new Map<string, PublicKnowledgeResourceSummary[]>();
    for (const resource of filteredResources) {
      if (!resource.notebookId) continue;
      const list = grouped.get(resource.notebookId) || [];
      list.push(resource);
      grouped.set(resource.notebookId, list);
    }
    return grouped;
  }, [filteredResources]);

  const renderNotebookTree = (items: PublicNotebookTreeItem[], level = 0): React.ReactNode => (
    <>
      {items.map((item) => {
        const { notebook } = item;
        if (searchVisibleNotebookIds && !searchVisibleNotebookIds.has(notebook.id)) return null;
        const children = resourcesByNotebook.get(notebook.id) || [];
        const expanded = expandedNotebookIds.has(notebook.id);
        return (
          <div key={notebook.id} className="mb-1.5">
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => toggleNotebookExpanded(notebook.id)}
              className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-xs font-semibold text-tx-secondary transition-colors hover:bg-app-hover/70 hover:text-tx-primary"
              style={{ paddingLeft: `${8 + level * 14}px` }}
            >
              <ChevronRight size={12} className={cn("shrink-0 transition-transform", expanded && "rotate-90")} />
              <span>{notebook.icon || "📁"}</span>
              <span className="truncate">{notebook.name}</span>
            </button>
            {expanded && (
              <>
                {children.map((resource) => (
                  <button
                    key={resource.nodeId}
                    type="button"
                    onClick={() => setActiveNodeId(resource.nodeId)}
                    className={cn("mb-0.5 flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition-all", activeNodeId === resource.nodeId ? "bg-gradient-to-r from-indigo-500/14 to-violet-500/8 font-semibold text-accent-primary ring-1 ring-inset ring-accent-primary/20" : "text-tx-secondary hover:bg-app-hover/80 hover:text-tx-primary")}
                    style={{ paddingLeft: `${30 + level * 14}px` }}
                    title={resourceLabel(t, resource.resourceType)}
                  >
                    <ResourceIcon type={resource.resourceType} />
                    <span className="min-w-0 flex-1 truncate">{resource.title || t("publicNotebook.untitled")}</span>
                    {resource.isPinned === 1 && (
                      <span
                        className="flex shrink-0 items-center text-accent-primary"
                        title={t("publicNotebook.pinned")}
                        aria-label={t("publicNotebook.pinned")}
                        data-public-resource-pinned=""
                      >
                        <Pin size={11} className="fill-current" aria-hidden="true" />
                      </span>
                    )}
                  </button>
                ))}
                {renderNotebookTree(item.children, level + 1)}
              </>
            )}
          </div>
        );
      })}
    </>
  );

  const verifySecret = async () => {
    if (!info || !secret.trim()) return;
    try {
      const result = await notebookPublicationApi.verifyPublicSecret(token, secret.trim());
      setAccessToken(result.accessToken);
      try { sessionStorage.setItem(publicationAccessKey(token), result.accessToken); } catch { /* ignore */ }
      setSecret("");
      await loadTree(info, result.accessToken);
    } catch (err: any) {
      toast.error(t(publicErrorKey(err, "publicNotebook.verifyFailed")));
    }
  };

  const submitComment = async () => {
    if (!activeResource || activeResource.resourceType === "mindmap" || !nickname.trim() || !commentText.trim()) return;
    setCommenting(true);
    try {
      const created = await notebookPublicationApi.addComment(
        token,
        activeResource.resourceId,
        { nickname: nickname.trim(), content: commentText.trim(), _hp: commentWebsite },
        accessToken || undefined,
      );
      setComments((current) => [...current, created]);
      setCommentText("");
      try { localStorage.setItem("nowen-public-nickname", nickname.trim()); } catch { /* ignore */ }
    } catch (err: any) {
      if (!asksForSecretAgain(err)) toast.error(t(publicErrorKey(err, "publicNotebook.commentFailed")));
    } finally {
      setCommenting(false);
    }
  };

  const join = async () => {
    if (!hasLoginToken()) {
      window.location.assign(`/login?redirect=${encodeURIComponent(`/public/${token}`)}`);
      return;
    }
    setJoining(true);
    try {
      await notebookPublicationApi.joinPublication(token, accessToken || undefined);
      toast.success(t(info?.permission === "write" && info.allowEdit ? "publicNotebook.joinedEditable" : "publicNotebook.joinedShared"));
      navigateToAppPath("/");
    } catch (err: any) {
      if (!asksForSecretAgain(err)) toast.error(t(publicErrorKey(err, "publicNotebook.joinFailed")));
    } finally {
      setJoining(false);
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center gap-2.5 bg-gradient-to-br from-slate-50 via-app-bg to-indigo-50/40 text-sm text-tx-secondary dark:from-[#070a12] dark:via-app-bg dark:to-[#0d1324]">
        <Loader2 size={18} className="animate-spin text-accent-primary" /> {t("publicNotebook.loadingNotebook")}
      </div>
    );
  }

  if (error || !info) {
    return (
      <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-gradient-to-br from-slate-50 via-indigo-50/40 to-sky-50/50 px-5 text-tx-primary dark:from-[#070a12] dark:via-[#0b1020] dark:to-[#0a1322]">
        <div className="relative w-full max-w-md overflow-hidden rounded-[28px] border border-white/75 bg-white/85 p-7 text-center shadow-[0_24px_64px_-20px_rgba(15,23,42,0.16)] backdrop-blur-2xl dark:border-white/[0.09] dark:bg-zinc-900/78">
          <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-transparent via-rose-500/50 to-transparent" />
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-rose-500/12 text-rose-500 ring-1 ring-inset ring-rose-500/20">
            <LockKeyhole size={26} />
          </div>
          <h1 className="text-base font-bold tracking-tight">{t("publicNotebook.cannotAccess")}</h1>
          <p className="mt-2 text-sm text-tx-secondary">{t(error || "publicNotebook.publicationMissingOrRevoked")}</p>
          <Button variant="outline" className="mt-5 rounded-xl" onClick={() => navigateToAppPath("/public")}>{t("publicNotebook.backToPublic")}</Button>
        </div>
      </div>
    );
  }

  if (needsSecret) {
    return (
      <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-gradient-to-br from-slate-50 via-indigo-50/40 to-sky-50/50 px-4 text-tx-primary dark:from-[#070a12] dark:via-[#0b1020] dark:to-[#0a1322]">
        <div className="pointer-events-none fixed inset-0 overflow-hidden" aria-hidden="true">
          <div className="absolute -top-36 -left-24 h-96 w-96 rounded-full bg-indigo-400/16 blur-3xl dark:bg-indigo-500/22" />
          <div className="absolute -bottom-36 -right-24 h-96 w-96 rounded-full bg-amber-400/12 blur-3xl dark:bg-violet-500/16" />
        </div>
        <div className="relative w-full max-w-sm overflow-hidden rounded-[28px] border border-white/75 bg-white/85 p-7 shadow-[0_24px_64px_-20px_rgba(15,23,42,0.16)] backdrop-blur-2xl dark:border-white/[0.09] dark:bg-zinc-900/78 dark:shadow-[0_28px_72px_-16px_rgba(0,0,0,0.68)]">
          <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-transparent via-indigo-500/60 to-transparent" />
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-500/18 to-sky-500/15 text-accent-primary ring-1 ring-inset ring-accent-primary/25 shadow-sm">
            {info.accessMode === "code" ? <KeyRound size={24} /> : <LockKeyhole size={24} />}
          </div>
          <h1 className="mt-4 text-center text-lg font-bold tracking-tight">{info.icon || "📚"} {info.name}</h1>
          <p className="mt-1.5 text-center text-sm text-tx-tertiary">{t(info.accessMode === "code" ? "publicNotebook.secretCodeDescription" : info.accessMode === "password" ? "publicNotebook.secretPasswordDescription" : "publicNotebook.secretDescription")}</p>
          <Input
            type={info.accessMode === "password" ? "password" : "text"}
            value={secret}
            onChange={(event) => setSecret(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter") void verifySecret(); }}
            placeholder={t(info.accessMode === "code" ? "publicNotebook.codePlaceholder" : "publicNotebook.passwordPlaceholder")}
            className="mt-5 rounded-xl"
            autoFocus
          />
          <Button className="mt-3 w-full rounded-xl bg-gradient-to-r from-indigo-600 via-indigo-500 to-violet-600 text-white shadow-md shadow-indigo-500/25 hover:from-indigo-500 hover:to-violet-500" onClick={verifySecret} disabled={!secret.trim()}>{t("publicNotebook.verifyAndEnter")}</Button>
          <button className="mt-4 w-full text-center text-xs font-medium text-tx-tertiary transition-colors hover:text-accent-primary" onClick={() => navigateToAppPath("/public")}>{t("publicNotebook.backToPublic")}</button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-screen min-h-0 bg-gradient-to-br from-slate-50 via-app-bg to-indigo-50/35 text-tx-primary dark:from-[#070a12] dark:via-app-bg dark:to-[#0d1324]">
      <aside className="hidden w-[288px] shrink-0 flex-col border-r border-app-border/75 bg-app-surface/82 backdrop-blur-xl md:flex">
        <div className="border-b border-app-border/70 p-4">
          <button className="group flex min-w-0 items-center gap-3 text-left" onClick={() => navigateToAppPath("/public")}>
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-500/14 to-sky-500/12 text-xl ring-1 ring-inset ring-app-border/70 transition-transform group-hover:scale-105">{info.icon || "📚"}</div>
            <div className="min-w-0"><div className="truncate text-sm font-bold tracking-tight group-hover:text-accent-primary">{info.name}</div><div className="truncate text-[11px] text-tx-tertiary">{t("publicNotebook.ownerNotebook", { name: info.ownerDisplayName || info.ownerUsername })}</div></div>
          </button>
          <div className="relative mt-4">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-tx-tertiary" />
            <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("publicNotebook.searchPlaceholder")} className="h-9 rounded-xl pl-9 text-xs" />
          </div>
        </div>
        <div className="flex-1 overflow-y-auto p-2.5">
          {renderNotebookTree(notebookTree)}
        </div>
        <div className="border-t border-app-border/70 p-3">
          <Button variant="outline" className="w-full rounded-xl border-app-border/80 bg-app-surface/90 shadow-sm hover:-translate-y-[1px] hover:border-accent-primary/40 hover:text-accent-primary" onClick={join} disabled={joining}>
            {joining ? <Loader2 size={14} className="mr-1 animate-spin" /> : <UserPlus size={14} className="mr-1" />}
            {t(info.permission === "write" && info.allowEdit ? "publicNotebook.signInToEdit" : "publicNotebook.joinShared")}
          </Button>
        </div>
      </aside>

      <main className="min-w-0 flex-1 overflow-y-auto">
        <header className="sticky top-0 z-10 border-b border-app-border/75 bg-app-surface/85 px-4 py-3 backdrop-blur-2xl md:hidden">
          <div className="flex items-center justify-between gap-3">
            <button className="flex min-w-0 items-center gap-2" onClick={() => navigateToAppPath("/public")}><BookOpen size={17} className="text-accent-primary" /><span className="truncate text-sm font-bold">{info.name}</span></button>
            <Button size="sm" variant="outline" className="rounded-xl" onClick={join}><UserPlus size={13} className="mr-1" /> {t("publicNotebook.join")}</Button>
          </div>
          <select className="mt-3 h-9 w-full rounded-xl border border-app-border/80 bg-app-bg/90 px-3 text-xs" value={activeNodeId} onChange={(event) => setActiveNodeId(event.target.value)}>
            {filteredResources.map((resource) => <option key={resource.nodeId} value={resource.nodeId}>{resource.isPinned === 1 ? "📌 " : ""}[{resourceLabel(t, resource.resourceType)}] {resource.title || t("publicNotebook.untitled")}</option>)}
          </select>
        </header>

        <div className="mx-auto grid max-w-[1200px] grid-cols-1 gap-6 px-4 py-6 sm:px-6 sm:py-8 lg:grid-cols-[minmax(0,1fr)_232px]">
          <article className="min-w-0 rounded-[24px] border border-app-border/75 bg-app-surface/88 p-5 shadow-[0_14px_40px_-24px_rgba(15,23,42,0.16)] backdrop-blur-md sm:p-9 dark:shadow-[0_20px_52px_-24px_rgba(0,0,0,0.65)]">
            {resourceLoading ? (
              <div className="flex min-h-[50vh] items-center justify-center gap-2 text-sm text-tx-secondary"><Loader2 size={16} className="animate-spin text-accent-primary" /> {t("publicNotebook.loadingResource")}</div>
            ) : !activeResource ? (
              <div className="flex min-h-[50vh] flex-col items-center justify-center text-center text-tx-tertiary"><FileText size={32} className="mb-3" /><p className="text-sm">{t("publicNotebook.emptyResource")}</p></div>
            ) : (
              <>
                <div className="mb-7 border-b border-app-border/70 pb-5">
                  <div className="mb-2.5 flex flex-wrap items-center gap-2 text-[11px] text-tx-tertiary">
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2.5 py-0.5 font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-500/20 dark:text-emerald-300"><ShieldCheck size={11} /> {t("publicNotebook.published")}</span>
                    <span className="rounded-full bg-app-hover/80 px-2 py-0.5 font-medium text-tx-secondary">{resourceLabel(t, activeResource.resourceType)}</span>
                    <span>{t("publicNotebook.updatedAt", { date: formatAppDateTime(activeResource.updatedAt) })}</span>
                    {!activeResource.allowDownload && activeResource.resourceType === "note" && <span>· {t("publicNotebook.downloadDisabled")}</span>}
                  </div>
                  <h1 className="text-2xl sm:text-3xl font-bold tracking-tight leading-tight">{activeResource.title || t("publicNotebook.untitled")}</h1>
                </div>
                <div ref={contentRef} className="public-notebook-content min-h-[240px]">
                  <PublicKnowledgeResourceRenderer resource={activeResource} />
                </div>

                {activeResource.resourceType !== "mindmap" && (activeResource.allowComment || info.permission !== "read") && (
                  <section className="mt-12 border-t border-app-border/70 pt-7">
                    <h2 className="flex items-center gap-2 text-sm font-bold"><MessageCircle size={16} className="text-accent-primary" /> {t("publicNotebook.comments")} {comments.length > 0 ? `(${comments.length})` : ""}</h2>
                    <div className="mt-4 space-y-3">
                      {comments.map((comment) => (
                        <div key={comment.id} className="rounded-2xl border border-app-border/70 bg-app-bg/70 p-3.5 shadow-sm">
                          <div className="flex items-center justify-between gap-3 text-xs"><span className="font-semibold text-tx-primary">{comment.nickname}</span><span className="font-mono text-[11px] text-tx-tertiary">{formatAppDateTime(comment.createdAt)}</span></div>
                          <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-tx-secondary">{comment.content}</p>
                        </div>
                      ))}
                    </div>
                    <div className="mt-4 grid gap-2 sm:grid-cols-[160px_1fr_auto]">
                      <Input value={nickname} onChange={(event) => setNickname(event.target.value)} placeholder={t("publicNotebook.nicknamePlaceholder")} maxLength={32} className="rounded-xl" />
                      <input
                        type="text"
                        value={commentWebsite}
                        onChange={(event) => setCommentWebsite(event.target.value)}
                        tabIndex={-1}
                        autoComplete="off"
                        aria-hidden="true"
                        className="absolute -left-[10000px] h-px w-px opacity-0"
                        name="website"
                      />
                      <Input value={commentText} onChange={(event) => setCommentText(event.target.value)} placeholder={t("publicNotebook.commentPlaceholder")} maxLength={1000} className="rounded-xl" onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void submitComment(); } }} />
                      <Button className="rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 text-white shadow-sm hover:from-indigo-500 hover:to-violet-500" aria-label={t("publicNotebook.sendComment")} onClick={submitComment} disabled={commenting || !nickname.trim() || !commentText.trim()}>{commenting ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}</Button>
                    </div>
                  </section>
                )}
              </>
            )}
          </article>

          <aside className="hidden lg:block">
            <div className="sticky top-8 rounded-2xl border border-app-border/75 bg-app-surface/85 p-3.5 shadow-sm backdrop-blur-md">
              <div className="mb-2.5 flex items-center gap-2 px-1 text-xs font-bold text-tx-secondary"><ListTree size={14} className="text-accent-primary" /> {t("publicNotebook.outline")}</div>
              {outline.length === 0 ? <p className="px-1 py-2 text-xs text-tx-tertiary">{t(activeResource?.resourceType === "note" ? "publicNotebook.noHeadings" : "publicNotebook.readOnlyView")}</p> : (
                <div className="space-y-0.5">
                  {outline.map((item) => <button key={item.id} type="button" onClick={() => document.getElementById(item.id)?.scrollIntoView({ behavior: "smooth", block: "start" })} className="block w-full truncate rounded-lg px-2 py-1.5 text-left text-xs text-tx-secondary transition-colors hover:bg-app-hover hover:text-accent-primary" style={{ paddingLeft: `${8 + (item.level - 1) * 10}px` }}>{item.text || t("publicNotebook.untitledHeading")}</button>)}
                </div>
              )}
            </div>
          </aside>
        </div>
        <footer className="py-4 text-center"><SourceLink /></footer>
      </main>
    </div>
  );
}
