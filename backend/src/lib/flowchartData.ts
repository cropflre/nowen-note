/**
 * 流程图与脑图共用 mindmaps.data，用 kind 区分：内容在 flow 里，root 只是给旧客户端显示的占位。
 */

type JsonRecord = Record<string, unknown>;
type FlowchartRecord = JsonRecord & { kind: "flowchart" };

function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseJson(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function isFlowchartData(value: unknown): value is FlowchartRecord {
  return isRecord(value) && value.kind === "flowchart";
}

/** 节点文字和连线文字；不含占位 root。 */
export function collectFlowchartTexts(value: FlowchartRecord): string[] {
  const flow = isRecord(value.flow) ? value.flow : {};
  const texts: string[] = [];
  const collect = (items: unknown, key: "text" | "label") => {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      const text = isRecord(item) ? item[key] : null;
      if (typeof text === "string" && text.trim()) texts.push(text);
    }
  };
  collect(flow.nodes, "text");
  collect(flow.edges, "label");
  return texts;
}

/** 已有流程图会被不完整的数据覆盖：旧脚本、插件或 AI 工具常常只带回 root；反过来丢掉 root，旧客户端会打不开。 */
export function wouldDropFlowchart(currentData: string, nextData: unknown): boolean {
  if (!isFlowchartData(parseJson(currentData))) return false;
  const next = parseJson(nextData);
  return !isFlowchartData(next) || !isRecord(next.root) || !isRecord(next.flow) || !Array.isArray(next.flow.nodes);
}

/**
 * 列表里的图类型和模板标记。先用 instr 过滤，绝大多数脑图不必解析整份 JSON；
 * json_valid 挡住损坏的数据，避免 JSON 函数报错拖垮整个列表。
 */
export const MINDMAP_LIST_FLAGS_SQL = `CASE
  WHEN instr(m.data, '"flowchart"') > 0 AND json_valid(m.data) THEN json_extract(m.data, '$.kind')
END AS kind, CASE
  WHEN instr(m.data, '"isTemplate"') > 0 AND json_valid(m.data) THEN json_type(m.data, '$.isTemplate') IS 'true'
  ELSE 0
END AS isTemplate`;
