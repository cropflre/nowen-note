import React, { useEffect, useRef } from "react";
import { Editor } from "@tiptap/react";
import { posToDOMRect } from "@tiptap/core";
import { TextSelection, NodeSelection } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import { getImageToolbarPosition, shouldKeepImageActionsOpenOnBlur } from "@/lib/imageToolbar";
import {
  resolveEditorBubbleKind,
  resolveEditorBubblePosition,
  type BubbleSelectionKind,
} from "@/lib/editorBubbleSelection";
import { findTextAction, type TextAction } from "@/lib/textActions";
import { type CapturedTextFormat } from "@/lib/formatPainter";
import type { Setter, BubblePosition, TableBubble, LinkBubble } from "./bubbleTypes";

interface SelectionBubblesOptions {
  editor: Editor | null;
  setBubble: Setter<BubblePosition>;
  setImageBubble: Setter<BubblePosition>;
  setLinkBubble: Setter<LinkBubble>;
  setTableBubble: Setter<TableBubble>;
  formatPainterRef: React.MutableRefObject<CapturedTextFormat | null>;
  setSelectedTextAction: Setter<TextAction | null>;
  linkHoverCloseTimer: React.MutableRefObject<NodeJS.Timeout | null>;
}

export function useSelectionBubbles({
  editor,
  setBubble,
  setImageBubble,
  setLinkBubble,
  setTableBubble,
  formatPainterRef,
  setSelectedTextAction,
  linkHoverCloseTimer,
}: SelectionBubblesOptions) {
  // ---------- 手动选区气泡菜单定位 ----------
  // 监听 selectionUpdate / blur，计算浮动菜单坐标（fixed 定位，视口坐标）
  //
  // 触屏避让策略（2026-05-18，按用户反馈"系统复制菜单遮挡选区工具栏"修复）：
  //   Android / iOS 长按文本时系统会自动弹原生 ActionMode（剪切/复制/全选/朗读），
  //   默认显示在**选区上方**。我们的自定义气泡也默认放上方，两者会精确重叠。
  //   - 检测最近一次 pointer 事件 type 是否为 "touch"（350ms 内）；
  //   - 若是，则气泡放在**选区下方**（top = bottom + 8），错开系统菜单；
  //   - 若选区已经接近视口底部，则贴住可视区域底部，不再回到系统菜单所在的上方；
  //   - 鼠标 / 桌面端依然按"上方居中"逻辑，不变。
  const lastTouchAtRef = useRef<number>(0);
  useEffect(() => {
    const onPointer = (e: PointerEvent) => {
      if (e.pointerType === "touch") lastTouchAtRef.current = Date.now();
    };
    window.addEventListener("pointerdown", onPointer, { passive: true });
    window.addEventListener("pointerup", onPointer, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("pointerup", onPointer);
    };
  }, []);

  useEffect(() => {
    if (!editor) return;

    /**
     * 根据选区矩形计算气泡位置：
     *   - desktop / 鼠标：上方居中（top = rect.top - 44）
     *   - 触屏：下方居中（top = rect.bottom + 8），错开系统 ActionMode
     *   - 触屏 & 选区贴近视口底部：贴住可视区域底部
     */
    const placeBubble = (rect: { top: number; bottom: number; left: number; right: number; width: number }, bubbleHeight = 40, bubbleWidth = 220) => {
      const visualViewport = window.visualViewport;
      const isNativeAndroidSurface = document.documentElement.getAttribute("data-native") === "android";
      return resolveEditorBubblePosition({
        anchorTop: rect.top,
        anchorBottom: rect.bottom,
        centerX: rect.left + rect.width / 2,
        bubbleHeight,
        bubbleWidth,
        viewportTop: visualViewport?.offsetTop ?? 0,
        viewportLeft: visualViewport?.offsetLeft ?? 0,
        viewportWidth: visualViewport?.width ?? window.innerWidth,
        viewportHeight: visualViewport?.height ?? window.innerHeight,
        // Android long-press selection can arrive after the old 800ms pointer window.
        touchLayout: isNativeAndroidSurface || Date.now() - lastTouchAtRef.current < 800,
      });
    };

    const getImageSelectionRect = (pos: number) => {
      const node = editor.view.nodeDOM(pos);
      const el = node instanceof Element ? node : node?.parentElement ?? null;
      const wrapper = el?.classList.contains("resizable-image-wrapper")
        ? el
        : el?.closest?.(".resizable-image-wrapper");
      const target = wrapper ?? el?.querySelector?.("img") ?? el;
      return target instanceof Element ? target.getBoundingClientRect() : null;
    };

    const updateBubble = () => {
      const { state, view } = editor;
      const { selection } = state;
      const { from, to, empty } = selection;

      // 编辑器失焦时关闭文本气泡；图片选区保留操作入口。
      if (!view.hasFocus()) {
        setBubble(b => b.open ? { ...b, open: false } : b);
        // The mobile image sheet deliberately blurs the editor to hide the keyboard.
        // Attribute updates retain its image selection and must keep the sheet open.
        if (!shouldKeepImageActionsOpenOnBlur(selection)) {
          setImageBubble(b => b.open ? { ...b, open: false } : b);
        }
        setLinkBubble(b => b.open ? { ...b, open: false } : b);
        setTableBubble(b => b.open ? { ...b, open: false } : b);
        return;
      }

      const selectionKind: BubbleSelectionKind = empty
        ? "empty"
        : selection instanceof CellSelection
          ? "cell"
          : selection instanceof NodeSelection && selection.node.type.name === "image"
            ? "image"
            : selection instanceof TextSelection
              ? "text"
              : "other";
      const selectedText = selectionKind === "text"
        ? state.doc.textBetween(from, to, " ")
        : "";
      const bubbleKind = resolveEditorBubbleKind({
        selectionKind,
        tableActive: editor.isActive("table"),
        linkActive: editor.isActive("link"),
        hasVisibleText: selectedText.trim().length > 0,
      });

      // 空选区 → 文本/图片格式化气泡都关，但若光标停在链接里，显示链接气泡
      if (empty) {
        setBubble(b => b.open ? { ...b, open: false } : b);
        setImageBubble(b => b.open ? { ...b, open: false } : b);

        // 光标在表格里 → 显示表格操作气泡（独立于 link 气泡，因为表格里基本不会有 link）
        if (bubbleKind === "table") {
          // 用当前光标位置所在 <td>/<th> 的 DOM 作为锚定矩形
          let cellEl: HTMLElement | null = null;
          try {
            const dom = view.domAtPos(from).node as Node | null;
            const el = dom instanceof Element ? dom : dom?.parentElement ?? null;
            cellEl = el?.closest?.("td, th") as HTMLElement | null;
          } catch { /* ignore */ }
          if (cellEl) {
            const cellRect = cellEl.getBoundingClientRect();
            const { top } = placeBubble(cellRect, 40, 360);
            const cx = cellRect.left + cellRect.width / 2;
            const left = Math.max(8, Math.min(cx - 180, window.innerWidth - 370));
            const cellText = cellEl.textContent?.trim() || "";
            setTableBubble({ open: true, top, left, cellText });
          } else {
            setTableBubble(b => b.open ? { ...b, open: false } : b);
          }
        } else {
          setTableBubble(b => b.open ? { ...b, open: false } : b);
        }

        if (bubbleKind === "table") {
          setLinkBubble(b => (b.open && b.source === "caret") ? { ...b, open: false } : b);
          return;
        }

        if (bubbleKind === "link") {
          // 取整段 link mark 的范围用于定位（光标位置矩形是零宽，定位会偏）
          const $pos = state.doc.resolve(from);
          const linkType = state.schema.marks.link;
          // resolvedPos.marks() 给当前位置的所有 mark；找 link 后用 mark.attrs.href
          const linkMark = $pos.marks().find((m: any) => m.type === linkType);
          if (!linkMark) {
            // isActive("link") 也会被待用标记（storedMarks）触发，例如表情扩展替换 📎 后把链接留在待用标记里。
            // 此时光标处并没有链接：既不弹气泡，也不能拿 undefined 去比较 mark。
            setLinkBubble(b => (b.open && b.source === "caret") ? { ...b, open: false } : b);
            return;
          }
          const href = (linkMark?.attrs as { href?: string } | undefined)?.href ?? "";
          // ProseMirror 没有 getMarkRange 在 Node 上，但 Tiptap 在选区方法里有；
          // 这里用 textBetween 反查 + 从当前位置向左右扩展找 mark 边界，避免引入新依赖
          let start = from;
          let end = from;
          // 向左扩
          while (start > 0) {
            const prevPos = state.doc.resolve(start - 1);
            if (prevPos.marks().some((m: any) => m.type === linkType && m.eq(linkMark!))) {
              start -= 1;
            } else break;
          }
          // 向右扩
          while (end < state.doc.content.size) {
            const nextPos = state.doc.resolve(end);
            if (nextPos.marks().some((m: any) => m.type === linkType && m.eq(linkMark!))) {
              end += 1;
            } else break;
          }

          // 链接气泡用整段 link rect + 光标 x（避免长链接换行时居中偏到行中点）
          const linkRect = posToDOMRect(view, start, end);
          const caretRect = posToDOMRect(view, from, from);
          const { top } = placeBubble(linkRect, 40, 280);
          const cx = caretRect.left; // 光标 x（零宽矩形，left===right）
          // 气泡宽度约 280px，居中减半，并夹到视口内
          const left = Math.max(8, Math.min(cx - 140, window.innerWidth - 290));
          // 附件链接需要 filename：从 DOM 上的 <a download="..."> 属性取——
          // ProseMirror 在 link mark attrs 里不存 download，但渲染出的 DOM
          // 节点上保留了。用 view.domAtPos 拿到包裹文本的 anchor 元素。
          let filename = "";
          try {
            const dom = view.domAtPos(from).node as Node | null;
            const el = dom instanceof Element ? dom : dom?.parentElement ?? null;
            const anchor = el?.closest?.("a") as HTMLAnchorElement | null;
            filename = anchor?.getAttribute("download") ?? "";
          } catch { /* 取不到就空，下载时降级用 URL 末尾段 */ }
          setLinkBubble({ open: true, top, left, href, filename, source: "caret", from: start, to: end });
        } else {
          // 仅关闭 caret 触发的气泡，hover 触发的留给 mouse 事件去关
          setLinkBubble(b => (b.open && b.source === "caret") ? { ...b, open: false } : b);
        }
        return;
      }

      // 有选区 → 关闭 caret 链接气泡（hover 的不动），走原有文本/图片气泡逻辑
      setLinkBubble(b => (b.open && b.source === "caret") ? { ...b, open: false } : b);
      // CellSelection owns the table bubble. A TextSelection inside a cell stays textual.
      if (bubbleKind === "table") {
        setBubble(b => b.open ? { ...b, open: false } : b);
        setImageBubble(b => b.open ? { ...b, open: false } : b);
        const rect = posToDOMRect(view, from, to);
        const { top } = placeBubble(rect, 40, 360);
        const cx = rect.left + rect.width / 2;
        const left = Math.max(8, Math.min(cx - 180, window.innerWidth - 370));
        // TABLE-CELL-SMART-ACTIONS-01: 提取选区所在单元格文本
        let cellText = "";
        try {
          const dom = view.domAtPos(from).node as Node | null;
          const el = dom instanceof Element ? dom : dom?.parentElement ?? null;
          const cell = el?.closest?.("td, th") as HTMLElement | null;
          cellText = cell?.textContent?.trim() || "";
        } catch { /* ignore */ }
        setTableBubble({ open: true, top, left, cellText });
        return;
      } else {
        setTableBubble(b => b.open ? { ...b, open: false } : b);
      }

      if (bubbleKind === "image") {
        // 图片选区 → 显示图片尺寸气泡
        setBubble(b => b.open ? { ...b, open: false } : b);
        const rect = getImageSelectionRect(from) ?? posToDOMRect(view, from, to);
        const { top, left } = getImageToolbarPosition(rect, {
          width: window.innerWidth,
          height: window.innerHeight,
        });
        setImageBubble({ open: true, top, left });
      } else {
        // 文本选区 → 格式刷待应用期间不弹格式化气泡，避免遮挡目标选区
        if (formatPainterRef.current) {
          setBubble(b => b.open ? { ...b, open: false } : b);
          return;
        }
        setImageBubble(b => b.open ? { ...b, open: false } : b);
        // 若文本长度为 0（全是不可见字符）也跳过
        const text = selectedText;
        if (!text.trim().length) {
          setBubble(b => b.open ? { ...b, open: false } : b);
          setSelectedTextAction(null);
          return;
        }
        setSelectedTextAction(findTextAction(text));
        const rect = posToDOMRect(view, from, to);
        const { top, left } = placeBubble(rect, 40, 600);
        setBubble({ open: true, top, left });
      }
    };

    const onBlur = () => {
      // 延迟一帧关闭，避免点击气泡菜单按钮时因 blur 而菜单消失
      requestAnimationFrame(() => {
        if (!editor.view.hasFocus()) {
        // 如果焦点移到了弹窗内（如字号/颜色选择器），不关闭气泡菜单
          const ae = document.activeElement;
          if (ae && ae !== document.body && (ae as Element).closest?.('[data-popover]')) return;
          setBubble(b => b.open ? { ...b, open: false } : b);
          if (!shouldKeepImageActionsOpenOnBlur(editor.state.selection)) {
            setImageBubble(b => b.open ? { ...b, open: false } : b);
          }
          // 只关 caret 触发的链接气泡；hover 气泡不依赖编辑器 focus
          setLinkBubble(b => (b.open && b.source === "caret") ? { ...b, open: false } : b);
          setTableBubble(b => b.open ? { ...b, open: false } : b);
        }
      });
    };

    editor.on("selectionUpdate", updateBubble);
    editor.on("blur", onBlur);

    // ---- hover 触发链接气泡 ----
    // ProseMirror 的编辑器 DOM 不适合用 React 合成事件（需要给 contentEditable
    // 外部跳过事件体系），直接原生 addEventListener。用事件委派，在父 dom 上听
    // mouseover/mouseout，用 closest('a[href]') 过滤。
    const editorDom = editor.view.dom as HTMLElement;
    const ATTACHMENT_RE = /^\/api\/attachments\/[0-9a-fA-F-]{36}/;

    const showBubbleForAnchor = (anchor: HTMLAnchorElement) => {
      const href = anchor.getAttribute("href") || "";
      if (!href) return;
      // 附件链接优先用 download 属性；拿不到就从链接文本“📎 名字 (大小)”里抠
      let filename = anchor.getAttribute("download") || "";
      if (!filename && ATTACHMENT_RE.test(href)) {
        const txt = anchor.textContent || "";
        const m = txt.match(/📎\s*(.+?)\s*\([^)]*\)\s*$/);
        filename = m ? m[1] : txt.replace(/^📎\s*/, "");
      }
      const rect = anchor.getBoundingClientRect();
      const { top } = placeBubble(rect, 40, 280);
      // 与 caret 路径一致：气泡约 280宽，以链接横中为准，夹到视口内
      const cx = rect.left + rect.width / 2;
      const left = Math.max(8, Math.min(cx - 140, window.innerWidth - 290));
      // 从 anchor DOM 反查 ProseMirror 位置，再沿 link mark 向两侧扩到边界。
      // 拿不到位置就记 0/0，点击动作时会降级走原选区逻辑。
      let from = 0, to = 0;
      try {
        const view = editor.view;
        const pos = view.posAtDOM(anchor, 0);
        if (pos >= 0) {
          const linkType = view.state.schema.marks.link;
          let s = pos, e = pos;
          while (s > 0) {
            const $p = view.state.doc.resolve(s - 1);
            if ($p.marks().some((m: any) => m.type === linkType && m.attrs.href === href)) s -= 1;
            else break;
          }
          while (e < view.state.doc.content.size) {
            const $p = view.state.doc.resolve(e);
            if ($p.marks().some((m: any) => m.type === linkType && m.attrs.href === href)) e += 1;
            else break;
          }
          from = s; to = e;
        }
      } catch { /* 位置定不住就保持 0/0 */ }
      setLinkBubble({ open: true, top, left, href, filename, source: "hover", from, to });
    };

    const onMouseOver = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      const anchor = target?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor || !editorDom.contains(anchor)) return;
      // hover 中取消待关闭
      if (linkHoverCloseTimer.current) {
        clearTimeout(linkHoverCloseTimer.current);
        linkHoverCloseTimer.current = null;
      }
      showBubbleForAnchor(anchor);
    };

    const onMouseOut = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      const anchor = target?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor) return;
      // relatedTarget 仍在同一个 anchor 里（跨子节点移动）不算离开
      const next = e.relatedTarget as Node | null;
      if (next && anchor.contains(next)) return;
      // 延迟关闭，给鼠标从链接过渡到气泡留缓冲期
      if (linkHoverCloseTimer.current) clearTimeout(linkHoverCloseTimer.current);
      linkHoverCloseTimer.current = setTimeout(() => {
        setLinkBubble(b => (b.open && b.source === "hover") ? { ...b, open: false } : b);
      }, 150);
    };

    editorDom.addEventListener("mouseover", onMouseOver);
    editorDom.addEventListener("mouseout", onMouseOut);

    return () => {
      editor.off("selectionUpdate", updateBubble);
      editor.off("blur", onBlur);
      editorDom.removeEventListener("mouseover", onMouseOver);
      editorDom.removeEventListener("mouseout", onMouseOut);
      if (linkHoverCloseTimer.current) {
        clearTimeout(linkHoverCloseTimer.current);
        linkHoverCloseTimer.current = null;
      }
    };
  }, [editor, formatPainterRef, linkHoverCloseTimer, setBubble, setImageBubble, setLinkBubble, setSelectedTextAction, setTableBubble]);
}
