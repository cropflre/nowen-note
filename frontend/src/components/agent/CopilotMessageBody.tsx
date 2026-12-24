import { useTranslation } from "react-i18next";
import React, { useMemo, useState } from "react";
import { Check, Copy } from "lucide-react";
import { copyText } from "@/lib/clipboard";
import { computeInlineDiffSegments, unwrapAssistantContentForInsert } from "@/lib/editorCopilot";

interface CopilotMessageBodyProps {
  content: string;
  showDiff?: boolean;
  sourceSelection?: string;
}

type MdBlock =
  | { type: "code"; lang: string; code: string }
  | { type: "heading"; level: 1 | 2 | 3; text: string }
  | { type: "table"; headers: string[]; rows: string[][] }
  | { type: "quote"; lines: string[] }
  | { type: "list"; ordered: boolean; items: Array<{ text: string; checked?: boolean }> }
  | { type: "paragraph"; text: string };

/** 解析行内样式（**加粗**、`行内代码`），全程纯 React 节点，绝不注入原始 HTML。 */
function renderInline(text: string): React.ReactNode {
  const parts: React.ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith("**") && token.endsWith("**")) {
      parts.push(
        <strong key={key++} className="font-semibold text-tx-primary">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith("`") && token.endsWith("`")) {
      parts.push(
        <code
          key={key++}
          className="rounded bg-app-bg px-1 py-0.5 font-mono text-[12px] text-indigo-600 dark:text-indigo-300"
        >
          {token.slice(1, -1)}
        </code>,
      );
    }
    lastIndex = pattern.lastIndex;
  }
  if (lastIndex < text.length) parts.push(text.slice(lastIndex));
  return parts.length === 1 ? parts[0] : parts;
}

function parseTableLine(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((c) => c.trim());
}

function isTableSeparator(line: string): boolean {
  return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(line);
}

function parseMarkdownBlocks(raw: string): MdBlock[] {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const blocks: MdBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      i++;
      continue;
    }

    // 围栏代码块
    const fence = /^```([^\s`]*)\s*$/.exec(trimmed);
    if (fence) {
      const lang = fence[1] || "";
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ type: "code", lang, code: codeLines.join("\n") });
      continue;
    }

    // 标题
    const heading = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (heading) {
      blocks.push({
        type: "heading",
        level: heading[1].length as 1 | 2 | 3,
        text: heading[2].trim(),
      });
      i++;
      continue;
    }

    // Markdown 表格
    if (trimmed.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = parseTableLine(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes("|")) {
        rows.push(parseTableLine(lines[i]));
        i++;
      }
      blocks.push({ type: "table", headers, rows });
      continue;
    }

    // 引用块
    if (trimmed.startsWith(">")) {
      const qLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      blocks.push({ type: "quote", lines: qLines });
      continue;
    }

    // 无序 / 任务列表
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: Array<{ text: string; checked?: boolean }> = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const body = lines[i].replace(/^\s*[-*+]\s+/, "");
        const todo = /^\[([ xX])\]\s+(.*)$/.exec(body);
        if (todo) {
          items.push({ text: todo[2], checked: todo[1].toLowerCase() === "x" });
        } else {
          items.push({ text: body });
        }
        i++;
      }
      blocks.push({ type: "list", ordered: false, items });
      continue;
    }

    // 有序列表
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: Array<{ text: string }> = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        items.push({ text: lines[i].replace(/^\s*\d+[.)]\s+/, "") });
        i++;
      }
      blocks.push({ type: "list", ordered: true, items });
      continue;
    }

    // 普通段落（连续非结构行合并）
    const pLines: string[] = [line];
    i++;
    while (
      i < lines.length
      && lines[i].trim() !== ""
      && !/^```/.test(lines[i].trim())
      && !/^#{1,3}\s+/.test(lines[i].trim())
      && !lines[i].trim().startsWith(">")
      && !/^\s*[-*+]\s+/.test(lines[i])
      && !/^\s*\d+[.)]\s+/.test(lines[i])
      && !(lines[i].trim().includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
    ) {
      pLines.push(lines[i]);
      i++;
    }
    blocks.push({ type: "paragraph", text: pLines.join("\n") });
  }

  return blocks;
}

function CodeBlockView({ lang, code }: { lang: string; code: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  return (
    <div className="my-1.5 overflow-hidden rounded-lg border border-app-border bg-app-bg">
      <div className="flex items-center justify-between border-b border-app-border px-2.5 py-1 text-[10px] text-tx-tertiary">
        <span className="font-mono uppercase">{lang || "code"}</span>
        <button
          type="button"
          onClick={async () => {
            const ok = await copyText(code);
            if (ok) {
              setCopied(true);
              setTimeout(() => setCopied(false), 1400);
            }
          }}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-tx-secondary hover:bg-app-hover hover:text-tx-primary"
        >
          {copied ? <Check size={10} className="text-emerald-500" /> : <Copy size={10} />}
          <span>{copied ? t("remainingAiUi.copied") : t("remainingAiUi.copyCode")}</span>
        </button>
      </div>
      <pre className="overflow-x-auto p-2.5 font-mono text-[12px] leading-relaxed text-tx-primary">
        <code>{code}</code>
      </pre>
    </div>
  );
}

/**
 * 编辑器 AI 副驾消息正文渲染器：
 * - 默认安全渲染常见 Markdown（标题/列表/待办/表格/引用/代码块/加粗/行内代码）
 * - 支持一键切换「选区原文对比」红绿 Diff 视图
 * - 全程纯 React 元素，无 innerHTML，彻底避免 XSS 风险
 */
export default function CopilotMessageBody({
  content,
  showDiff = false,
  sourceSelection,
}: CopilotMessageBodyProps) {
  const { t } = useTranslation();
  const blocks = useMemo(() => parseMarkdownBlocks(content), [content]);
  const diffSegments = useMemo(() => {
    if (!showDiff || !sourceSelection) return null;
    return computeInlineDiffSegments(sourceSelection, unwrapAssistantContentForInsert(content));
  }, [showDiff, sourceSelection, content]);

  if (diffSegments) {
    const multiLine = sourceSelection?.includes("\n") || content.includes("\n");
    return (
      <div className="space-y-1 text-xs leading-relaxed">
        <div className="flex items-center gap-2 text-[10px] text-tx-tertiary">
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-rose-500/70" />
            {t("remainingAiUi.removed")}
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-emerald-500/70" />
            {t("remainingAiUi.added")}
          </span>
        </div>
        <div className="rounded-lg border border-app-border bg-app-bg/70 p-2 whitespace-pre-wrap break-words">
          {diffSegments.map((seg, idx) => {
            if (seg.type === "del") {
              return (
                <del
                  key={idx}
                  className={`${multiLine ? "block my-0.5 px-1.5 py-0.5" : "px-0.5"} rounded bg-rose-500/15 text-rose-700 dark:text-rose-300`}
                >
                  {seg.text}
                </del>
              );
            }
            if (seg.type === "add") {
              return (
                <ins
                  key={idx}
                  className={`${multiLine ? "block my-0.5 px-1.5 py-0.5" : "px-0.5"} rounded bg-emerald-500/15 text-emerald-700 no-underline dark:text-emerald-300`}
                >
                  {seg.text}
                </ins>
              );
            }
            return (
              <span key={idx} className={multiLine ? "block my-0.5 text-tx-secondary" : "text-tx-primary"}>
                {seg.text}
              </span>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-1.5 text-sm leading-relaxed break-words">
      {blocks.map((block, idx) => {
        if (block.type === "code") {
          return <CodeBlockView key={idx} lang={block.lang} code={block.code} />;
        }
        if (block.type === "heading") {
          const cls = block.level === 1
            ? "text-[15px] font-bold text-tx-primary pt-1"
            : block.level === 2
              ? "text-sm font-semibold text-tx-primary pt-0.5"
              : "text-[13px] font-semibold text-tx-primary";
          return <div key={idx} className={cls}>{renderInline(block.text)}</div>;
        }
        if (block.type === "quote") {
          return (
            <blockquote
              key={idx}
              className="border-l-2 border-indigo-400/60 bg-indigo-500/5 py-1 pl-2.5 pr-2 text-xs text-tx-secondary"
            >
              {block.lines.map((line, i) => (
                <div key={i}>{renderInline(line)}</div>
              ))}
            </blockquote>
          );
        }
        if (block.type === "table") {
          return (
            <div key={idx} className="my-1.5 overflow-x-auto rounded-lg border border-app-border">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="bg-app-bg/80">
                  <tr>
                    {block.headers.map((h, ci) => (
                      <th key={ci} className="border-b border-app-border px-2 py-1 font-semibold text-tx-primary">
                        {renderInline(h)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, ri) => (
                    <tr key={ri} className="border-b border-app-border/60 last:border-b-0">
                      {block.headers.map((_, ci) => (
                        <td key={ci} className="px-2 py-1 text-tx-secondary">
                          {renderInline(row[ci] ?? "")}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        if (block.type === "list") {
          const Tag = block.ordered ? "ol" : "ul";
          return (
            <Tag
              key={idx}
              className={`space-y-1 pl-4 text-[13px] ${block.ordered ? "list-decimal" : "list-disc"}`}
            >
              {block.items.map((item, ii) => (
                <li key={ii} className={item.checked !== undefined ? "list-none -ml-4 flex items-start gap-1.5" : ""}>
                  {item.checked !== undefined && (
                    <span
                      aria-hidden="true"
                      className={`mt-1 inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border text-[9px] ${
                        item.checked
                          ? "border-emerald-500 bg-emerald-500 text-white"
                          : "border-app-border bg-app-bg"
                      }`}
                    >
                      {item.checked ? "✓" : ""}
                    </span>
                  )}
                  <span className={item.checked ? "line-through text-tx-tertiary" : ""}>
                    {renderInline(item.text)}
                  </span>
                </li>
              ))}
            </Tag>
          );
        }
        return (
          <p key={idx} className="whitespace-pre-wrap">
            {renderInline(block.text)}
          </p>
        );
      })}
    </div>
  );
}
