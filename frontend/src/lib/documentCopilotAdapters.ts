import type { ExcelSnapshot } from "@/lib/excelSaveController";
import type { MindMapNode } from "@/types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

// ==================== Excel 结构化适配器 ====================

/** 将 Univer ExcelSnapshot 转为紧凑的 Markdown 预览，便于 AI 理解表格结构与数据。 */
export function summarizeExcelSnapshotForAi(
  snapshot: ExcelSnapshot | null | undefined,
  maxRows = 40,
  maxCols = 15,
): string {
  if (!isRecord(snapshot) || !isRecord(snapshot.sheets)) return "";
  const sheets = snapshot.sheets;
  const order = Array.isArray(snapshot.sheetOrder) && snapshot.sheetOrder.length > 0
    ? snapshot.sheetOrder.filter((id: unknown): id is string => typeof id === "string" && id in sheets)
    : Object.keys(sheets);

  const parts: string[] = [];
  for (const sheetId of order.slice(0, 5)) {
    const sheet = sheets[sheetId];
    if (!isRecord(sheet)) continue;
    const sheetName = typeof sheet.name === "string" ? sheet.name : sheetId;
    const cellData = isRecord(sheet.cellData) ? sheet.cellData : {};
    const rowIndices = Object.keys(cellData)
      .map((k) => Number(k))
      .filter((n) => Number.isInteger(n) && n >= 0)
      .sort((a, b) => a - b)
      .slice(0, maxRows);

    if (rowIndices.length === 0) {
      parts.push(`### 工作表：${sheetName}\n（空工作表）`);
      continue;
    }

    let highestCol = 0;
    for (const r of rowIndices) {
      const rowMap = cellData[String(r)];
      if (!isRecord(rowMap)) continue;
      for (const cKey of Object.keys(rowMap)) {
        const c = Number(cKey);
        if (Number.isInteger(c) && c >= 0 && c < maxCols) {
          highestCol = Math.max(highestCol, c);
        }
      }
    }

    const lines: string[] = [`### 工作表：${sheetName}`];
    rowIndices.forEach((r, idx) => {
      const row = cellData[String(r)];
      const rowMap = isRecord(row) ? row : {};
      const cells: string[] = [];
      for (let c = 0; c <= highestCol; c += 1) {
        const cell = rowMap[String(c)];
        const val = isRecord(cell)
          ? (cell.f !== undefined && cell.f !== "" ? String(cell.f) : cell.v !== undefined && cell.v !== null ? String(cell.v) : "")
          : "";
        cells.push(val.replace(/\|/g, "\\|").replace(/\r?\n/g, " "));
      }
      lines.push(`| ${cells.join(" | ")} |`);
      if (idx === 0) {
        lines.push(`| ${cells.map(() => "---").join(" | ")} |`);
      }
    });
    parts.push(lines.join("\n"));
  }
  return parts.join("\n\n");
}

/** 从 AI 回复文本中提取首个 Markdown 表格的二维单元格数组。 */
export function parseMarkdownTableRows(text: string): string[][] {
  const lines = text.split(/\r?\n/);
  const tableLines: string[] = [];
  let inTable = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.includes("|") && (line.startsWith("|") || line.split("|").length >= 3)) {
      inTable = true;
      tableLines.push(line);
    } else if (inTable) {
      break;
    }
  }

  const rows: string[][] = [];
  for (const line of tableLines) {
    const stripped = line.replace(/^\|/, "").replace(/\|$/, "");
    const cells = stripped.split("|").map((cell) => cell.trim());
    // 跳过 Markdown 表格分隔行（如 | --- | :---: | ---: |）
    if (cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
    if (cells.some((c) => c.length > 0)) {
      rows.push(cells);
    }
  }
  return rows;
}

function toUniverCell(raw: string): { v?: string | number | boolean; f?: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("=")) return { f: trimmed };
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isFinite(num)) return { v: num };
  }
  return { v: trimmed };
}

type EditableWorkbook = ExcelSnapshot & {
  sheetOrder: string[];
  sheets: Record<string, {
    id: string;
    name: string;
    rowCount: number;
    columnCount: number;
    cellData: Record<string, Record<string, unknown>>;
    mergeData: unknown[];
  }>;
};

/** 将二维行数组写入 ExcelSnapshot（追加到活跃表 / 替换活跃表 / 新建工作表）。 */
export function applyMarkdownTableToExcelSnapshot(
  current: ExcelSnapshot,
  rows: string[][],
  mode: "append" | "replace" | "new_sheet" = "append",
  activeSheetId?: string,
): EditableWorkbook {
  const next = structuredClone(current) as EditableWorkbook;
  if (!isRecord(next.sheets)) next.sheets = {};
  if (!Array.isArray(next.sheetOrder)) next.sheetOrder = Object.keys(next.sheets);

  let targetSheetId = activeSheetId && activeSheetId in next.sheets
    ? activeSheetId
    : next.sheetOrder[0] || Object.keys(next.sheets)[0];

  if (mode === "new_sheet" || !targetSheetId) {
    const idx = Object.keys(next.sheets).length + 1;
    targetSheetId = `sheet-ai-${Date.now()}`;
    next.sheets[targetSheetId] = {
      id: targetSheetId,
      name: `AI 表格 ${idx}`,
      rowCount: Math.max(200, rows.length + 20),
      columnCount: Math.max(30, rows.reduce((m, r) => Math.max(m, r.length), 0) + 5),
      cellData: {},
      mergeData: [],
    };
    next.sheetOrder.push(targetSheetId);
  }

  const sheet = next.sheets[targetSheetId];
  if (!isRecord(sheet.cellData)) sheet.cellData = {};

  let startRow = 0;
  if (mode === "replace") {
    sheet.cellData = {};
    startRow = 0;
  } else if (mode === "append") {
    const existingRows = Object.keys(sheet.cellData)
      .map((k) => Number(k))
      .filter((n) => Number.isInteger(n) && n >= 0);
    startRow = existingRows.length > 0 ? Math.max(...existingRows) + 2 : 0;
  }

  let maxCol = 0;
  rows.forEach((row, rOffset) => {
    const rowIdx = startRow + rOffset;
    const rowObj: Record<string, { v?: string | number | boolean; f?: string }> = {};
    row.forEach((cellVal, colIdx) => {
      const converted = toUniverCell(cellVal);
      if (converted) {
        rowObj[String(colIdx)] = converted;
        maxCol = Math.max(maxCol, colIdx + 1);
      }
    });
    if (Object.keys(rowObj).length > 0) {
      sheet.cellData[String(rowIdx)] = rowObj;
    }
  });

  sheet.rowCount = Math.max(Number(sheet.rowCount || 200), startRow + rows.length + 20);
  sheet.columnCount = Math.max(Number(sheet.columnCount || 30), maxCol + 5);
  return next;
}

// ==================== 思维导图结构化适配器 ====================

/** 将思维导图节点树序列化为缩进 Markdown 列表，标记当前选中节点。 */
export function serializeMindMapToOutline(
  root: MindMapNode,
  selectedNodeId?: string | null,
  maxNodes = 200,
): string {
  const lines: string[] = [];
  let count = 0;

  function visit(node: MindMapNode, depth: number) {
    if (count >= maxNodes) return;
    count += 1;
    const indent = "  ".repeat(depth);
    const marker = selectedNodeId && node.id === selectedNodeId ? " [当前选中]" : "";
    lines.push(`${indent}- ${node.text || "未命名节点"}${marker}`);
    for (const child of node.children || []) {
      visit(child, depth + 1);
    }
  }

  visit(root, 0);
  return lines.join("\n");
}

function makeMindMapNodeId(seed: number): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `ai-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `ai-${Date.now().toString(36)}-${seed}`;
}

/** 将 AI 输出的缩进 Markdown 列表（或标题）解析为标准 MindMapNode[] 分支树。 */
export function parseMarkdownOutlineToMindMapChildren(text: string): MindMapNode[] {
  const lines = text.split(/\r?\n/);
  const roots: MindMapNode[] = [];
  const stack: Array<{ depth: number; node: MindMapNode }> = [];
  let seq = 0;

  for (const rawLine of lines) {
    if (!rawLine.trim()) continue;
    // 跳过代码块围栏
    if (/^\s*```/.test(rawLine)) continue;

    let depth = 0;
    let label = "";

    const headingMatch = /^\s*(#{1,6})\s+(.+)$/.exec(rawLine);
    const listMatch = /^(\s*)(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+)$/.exec(rawLine);

    if (headingMatch) {
      depth = Math.max(0, headingMatch[1].length - 1);
      label = headingMatch[2].trim();
    } else if (listMatch) {
      const spaces = listMatch[1].replace(/\t/g, "  ").length;
      depth = Math.floor(spaces / 2);
      label = listMatch[2].trim();
    } else {
      continue;
    }

    // 去掉粗体等内联标记，让脑图节点文字更干净
    label = label.replace(/^\*\*(.+?)\*\*$/, "$1").replace(/^__(.+?)__$/, "$1").trim();
    if (!label) continue;

    const node: MindMapNode = {
      id: makeMindMapNodeId(++seq),
      text: label,
      children: [],
    };

    while (stack.length > 0 && stack[stack.length - 1].depth >= depth) {
      stack.pop();
    }
    if (stack.length === 0) {
      roots.push(node);
    } else {
      stack[stack.length - 1].node.children.push(node);
    }
    stack.push({ depth, node });
  }

  return roots;
}

/** 不可变地在指定节点（默认 root）下追加子分支。 */
export function appendChildrenToMindMapNode(
  root: MindMapNode,
  targetNodeId: string | null | undefined,
  newChildren: MindMapNode[],
): MindMapNode {
  if (newChildren.length === 0) return root;
  const target = targetNodeId || root.id;
  let inserted = false;

  function cloneAndAppend(node: MindMapNode): MindMapNode {
    if (node.id === target) {
      inserted = true;
      return {
        ...node,
        collapsed: false,
        children: [...(node.children || []), ...newChildren],
      };
    }
    return {
      ...node,
      children: (node.children || []).map(cloneAndAppend),
    };
  }

  const updated = cloneAndAppend(root);
  if (!inserted) {
    return {
      ...root,
      collapsed: false,
      children: [...(root.children || []), ...newChildren],
    };
  }
  return updated;
}
