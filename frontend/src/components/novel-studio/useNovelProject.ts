import { useCallback, useEffect, useRef, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import {
  novelStudioApi,
  NovelStudioApiError,
  type NovelProjectDetail,
  type NovelProjectSummary,
} from "@/lib/novelStudioApi";
import { toast } from "@/lib/toast";
import type { Note } from "@/types";

/** 服务端错误码优先翻译，其余显示原始信息。 */
export function novelErrorMessage(t: TFunction, error: unknown): string {
  const code = error instanceof NovelStudioApiError ? error.code : undefined;
  const translated = code ? t(`novelStudio.errors.${code}`, { defaultValue: "" }) : "";
  return translated || (error instanceof Error ? error.message : String(error));
}

const isNotFound = (error: unknown) => error instanceof NovelStudioApiError && error.status === 404;

const isDetail = (value: unknown): value is NovelProjectDetail =>
  Boolean(value) && typeof value === "object" && "project" in (value as object) && "characters" in (value as object);

interface Directory {
  /** 空间 + 笔记本：换了笔记本就不能再沿用上一次的匹配，以免改错书 */
  place: string;
  projects: NovelProjectSummary[];
  matchedProjectId: string | null;
  unavailable: boolean;
}

export interface NovelProjectState {
  loading: boolean;
  /** 连不上设定库（离线或服务器较旧）；本地质检不受影响 */
  unavailable: boolean;
  projects: NovelProjectSummary[];
  projectId: string | null;
  detail: NovelProjectDetail | null;
  /** 当前作品是手动选的，不是按笔记本或标签自动识别的 */
  manual: boolean;
  select: (id: string | null) => void;
  /** 采用刚创建或导入的作品 */
  adopt: (detail: NovelProjectDetail) => void;
  /** 写入当前作品并刷新设定；失败时提示并返回 false */
  run: (action: (projectId: string) => Promise<unknown>) => Promise<boolean>;
  remove: () => Promise<boolean>;
  reload: () => void;
}

/** 识别当前笔记所属的作品并保持设定为最新；MCP 等外部改动在窗口重新获得焦点时同步过来。 */
export function useNovelProject(note: Note, enabled: boolean): NovelProjectState {
  const { t } = useTranslation();
  const workspaceId = note.workspaceId || null;
  const place = `${workspaceId || ""}|${note.notebookId}`;
  const tagKey = (note.tags || []).map((tag) => tag.id).sort().join(",");

  const [directory, setDirectory] = useState<Directory | null>(null);
  const [choice, setChoice] = useState<{ place: string; id: string | null } | null>(null);
  const [loadedDetail, setDetail] = useState<NovelProjectDetail | null>(null);
  const [failedId, setFailedId] = useState<string | null>(null);

  const current = directory && directory.place === place ? directory : null;
  const manual = choice !== null && choice.place === place;
  const projectId = manual ? choice.id : current ? current.matchedProjectId : null;
  const detail = loadedDetail && loadedDetail.project.id === projectId ? loadedDetail : null;
  const failed = projectId !== null && detail === null && failedId === projectId;

  const latest = useRef({ noteId: note.id, projectId });
  latest.current = { noteId: note.id, projectId };
  const directoryTicket = useRef(0);
  const detailTicket = useRef(0);
  const writes = useRef<Promise<unknown>>(Promise.resolve());

  const loadDirectory = useCallback(async () => {
    const ticket = ++directoryTicket.current;
    try {
      const result = await novelStudioApi.list({ workspaceId, noteId: latest.current.noteId });
      if (ticket === directoryTicket.current) setDirectory({ place, unavailable: false, ...result });
    } catch {
      if (ticket !== directoryTicket.current) return;
      // 偶尔断网时沿用上一次的目录
      setDirectory((previous) => (previous && previous.place === place && !previous.unavailable
        ? previous
        : { place, projects: [], matchedProjectId: null, unavailable: true }));
    }
  }, [place, workspaceId]);

  const loadDetail = useCallback(async (id: string) => {
    const ticket = ++detailTicket.current;
    try {
      const next = await novelStudioApi.get(id);
      if (ticket !== detailTicket.current) return;
      setDetail(next);
      setFailedId(null);
    } catch (error) {
      if (ticket !== detailTicket.current) return;
      if (isNotFound(error)) {
        // 作品已被删除，或不再有权限
        setDetail(null);
        setChoice(null);
        void loadDirectory();
      } else {
        // 已经读到过设定就继续用，没有才提示连不上
        setFailedId(id);
      }
    }
  }, [loadDirectory]);

  useEffect(() => {
    if (enabled) void loadDirectory();
  }, [enabled, loadDirectory, tagKey]);

  useEffect(() => {
    if (enabled && projectId) void loadDetail(projectId);
  }, [enabled, loadDetail, projectId]);

  useEffect(() => {
    if (!enabled) return;
    const onFocus = () => {
      void loadDirectory();
      if (latest.current.projectId) void loadDetail(latest.current.projectId);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [enabled, loadDetail, loadDirectory]);

  /** 写入逐个排队，后一次读回的设定一定包含前一次的改动 */
  const enqueue = useCallback((id: string, task: () => Promise<void>): Promise<boolean> => {
    const result = writes.current.then(async () => {
      try {
        await task();
        void loadDirectory();
        return true;
      } catch (error) {
        toast.error(novelErrorMessage(t, error));
        // 别处可能刚改过，拉一次最新的再让用户重试
        if (latest.current.projectId === id) void loadDetail(id);
        return false;
      }
    });
    writes.current = result;
    return result;
  }, [loadDetail, loadDirectory, t]);

  const run = useCallback((action: (id: string) => Promise<unknown>) => {
    if (!projectId) return Promise.resolve(false);
    return enqueue(projectId, async () => {
      const result = await action(projectId);
      const next = isDetail(result) ? result : await novelStudioApi.get(projectId);
      if (latest.current.projectId !== projectId) return;
      detailTicket.current += 1;
      setDetail(next);
    });
  }, [enqueue, projectId]);

  const remove = useCallback(() => {
    if (!projectId) return Promise.resolve(false);
    return enqueue(projectId, async () => {
      await novelStudioApi.remove(projectId);
      detailTicket.current += 1;
      setDetail(null);
      setChoice(null);
      setDirectory((previous) => previous && {
        ...previous,
        projects: previous.projects.filter((item) => item.id !== projectId),
        matchedProjectId: previous.matchedProjectId === projectId ? null : previous.matchedProjectId,
      });
    });
  }, [enqueue, projectId]);

  const adopt = useCallback((next: NovelProjectDetail) => {
    detailTicket.current += 1;
    setDetail(next);
    setChoice({ place, id: next.project.id });
    void loadDirectory();
  }, [loadDirectory, place]);

  return {
    loading: current === null || (projectId !== null && detail === null && !failed),
    unavailable: (current !== null && current.unavailable) || failed,
    projects: current ? current.projects : [],
    projectId,
    detail,
    manual: manual && current !== null && choice.id !== current.matchedProjectId,
    select: useCallback((id: string | null) => setChoice({ place, id }), [place]),
    adopt,
    run,
    remove,
    reload: useCallback(() => {
      setFailedId(null);
      void loadDirectory();
      if (latest.current.projectId) void loadDetail(latest.current.projectId);
    }, [loadDetail, loadDirectory]),
  };
}
