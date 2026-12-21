import React, { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { NodeViewWrapper, NodeViewProps, ReactNodeViewRenderer } from "@tiptap/react";
import type { NodeViewRendererProps } from "@tiptap/core";
import {
  getPersistentImageTransform,
  normalizeImageFlipX,
  normalizeImageRotation,
  resolveImageBorderVisible,
  type ImageRotation,
} from "@/lib/imageNodeTransformBootstrap";
import { getEditorEditableSnapshot, subscribeEditorEditable } from "@/lib/editorEditableStore";
import { useEditorExperiencePrefs } from "@/lib/editorExperiencePreferences";
import { AttachmentNoteContext, useAttachmentImageRenderSource } from "@/hooks/useAttachmentImageRenderSource";
import { useLazyNodeView } from "@/hooks/useLazyNodeView";
import { applyImageTransformLayout, EditorImageRotationButtons } from "./EditorImageTransformBridge";
import { MotionPhotoOverlay } from "./MotionPhotoOverlay";
import { downloadAttachment } from "@/lib/downloadFile";
import {
  startMobileImageTouchDrag,
  type MobileImageTouchDragHandle,
} from "@/lib/mobileImageTouchDrag";
import { useTranslation } from "react-i18next";

/**
 * Tiptap Image 扩展的自定义 NodeView。
 *
 * 大文档模式下 wrapper 仍始终存在，保证 ProseMirror position、选区和事务连续；
 * 只有图片请求、解码和内部 DOM 会延迟到节点接近视口时执行。
 */
type Corner = "nw" | "ne" | "sw" | "se";

const MIN_WIDTH = 40;
const MAX_WIDTH = 4000;

export function createResizableImageNodeView() {
  const render = ReactNodeViewRenderer(ResizableImageView);
  return (props: NodeViewRendererProps) => {
    const view = render(props);
    // Before EditorContent mounts, Tiptap returns an empty view and ProseMirror falls back to
    // <img src="/api/attachments/...">. Keep a placeholder until React owns the signed source.
    return view.dom ? view : { dom: document.createElement(props.node.isInline ? "span" : "div") };
  };
}

export function ResizableImageView(props: NodeViewProps) {
  const { i18n } = useTranslation();
  const english = i18n.language?.toLowerCase().startsWith("en");
  const chinese = (i18n.resolvedLanguage || i18n.language || "").toLowerCase().startsWith("zh");
  const { node, updateAttributes, selected, editor, getPos } = props;
  const { src, alt, title } = node.attrs as { src?: string; alt?: string; title?: string };
  const initialWidth = (node.attrs as { width?: number | string | null }).width ?? null;
  const { prefs: editorExperience } = useEditorExperiencePrefs();
  const noteId = useContext(AttachmentNoteContext);
  const editable = useSyncExternalStore(
    useCallback((listener) => subscribeEditorEditable(editor, listener), [editor]),
    () => getEditorEditableSnapshot(editor),
  );
  const persistedRotation = normalizeImageRotation(node.attrs.rotation);
  const [temporaryRotation, setTemporaryRotation] = useState<ImageRotation | null>(null);
  useLayoutEffect(() => setTemporaryRotation(null), [editable, node, noteId]);
  const rotation = editable ? persistedRotation : temporaryRotation ?? persistedRotation;
  const flipX = normalizeImageFlipX(node.attrs.flipX);
  const showBorder = resolveImageBorderVisible(node.attrs.border, editorExperience.showImageBorder);
  const imageTransform = getPersistentImageTransform(rotation, flipX);

  const imgRef = useRef<HTMLImageElement | null>(null);
  const wrapperRef = useRef<HTMLSpanElement | null>(null);
  const {
    lazyEnabled,
    shouldRenderHeavyContent,
    observeRef,
  } = useLazyNodeView<HTMLSpanElement>({ forceMount: selected });
  const setWrapperElement = useCallback((element: HTMLSpanElement | null) => {
    wrapperRef.current = element;
    observeRef(element);
  }, [observeRef]);

  useLayoutEffect(() => {
    // 公开知识库不挂载全局图片桥，图片和旋转按钮的布局仍需各自保持正确。
    if (!noteId && !editable && shouldRenderHeavyContent && wrapperRef.current) {
      applyImageTransformLayout(wrapperRef.current, rotation, flipX);
    }
  }, [noteId, editable, rotation, flipX, shouldRenderHeavyContent]);

  // 拖拽过程中的临时宽度。未在拖拽时为 null，渲染走 attribute 的 width。
  const [draftWidth, setDraftWidth] = useState<number | null>(null);
  const [isTouchDragging, setIsTouchDragging] = useState(false);
  const dragStateRef = useRef<{
    startX: number;
    startWidth: number;
    corner: Corner;
    symmetric: boolean;
  } | null>(null);
  const touchDragSessionRef = useRef<MobileImageTouchDragHandle | null>(null);
  const lastPointerTypeRef = useRef<string>("");

  const commitWidth = useCallback(
    (w: number) => {
      const clamped = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(w)));
      updateAttributes({ width: clamped });
    },
    [updateAttributes],
  );

  const computeNextWidth = useCallback((dx: number, modifierAlt: boolean) => {
    const st = dragStateRef.current;
    if (!st) return null;
    const dirSign = st.corner === "ne" || st.corner === "se" ? 1 : -1;
    const factor = modifierAlt || st.symmetric ? 2 : 1;
    return Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, st.startWidth + dirSign * dx * factor));
  }, []);

  const handleMouseMove = useCallback(
    (e: MouseEvent) => {
      const st = dragStateRef.current;
      if (!st) return;
      const next = computeNextWidth(e.clientX - st.startX, e.altKey);
      if (next != null) setDraftWidth(next);
    },
    [computeNextWidth],
  );

  const handleMouseUp = useCallback(() => {
    const st = dragStateRef.current;
    dragStateRef.current = null;
    window.removeEventListener("mousemove", handleMouseMove);
    window.removeEventListener("mouseup", handleMouseUp);
    document.body.style.userSelect = "";
    document.body.style.cursor = "";
    setDraftWidth((w) => {
      if (w != null && st) commitWidth(w);
      return null;
    });
  }, [handleMouseMove, commitWidth]);

  const handleMouseDown = useCallback(
    (e: React.MouseEvent, corner: Corner) => {
      if (!editable) return;
      e.preventDefault();
      e.stopPropagation();
      const img = imgRef.current;
      const startWidth =
        (typeof initialWidth === "number" && initialWidth)
        || (img?.getBoundingClientRect().width ?? img?.naturalWidth ?? 300);
      dragStateRef.current = {
        startX: e.clientX,
        startWidth,
        corner,
        symmetric: e.altKey,
      };
      setDraftWidth(startWidth);
      document.body.style.userSelect = "none";
      document.body.style.cursor = corner === "ne" || corner === "sw" ? "nesw-resize" : "nwse-resize";
      window.addEventListener("mousemove", handleMouseMove);
      window.addEventListener("mouseup", handleMouseUp);
    },
    [editable, initialWidth, handleMouseMove, handleMouseUp],
  );

  const handleTouchMove = useCallback(
    (e: TouchEvent) => {
      const st = dragStateRef.current;
      if (!st) return;
      const touch = e.touches[0] ?? e.changedTouches[0];
      if (!touch) return;
      if (e.cancelable) e.preventDefault();
      const next = computeNextWidth(touch.clientX - st.startX, false);
      if (next != null) setDraftWidth(next);
    },
    [computeNextWidth],
  );

  const handleTouchEnd = useCallback(() => {
    const st = dragStateRef.current;
    dragStateRef.current = null;
    window.removeEventListener("touchmove", handleTouchMove);
    window.removeEventListener("touchend", handleTouchEnd);
    window.removeEventListener("touchcancel", handleTouchEnd);
    setDraftWidth((w) => {
      if (w != null && st) commitWidth(w);
      return null;
    });
  }, [handleTouchMove, commitWidth]);

  const handleTouchStart = useCallback(
    (e: React.TouchEvent, corner: Corner) => {
      if (!editable || e.touches.length !== 1) return;
      e.preventDefault();
      e.stopPropagation();
      const touch = e.touches[0];
      const img = imgRef.current;
      const startWidth =
        (typeof initialWidth === "number" && initialWidth)
        || (img?.getBoundingClientRect().width ?? img?.naturalWidth ?? 300);
      dragStateRef.current = {
        startX: touch.clientX,
        startWidth,
        corner,
        symmetric: false,
      };
      setDraftWidth(startWidth);
      window.addEventListener("touchmove", handleTouchMove, { passive: false });
      window.addEventListener("touchend", handleTouchEnd);
      window.addEventListener("touchcancel", handleTouchEnd);
    },
    [editable, initialWidth, handleTouchMove, handleTouchEnd],
  );

  const handleImageTouchStart = useCallback(
    (e: React.TouchEvent<HTMLSpanElement>) => {
      lastPointerTypeRef.current = "touch";
      if (!editable || !editor || editor.isDestroyed || e.touches.length !== 1) return;
      if (dragStateRef.current) return;
      const target = e.target instanceof Element ? e.target : null;
      if (target?.closest("[data-image-resize-handle], button, a")) return;
      const wrapperEl = wrapperRef.current;
      const touch = e.touches[0];
      if (!wrapperEl || !touch) return;

      touchDragSessionRef.current?.cancel();
      touchDragSessionRef.current = startMobileImageTouchDrag({
        view: editor.view,
        getPos: () => (typeof getPos === "function" ? getPos() : undefined),
        wrapperEl,
        imgEl: imgRef.current,
        startX: touch.clientX,
        startY: touch.clientY,
        onActiveChange: setIsTouchDragging,
      });
    },
    [editable, editor, getPos],
  );

  useEffect(() => {
    if (!editable) {
      touchDragSessionRef.current?.cancel();
      touchDragSessionRef.current = null;
    }
  }, [editable]);

  useEffect(() => () => {
    touchDragSessionRef.current?.cancel();
    touchDragSessionRef.current = null;
    if (!dragStateRef.current) return;
    window.removeEventListener("mousemove", handleMouseMove);
    window.removeEventListener("mouseup", handleMouseUp);
    window.removeEventListener("touchmove", handleTouchMove);
    window.removeEventListener("touchend", handleTouchEnd);
    window.removeEventListener("touchcancel", handleTouchEnd);
    document.body.style.userSelect = "";
    document.body.style.cursor = "";
    dragStateRef.current = null;
  }, [handleMouseMove, handleMouseUp, handleTouchMove, handleTouchEnd]);

  // 图片操作菜单使用 fixed 视口坐标，TiptapEditor 会在 selectionUpdate 时根据
  // 当前图片 DOMRect 重新计算位置。滚动不会改变 ProseMirror selection，因此
  // 选中图片后继续滚动时原菜单会停留在旧坐标。仅在图片处于选中态时监听滚动/
  // resize，并用 rAF 合并高频事件，复用现有 selectionUpdate 定位链路重新锚定。
  useEffect(() => {
    if (!selected || !editable || !editor || editor.isDestroyed) return;

    let frame = 0;
    const scheduleToolbarReposition = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        if (editor.isDestroyed) return;
        editor.emit("selectionUpdate", { editor, transaction: editor.state.tr });
      });
    };

    window.addEventListener("scroll", scheduleToolbarReposition, true);
    window.addEventListener("resize", scheduleToolbarReposition);
    return () => {
      window.removeEventListener("scroll", scheduleToolbarReposition, true);
      window.removeEventListener("resize", scheduleToolbarReposition);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [editable, editor, selected]);

  const imageRender = useAttachmentImageRenderSource(src, { enabled: shouldRenderHeavyContent });
  const finalSrc = imageRender.renderSrc;
  const imgError = !!imageRender.error;
  const displayWidth = draftWidth ?? (typeof initialWidth === "number" ? initialWidth : null);
  const [resolutionHint, setResolutionHint] = useState<string | null>(null);
  useEffect(() => {
    if (!selected || !shouldRenderHeavyContent) return;
    const image = imgRef.current;
    if (!image) return;
    const measure = () => {
      const dpr = window.devicePixelRatio || 1;
      setResolutionHint(image.naturalWidth && image.clientWidth * dpr > image.naturalWidth * 1.05
        ? `${image.naturalWidth} × ${image.naturalHeight} → ${image.clientWidth} × ${image.clientHeight} (DPR ${dpr})`
        : null);
    };
    measure();
    image.addEventListener("load", measure);
    window.addEventListener("resize", measure);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(image);
    return () => {
      image.removeEventListener("load", measure);
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, [selected, shouldRenderHeavyContent, imageRender.renderKey, displayWidth]);
  const placeholderWidth = Math.max(120, Math.min(displayWidth || 320, 640));
  const placeholderHeight = Math.max(96, Math.min(Math.round(placeholderWidth * 0.56), 360));

  const isCoarsePointer =
    typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)")?.matches;

  // Android WebView / 移动浏览器上，长按 draggable="true" 会触发原生 HTML5 dragstart，
  // 但因为缺少 mousedown，Tiptap NodeView.stopEvent 不会把 isDragging 置 true，导致
  // 拖影飘起却无法真正移动。在触屏交互下禁用外层原生 draggable 并拦截触摸 dragstart，
  // 由 startMobileImageTouchDrag 接管；桌面鼠标拖拽保持原样不受影响。
  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;
    const host = wrapper.closest<HTMLElement>(".react-renderer.node-image") ?? wrapper.parentElement;
    if (!host) return;

    const syncNativeDraggable = (allowNativeDrag: boolean) => {
      if (host.draggable !== allowNativeDrag) {
        host.draggable = allowNativeDrag;
      }
    };

    if (isCoarsePointer) {
      syncNativeDraggable(false);
    }

    const handlePointerDown = (event: PointerEvent) => {
      lastPointerTypeRef.current = event.pointerType || "";
      if (event.pointerType === "mouse") {
        syncNativeDraggable(editable);
      } else if (event.pointerType === "touch") {
        syncNativeDraggable(false);
      }
    };

    const handleDragStartCapture = (event: DragEvent) => {
      if (lastPointerTypeRef.current === "touch" || (isCoarsePointer && lastPointerTypeRef.current !== "mouse")) {
        event.preventDefault();
        event.stopPropagation();
      }
    };

    host.addEventListener("pointerdown", handlePointerDown, true);
    host.addEventListener("dragstart", handleDragStartCapture, true);
    return () => {
      host.removeEventListener("pointerdown", handlePointerDown, true);
      host.removeEventListener("dragstart", handleDragStartCapture, true);
    };
  }, [editable, isCoarsePointer]);

  const handleSize = isCoarsePointer ? 16 : 10;
  const handleOffset = -Math.floor(handleSize / 2);
  const handleBase: React.CSSProperties = {
    position: "absolute",
    width: handleSize,
    height: handleSize,
    background: "#3b82f6",
    border: "1.5px solid #ffffff",
    borderRadius: 2,
    boxShadow: "0 0 0 1px rgba(0,0,0,0.08)",
    zIndex: 10,
    userSelect: "none",
    touchAction: "none",
  };

  return (
    <NodeViewWrapper
      as="span"
      data-drag-handle
      data-swipe-blocker={editable ? "true" : undefined}
      data-touch-dragging={isTouchDragging ? "true" : undefined}
      data-image-rotation={rotation}
      data-image-flip-x={flipX ? "true" : "false"}
      data-image-border={showBorder ? "show" : "none"}
      data-heavy-node-state={shouldRenderHeavyContent ? "mounted" : "deferred"}
      className="resizable-image-wrapper group/image"
      onTouchStart={handleImageTouchStart}
      style={{
        display: "inline-block",
        position: "relative",
        maxWidth: "100%",
        margin: "0.25rem 0.375rem",
        lineHeight: 0,
        outline: selected ? "2px solid #3b82f6" : "none",
        outlineOffset: 2,
        borderRadius: 8,
        opacity: isTouchDragging ? 0.35 : undefined,
        WebkitTouchCallout: editable ? "none" : undefined,
        transform: imageTransform || undefined,
        transformOrigin: "center center",
        transition: "transform 160ms ease, opacity 120ms ease",
        contentVisibility: lazyEnabled ? "auto" : undefined,
        containIntrinsicSize: lazyEnabled ? `auto ${placeholderHeight}px` : undefined,
      }}
      ref={setWrapperElement}
    >
      {shouldRenderHeavyContent ? (
        imgError ? (
          <span
            contentEditable={false}
            data-image-load-error="true"
            role="status"
            style={{
              display: "inline-flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 6,
              width: displayWidth != null ? `${Math.max(displayWidth, 160)}px` : undefined,
              minWidth: 160,
              maxWidth: "100%",
              minHeight: 72,
              padding: "12px 16px",
              borderRadius: 8,
              border: "1px dashed rgba(128,128,128,0.32)",
              background: "rgba(128,128,128,0.06)",
              color: "#6b7280",
              fontSize: 12,
              lineHeight: 1.5,
              textAlign: "center",
              whiteSpace: "normal",
              wordBreak: "break-word",
              verticalAlign: "middle",
            }}
          >
            <span style={{ fontWeight: 500 }}>图片加载失败</span>
            {alt ? (
              <span
                title={alt}
                style={{
                  maxWidth: "100%",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  fontSize: 11,
                  opacity: 0.78,
                }}
              >
                {alt}
              </span>
            ) : null}
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                void downloadAttachment(src || "", alt || "photo").catch(() => {});
              }}
              style={{
                lineHeight: 1.5,
                textDecoration: "underline",
                whiteSpace: "nowrap",
                cursor: "pointer",
              }}
            >
              下载原件
            </button>
          </span>
        ) : (
          <img
            key={imageRender.renderKey}
            ref={imgRef}
            src={finalSrc || undefined}
            alt={alt ?? ""}
            title={title ?? undefined}
            data-image-border={showBorder ? "show" : "none"}
            loading="lazy"
            decoding="async"
            className={showBorder ? "rounded-lg max-w-full shadow-md" : "rounded-lg max-w-full"}
            width={displayWidth ?? undefined}
            style={{
              display: "block",
              width: displayWidth != null ? `${displayWidth}px` : undefined,
              height: "auto",
              maxWidth: "100%",
              outline: showBorder ? "1px solid rgba(0, 0, 0, 0.18)" : "none",
              outlineOffset: 0,
            }}
            draggable={false}
            onLoad={imageRender.onLoad}
            onError={imageRender.onError}
          />
        )
      ) : (
        <span
          contentEditable={false}
          aria-label="图片将在滚动到附近时加载"
          style={{
            display: "inline-flex",
            width: placeholderWidth,
            maxWidth: "100%",
            height: placeholderHeight,
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 8,
            border: "1px solid rgba(128,128,128,0.22)",
            background: "rgba(128,128,128,0.06)",
            color: "rgba(128,128,128,0.75)",
            fontSize: 12,
            lineHeight: 1.4,
          }}
        >
          图片将在滚动到附近时加载
        </span>
      )}

      {!editable && shouldRenderHeavyContent && !imgError && !!finalSrc && (
        <span
          contentEditable={false}
          role="group"
          aria-label={chinese ? "临时旋转图片" : "Temporarily rotate image"}
          data-nowen-readonly-image-rotation=""
          className="absolute right-1 top-1 z-20 inline-flex gap-0.5 rounded-md border border-app-border bg-app-elevated p-0.5 shadow-md [&_button]:min-h-8 [&_button]:min-w-8 [@media(hover:hover)]:pointer-events-none [@media(hover:hover)]:opacity-0 group-hover/image:pointer-events-auto group-hover/image:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100"
          onClick={(event) => { event.preventDefault(); event.stopPropagation(); }}
        >
          <EditorImageRotationButtons
            english={!chinese}
            temporary
            onRotate={(delta) => {
              if (!editor.isEditable) {
                setTemporaryRotation((current) => normalizeImageRotation((current ?? persistedRotation) + delta));
              }
            }}
          />
        </span>
      )}

      {shouldRenderHeavyContent && !imgError && !!finalSrc && <MotionPhotoOverlay source={src || ""} />}

      {shouldRenderHeavyContent && selected && editable && (
        <span contentEditable={false} style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
          {resolutionHint && (
            <span title={resolutionHint} className="absolute bottom-1 left-1 max-w-full rounded bg-black/65 px-1.5 py-1 text-[11px] leading-normal text-white">
              {english ? "Image resolution is too low; may look blurry" : "当前图片分辨率不足，可能模糊"}
            </span>
          )}
          <span
            data-image-resize-handle="true"
            onMouseDown={(e) => handleMouseDown(e, "nw")}
            onTouchStart={(e) => handleTouchStart(e, "nw")}
            style={{ ...handleBase, top: handleOffset, left: handleOffset, cursor: "nwse-resize", pointerEvents: "auto" }}
          />
          <span
            data-image-resize-handle="true"
            onMouseDown={(e) => handleMouseDown(e, "ne")}
            onTouchStart={(e) => handleTouchStart(e, "ne")}
            style={{ ...handleBase, top: handleOffset, right: handleOffset, cursor: "nesw-resize", pointerEvents: "auto" }}
          />
          <span
            data-image-resize-handle="true"
            onMouseDown={(e) => handleMouseDown(e, "sw")}
            onTouchStart={(e) => handleTouchStart(e, "sw")}
            style={{ ...handleBase, bottom: handleOffset, left: handleOffset, cursor: "nesw-resize", pointerEvents: "auto" }}
          />
          <span
            data-image-resize-handle="true"
            onMouseDown={(e) => handleMouseDown(e, "se")}
            onTouchStart={(e) => handleTouchStart(e, "se")}
            style={{ ...handleBase, bottom: handleOffset, right: handleOffset, cursor: "nwse-resize", pointerEvents: "auto" }}
          />

          {draftWidth != null && (
            <span
              contentEditable={false}
              style={{
                position: "absolute",
                bottom: 6,
                right: 6,
                padding: "2px 6px",
                borderRadius: 4,
                background: "rgba(0,0,0,0.65)",
                color: "#fff",
                fontSize: 11,
                fontFamily: 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace',
                pointerEvents: "none",
              }}
            >
              {Math.round(draftWidth)}px
              {dragStateRef.current?.symmetric ? " · ⌥" : ""}
            </span>
          )}
        </span>
      )}
    </NodeViewWrapper>
  );
}

export default ResizableImageView;
