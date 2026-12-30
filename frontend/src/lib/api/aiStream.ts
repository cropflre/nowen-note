// ============================================================================
// SSE 流解析工具（专为 AI 流式接口设计）
// ----------------------------------------------------------------------------
// 为什么需要这个工具？
//   桌面 Chrome 上 fetch().body.getReader() 是真正的"逐 chunk 流"，每次拿到的
//   往往就是一行干净的 `data: {...}\n`，按 \n 拆行就够了。
//   但 Android WebView（System WebView 多个版本 + Capacitor Bridge）行为差异极大：
//     1) 可能直到响应整体结束才一次性把 body 喂回来
//     2) 可能在中间把多帧合并成一坨——表现为 reader.read() 一次返回
//        `data: {"t":"a"}\ndata: {"t":"b"}\n...` 但 \n 被剥成 \r\n / \r / 全没
//     3) 极端情况下 `data:` 前缀也丢了，整段就是 `{"t":"a"}{"t":"b"}{"t":"c"}`
//   截图里"AI 写作助手 · Markdown 格式化"出现的 `{"t":...}{"t":...}` 原样回显，
//   就是症状 (3) 命中——按行拆 + JSON.parse 整块失败 → 落到 catch 把原文塞进 UI。
//
// 设计：
//   1) parseSseChunks 接收一段累积的文本 buffer，返回（已抽出的 data 字符串数组，剩余 buffer）
//      - 同时支持 \n\n、\r\n\r\n（标准）以及 \n / \r\n（部分 server / 代理实现）作为事件边界
//   2) splitConcatenatedJson 把"多个 JSON 对象拼在一起"的字符串按对象拆开
//      —— 用大括号配平 + 字符串感知，比正则可靠
//   3) extractTextFromData 是"针对 AI chunk 的语义层"：
//      接收一段 data 文本，按 {t:"..."} 抽出文本片段；如果整段就是若干 JSON 串接，
//      也能正确逐个解析。无法解析为 JSON 时按"纯文本 chunk"（兼容老格式）处理。
// ----------------------------------------------------------------------------

/**
 * 把 buffer 按 SSE 事件边界切，返回完整事件的 data 内容数组 + 未消费 buffer。
 * 兼容多种行尾：\r\n\r\n（HTTP 标准）、\n\n（文本约定）、单 \n（WebView 合并）。
 */
export function parseSseChunks(buffer: string): { events: string[]; rest: string } {
  // 先用"双换行"切事件；切不开就退化为"单换行"按行切
  // 这两条规则覆盖了绝大多数客户端实际收到的形式。
  const events: string[] = [];

  // 归一化 \r\n → \n，避免后面规则各写两份
  const norm = buffer.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

  // 优先按 \n\n 切（每个事件可能含多行 data）
  const parts = norm.split("\n\n");
  // 最后一段可能不完整（没遇到 \n\n），保留到 rest
  const rest = parts.pop() ?? "";

  for (const evt of parts) {
    // 一个事件可能是多行：data:xxx\ndata:yyy → 拼接
    const dataLines: string[] = [];
    for (const line of evt.split("\n")) {
      const ltrim = line.trimStart();
      if (ltrim.startsWith("data:")) {
        dataLines.push(ltrim.slice(5).trimStart());
      }
      // event: / id: / retry: / comment 行直接忽略
    }
    if (dataLines.length > 0) {
      events.push(dataLines.join("\n"));
    }
  }

  // 兜底：如果整段 buffer 一个 \n\n 都没出现（WebView 把分隔符吃光的最坏情况），
  // 但里面已经有完整的 `data:` 行——按单 \n 拆，凡是已经成行（后面跟着另一条 data:
  // 或 buffer 末尾出现完整 JSON）的都先吐出去；剩下不完整的留到 rest。
  // 简化策略：只有当 events 为空、且 rest 中含多个 "data:" 时，才走这个分支，
  // 把除最后一行之外的每条 data: 行都抽出来。
  if (events.length === 0 && (rest.match(/data:/g)?.length ?? 0) >= 2) {
    const lines = rest.split("\n");
    const last = lines.pop() ?? "";
    for (const line of lines) {
      const ltrim = line.trimStart();
      if (ltrim.startsWith("data:")) {
        events.push(ltrim.slice(5).trimStart());
      }
    }
    return { events, rest: last };
  }

  return { events, rest };
}

/**
 * 把一段"可能是多个 JSON 对象拼接"的文本，按顶层对象拆成数组。
 * 例：'{"t":"a"}{"t":"b"}{"t":"c"}' → ['{"t":"a"}','{"t":"b"}','{"t":"c"}']
 *
 * 用大括号深度计数；字符串内的 { } 不计入；处理转义。
 * 拆不出多个对象时返回 [input]，调用方按原样走 fallback。
 */
function splitConcatenatedJson(input: string): string[] {
  const s = input.trim();
  if (!s.startsWith("{") && !s.startsWith("[")) return [s];

  const out: string[] = [];
  let depth = 0;
  let start = -1;
  let inStr = false;
  let escape = false;

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (escape) {
        escape = false;
      } else if (ch === "\\") {
        escape = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === "{" || ch === "[") {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === "}" || ch === "]") {
      depth--;
      if (depth === 0 && start !== -1) {
        out.push(s.slice(start, i + 1));
        start = -1;
      }
    }
  }

  // 没成功拆出任何完整对象 / 多余尾巴：返回原串让上游用通用兜底
  if (out.length === 0) return [s];
  return out;
}

/**
 * 把一段 SSE data 文本解析成 0..N 个"内容片段"。
 *   - 标准帧：单个 {"t":"..."} → 返回 [t]
 *   - WebView 合并帧：多个 {...}{...}{...} 拼接 → 拆开后每个抽 t
 *   - 数组帧：[{id,title},...] → 通过 onArray 回调分发，不进文本流
 *   - 老格式 / 非 JSON / [DONE] → 调用方处理
 */
export function extractContentChunks(
  data: string,
  onArray?: (arr: any[]) => void,
): string[] {
  if (data === "[DONE]") return [];
  if (data.startsWith('{"cliError":')) {
    const failure = JSON.parse(data);
    throw new Error(failure.cliError || "CLI request failed");
  }
  const isControlObject = (value: unknown) =>
    !!value
    && typeof value === "object"
    && !Array.isArray(value)
    && typeof (value as { mode?: unknown }).mode === "string"
    && typeof (value as { t?: unknown }).t !== "string";

  // 直接试一次 JSON.parse；最常见的"一个 data: 一个对象"情况这里就直接搞定
  try {
    const parsed = JSON.parse(data);
    if (Array.isArray(parsed)) {
      onArray?.(parsed);
      return [];
    }
    if (parsed && typeof parsed === "object" && typeof parsed.t === "string") {
      return [parsed.t];
    }
    if (isControlObject(parsed)) {
      return [];
    }
  } catch {
    /* 落到下面继续尝试拆分 */
  }

  // 拼接的多对象 / 老格式纯文本
  const parts = splitConcatenatedJson(data);
  if (parts.length > 1) {
    const out: string[] = [];
    for (const p of parts) {
      try {
        const obj = JSON.parse(p);
        if (Array.isArray(obj)) {
          onArray?.(obj);
          continue;
        }
        if (obj && typeof obj === "object" && typeof obj.t === "string") {
          out.push(obj.t);
          continue;
        }
        if (isControlObject(obj)) {
          continue;
        }
        // 解析成功但不是预期结构，按文本兜底
        out.push(p);
      } catch {
        out.push(p);
      }
    }
    return out;
  }

  // 真正的纯文本老格式（无大括号 / 解析失败的单段）
  return [data];
}
