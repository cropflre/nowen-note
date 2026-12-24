import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Capacitor } from "@capacitor/core";

import { getBaseUrl, resolveAttachmentUrl } from "@/lib/api";
import { extractNoteIdFromSignedAttachmentUrl } from "@/lib/attachmentSignedUrlRecovery";
import { recordSlowAttachmentImage } from "@/lib/attachmentLoadDiagnostics";
import {
  acquireAttachmentRenderUrl,
  extractAttachmentId,
  getAttachmentAccessSnapshot,
  getAttachmentRenderSource,
  invalidateOfflineAttachmentRenderUrl,
  isServerAttachmentUrl,
  requiresVerifiedAttachmentAccess,
  subscribeAttachmentAccess,
} from "@/lib/noteAttachmentAccessBridge";
import { primeNoteAttachmentAccess } from "@/lib/noteAttachmentAccessPriming";
import { getAccessToken } from "@/lib/authSession";

// Each editor/preview supplies its own note, including when two notes are open side by side.
export const AttachmentNoteContext = createContext<string | null>(null);

type ImageLoadState = {
  requestKey: string;
  renderSrc: string;
  loading: boolean;
  error: Error | null;
  preparingAndroidBlob: boolean;
  imageLoaded: boolean;
};

export type AttachmentImageRenderSource = {
  attachmentId: string | null;
  persistentSrc: string;
  resolvedSrc: string;
  renderSrc: string;
  renderKey: string;
  loading: boolean;
  error: Error | null;
  onLoad: () => void;
  onError: () => void;
};

function refreshSignedAccess(noteId: string): Promise<number> {
  return primeNoteAttachmentAccess(noteId, getBaseUrl(), { timeoutMs: 2_500 });
}

/**
 * 图片渲染边界统一使用的运行时地址解析。
 *
 * 持久化地址始终保持 `/api/attachments/:id`；signed URL、离线 Object URL 与
 * Android fetch 生成的 blob URL 只在此 hook 生命周期内使用。
 */
export function useAttachmentImageRenderSource(
  rawSrc: string | null | undefined,
  options: { enabled?: boolean; preferOriginal?: boolean } = {},
): AttachmentImageRenderSource {
  const enabled = options.enabled !== false;
  const noteId = useContext(AttachmentNoteContext);
  useSyncExternalStore(
    subscribeAttachmentAccess,
    getAttachmentAccessSnapshot,
    getAttachmentAccessSnapshot,
  );

  const source = getAttachmentRenderSource(rawSrc);
  // Resolve from the original node source, not the persistence-normalized path.
  // This keeps runtime-only query parameters (for example thumbnail width) intact and,
  // more importantly, lets the attachment access bridge atomically replace a raw/stale
  // attachment URL with the latest signed/offline render URL as soon as that mapping arrives.
  // The persisted document still stays stable through source.persistentSrc.
  let resolvedSrc = !rawSrc
    ? ""
    : rawSrc.startsWith("//") ? rawSrc : resolveAttachmentUrl(rawSrc);
  // Only Nowen's attachment endpoint defines `w` as a thumbnail request. Resolve access
  // first so offline/native blobs and HEIC previews keep their existing compatibility path.
  // Signatures bind id/exp/scope, not w; every other query parameter stays intact.
  if (options.preferOriginal && extractAttachmentId(resolvedSrc)) {
    const url = new URL(resolvedSrc, window.location.href);
    url.searchParams.delete("w");
    resolvedSrc = url.href;
  }
  const unsignedAttachment = enabled && requiresVerifiedAttachmentAccess(resolvedSrc);
  const needsSignedAccess = unsignedAttachment && !!noteId && !!getAccessToken();
  const needsAndroidBlob = enabled
    && Capacitor.getPlatform() === "android"
    && !!source.attachmentId
    && isServerAttachmentUrl(resolvedSrc)
    && /^https?:/i.test(resolvedSrc);
  const requestKey = [
    enabled ? "enabled" : "disabled",
    rawSrc || "",
    noteId || "",
    source.attachmentId || "",
    resolvedSrc,
  ].join("\n");
  const [state, setState] = useState<ImageLoadState>({
    requestKey: "",
    renderSrc: "",
    loading: false,
    error: null,
    preparingAndroidBlob: false,
    imageLoaded: false,
  });
  const signedRetryAttemptedRef = useRef(false);
  const shownAtRef = useRef(0);

  useEffect(() => {
    signedRetryAttemptedRef.current = false;
    shownAtRef.current = performance.now();
  }, [rawSrc, noteId]);

  useEffect(() => {
    const releaseRenderUrl = enabled && resolvedSrc
      ? acquireAttachmentRenderUrl(resolvedSrc)
      : () => undefined;
    let cancelled = false;
    let ownedBlobUrl: string | null = null;
    const abortController = typeof AbortController === "undefined" ? null : new AbortController();

    setState({
      requestKey,
      renderSrc: enabled && !unsignedAttachment ? resolvedSrc : "",
      loading: enabled && !!resolvedSrc,
      error: null,
      preparingAndroidBlob: needsAndroidBlob,
      imageLoaded: false,
    });

    if (unsignedAttachment && !needsSignedAccess) {
      setState((current) => current.requestKey === requestKey ? {
        ...current,
        loading: false,
        error: new Error("未获取到图片授权，请重新打开笔记"),
        preparingAndroidBlob: false,
      } : current);
    } else if (needsSignedAccess) {
      const prepare = async () => {
        try { await refreshSignedAccess(noteId!); }
        catch (error) {
          const status = (error as { status?: number })?.status;
          // Retry transient failures once; permission denial and missing resources stay explicit.
          if (cancelled || (status && status < 500 && status !== 408 && status !== 429)) throw error;
          await refreshSignedAccess(noteId!);
        }
        if (cancelled) return;
        if (!getAttachmentRenderSource(rawSrc).signedUrlPresent) throw new Error("未获取到图片访问地址");
      };
      void prepare().catch((error: unknown) => {
        if (cancelled) return;
        setState((current) => current.requestKey === requestKey ? {
          ...current, loading: false, preparingAndroidBlob: false,
          error: error instanceof Error ? error : new Error("图片授权失败"),
        } : current);
      });
    } else if (needsAndroidBlob) {
      fetch(resolvedSrc, abortController ? { signal: abortController.signal } : undefined)
        .then((response) => {
          if (!response.ok) throw new Error(`fetch image failed: ${response.status}`);
          return response.blob();
        })
        .then((blob) => {
          const objectUrl = URL.createObjectURL(blob);
          if (cancelled) {
            URL.revokeObjectURL(objectUrl);
            return;
          }
          ownedBlobUrl = objectUrl;
          setState((current) => current.requestKey === requestKey ? {
            ...current,
            renderSrc: objectUrl,
            loading: true,
            error: null,
            preparingAndroidBlob: false,
            imageLoaded: false,
          } : current);
        })
        .catch((error: unknown) => {
          if (cancelled || (error instanceof DOMException && error.name === "AbortError")) return;
          const normalized = error instanceof Error ? error : new Error("图片加载失败");
          console.error("[attachment-image-render] Android blob fetch failed:", {
            attachmentId: source.attachmentId,
            errorName: normalized.name,
          });
          setState((current) => {
            if (current.requestKey !== requestKey) return current;
            if (current.imageLoaded) {
              return { ...current, preparingAndroidBlob: false };
            }
            return {
              ...current,
              loading: false,
              error: normalized,
              preparingAndroidBlob: false,
            };
          });
        });
    }

    return () => {
      cancelled = true;
      abortController?.abort();
      releaseRenderUrl();
      if (ownedBlobUrl) URL.revokeObjectURL(ownedBlobUrl);
    };
  }, [enabled, needsAndroidBlob, needsSignedAccess, unsignedAttachment, noteId, requestKey, resolvedSrc, source.attachmentId, rawSrc]);

  const activeState = state.requestKey === requestKey
    ? state
    : {
        requestKey,
        renderSrc: enabled && !unsignedAttachment ? resolvedSrc : "",
        loading: enabled && !!resolvedSrc,
        error: null,
        preparingAndroidBlob: needsAndroidBlob,
        imageLoaded: false,
      };
  const activeRenderSrc = activeState.renderSrc;

  const onLoad = useCallback(() => {
    signedRetryAttemptedRef.current = false;
    setState((current) => (
      current.requestKey === requestKey && current.renderSrc === activeRenderSrc
        ? { ...current, loading: false, error: null, imageLoaded: true }
        : current
    ));
    recordSlowAttachmentImage({
      noteId, attachmentId: source.attachmentId, renderSrc: activeRenderSrc,
      shownAt: shownAtRef.current, outcome: "load",
    });
  }, [activeRenderSrc, noteId, requestKey, source.attachmentId]);

  const onError = useCallback(() => {
    const recoveredOfflineUrl = invalidateOfflineAttachmentRenderUrl(activeRenderSrc);
    if (recoveredOfflineUrl) {
      setState((current) => current.requestKey === requestKey
        ? { ...current, loading: true, error: null, imageLoaded: false }
        : current);
      return;
    }

    // A signed URL can become invalid during a long editing session or after a server-side
    // permission/signing rotation. Refresh the note-scoped access map once, shared by every image
    // in that note, then let the bridge subscription re-resolve this persistent attachment node.
    // The server remains authoritative: extracting noteId from scope only selects the endpoint;
    // `/attachments/access/urls` still performs the real ACL check.
    const signedNoteId = noteId || extractNoteIdFromSignedAttachmentUrl(activeRenderSrc);
    if (
      source.attachmentId
      && signedNoteId
      && !signedRetryAttemptedRef.current
      && !activeState.preparingAndroidBlob
    ) {
      signedRetryAttemptedRef.current = true;
      setState((current) => current.requestKey === requestKey
        ? { ...current, loading: true, error: null, imageLoaded: false }
        : current);
      void refreshSignedAccess(signedNoteId)
        .then((registered) => {
          if (registered > 0) {
            // A changed signed URL triggers the access-store subscription and a new requestKey.
            // If the server returned the exact same URL, do not leave this image spinning forever.
            setState((current) => current.requestKey === requestKey
              ? {
                  ...current,
                  loading: false,
                  error: new Error("图片访问已刷新，但资源仍无法加载"),
                  imageLoaded: false,
                }
              : current);
            return;
          }
          throw new Error("未获取到新的图片访问地址");
        })
        .catch((error: unknown) => {
          const normalized = error instanceof Error ? error : new Error("图片访问续签失败");
          setState((current) => current.requestKey === requestKey
            ? { ...current, loading: false, error: normalized, imageLoaded: false }
            : current);
        });
      return;
    }

    if (!activeState.preparingAndroidBlob) {
      recordSlowAttachmentImage({
        noteId, attachmentId: source.attachmentId, renderSrc: activeRenderSrc,
        shownAt: shownAtRef.current, outcome: "error",
      });
    }
    setState((current) => {
      if (current.requestKey !== requestKey || current.renderSrc !== activeRenderSrc) return current;
      // Android 的远程地址可能先触发 mixed-content 错误；blob fetch 尚在进行时不提前宣告失败。
      if (current.preparingAndroidBlob) return current;
      return {
        ...current,
        loading: false,
        error: new Error("图片加载失败"),
        imageLoaded: false,
      };
    });
  }, [activeRenderSrc, activeState.preparingAndroidBlob, noteId, requestKey, source.attachmentId]);

  return {
    attachmentId: source.attachmentId,
    persistentSrc: source.persistentSrc,
    resolvedSrc,
    renderSrc: activeRenderSrc,
    renderKey: `${requestKey}\n${activeRenderSrc}`,
    loading: activeState.loading,
    error: activeState.error,
    onLoad,
    onError,
  };
}
