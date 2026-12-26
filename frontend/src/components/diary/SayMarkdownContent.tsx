import React from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { COMPACT_MARKDOWN_CLASS } from "@/lib/compactMarkdown";
import { cn } from "@/lib/utils";

/**
 * 说说 Markdown 渲染组件
 *
 * 轻量级 Markdown 渲染，用于说说卡片展示。
 * 安全策略：禁止原始 HTML，只允许 Markdown 语法。
 *
 * V1 支持：粗体、斜体、删除线、行内代码、代码块、引用、列表、链接
 * V1 不支持：图片语法、表格、Mermaid、数学公式
 */

interface SayMarkdownContentProps {
  content: string;
  className?: string;
}

export default function SayMarkdownContent({ content, className }: SayMarkdownContentProps) {
  return (
    <div className={className || cn("markdown-body break-words", COMPACT_MARKDOWN_CLASS)}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        // 禁止原始 HTML 渲染，防止 XSS
        disallowedElements={["script", "style", "iframe", "object", "embed", "form", "input", "textarea", "select", "button"]}
        // 链接安全处理
        components={{
          a: ({ href, children, ...props }) => {
            // 禁止 javascript: 和 data: 链接
            if (href && (href.startsWith("javascript:") || href.startsWith("data:"))) {
              return <span>{children}</span>;
            }
            return (
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer nofollow"
                {...props}
              >
                {children}
              </a>
            );
          },
          // 图片语法不渲染，显示为纯文本
          img: ({ alt, src }) => {
            return <span>![{alt}]({src})</span>;
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
