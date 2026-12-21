import { useCallback } from "react";
import { Editor } from "@tiptap/react";
import { prompt as promptDialog } from "@/components/ui/confirm";
import type { TFunction } from "i18next";

interface LinkActionsOptions {
  editor: Editor | null;
  t: TFunction;
}

export function useLinkActions({ editor, t }: LinkActionsOptions) {
  // ---------- 链接编辑：弹项目统一 prompt 弹窗，工具栏 & 链接气泡共用 ----------
  // 抽成共享回调避免两处重复 ~40 行 prompt + 解析 + apply 逻辑。
  // 输入框支持 markdown.com.cn 标准 `https://x.com "标题"` 写法，
  // 解析时把空格后的 "..." 部分作为 link mark 的 title 属性。
  // range 参数：hover 触发时传入该 link 在文档里的位置，先切换选区再读取/修改；
  //   caret 触发时不传，使用当前选区原语义不变。
  const openLinkEditor = useCallback(async (range?: { from: number; to: number }) => {
    if (!editor) return;
    if (range && range.from < range.to) {
      editor.chain().focus().setTextSelection(range).run();
    }
    const { from, to, empty } = editor.state.selection;
    const previousAttrs = editor.getAttributes("link") as { href?: string; title?: string | null };
    const previous = previousAttrs?.href ?? "";
    const previousTitle = previousAttrs?.title ?? "";
    const defaultValue = previous
      ? previousTitle
        ? `${previous} "${previousTitle}"`
        : previous
      : "https://";

    const url = await promptDialog({
      title: t("tiptap.link"),
      placeholder: 'https://example.com  或  https://example.com "标题"',
      defaultValue,
      confirmText: t("common.confirm"),
      cancelText: t("common.cancel"),
      allowEmpty: true, // 空字符串 = 移除链接，必须开
    });
    if (url == null) return;

    const trimmed = url.trim();
    if (!trimmed) {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
      return;
    }

    const match = trimmed.match(/^(\S+)(?:\s+"([^"]*)")?$/);
    const rawHref = (match?.[1] ?? trimmed).trim();
    const linkTitle = match?.[2] ?? null;

    const safe = /^(https?:|mailto:|tel:|\/|#)/i.test(rawHref)
      ? rawHref
      : `https://${rawHref}`;

    const attrs: { href: string; title?: string | null } = { href: safe };
    if (linkTitle) attrs.title = linkTitle;

    if (empty) {
      // 光标在已有链接里：先扩到整段链接再 setLink，覆盖现有 mark
      // 完全空选区且不在链接上：直接插入 URL 文本并打 mark
      if (editor.isActive("link")) {
        editor.chain().focus().extendMarkRange("link").setLink(attrs).run();
      } else {
        editor
          .chain()
          .focus()
          .insertContent({
            type: "text",
            text: rawHref,
            marks: [{ type: "link", attrs }],
          })
          .run();
      }
    } else {
      editor.chain().focus().setTextSelection({ from, to }).extendMarkRange("link").setLink(attrs).run();
    }
  }, [editor, t]);

  // 取消链接：扩到 link mark 范围后 unsetLink。
  // range 参数：hover 触发时传入该 link 位置，避免“鼠标在链接上但光标不在”时静默失败。
  const removeLink = useCallback((range?: { from: number; to: number }) => {
    if (!editor) return;
    if (range && range.from < range.to) {
      editor.chain().focus().setTextSelection(range).extendMarkRange("link").unsetLink().run();
      return;
    }
    editor.chain().focus().extendMarkRange("link").unsetLink().run();
  }, [editor]);

  // 打开链接：在新窗口/新标签页里打开 href
  const openLinkUrl = useCallback((href: string) => {
    if (!href) return;
    window.open(href, "_blank", "noopener,noreferrer");
  }, []);

  return { openLinkEditor, removeLink, openLinkUrl };
}
