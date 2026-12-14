import { format } from "date-fns";
import type { TaskDependency } from "@/types";
import { AI_CONTENT_LABEL, readAiProvenance, type AiProvenance } from "@/lib/aiContentProvenance";
import { aiXmpMetadata } from "@/lib/aiExportMetadata";
import { DIAGRAM_FONT_FAMILY, escapeXml, safeColor } from "@/lib/diagram/svg";
import { estimateCharWidth, estimateTextWidth } from "@/lib/diagram/text";
import { GANTT_ROW_HEIGHT, ganttBar, ganttDependencyLines, type GanttDayLabel, type GanttRow, type GanttZoom } from "./taskGanttLayout";

export interface GanttExportInput {
  title: string;
  columns: Record<"name" | "start" | "end" | "days" | "progress", string>;
  rows: GanttRow[];
  days: Date[];
  zoom: GanttZoom;
  labels: GanttDayLabel[];
  dependencies: TaskDependency[];
  colorOf: (row: GanttRow) => string;
  /** 今天在 days 里的位置，不在窗口内为 -1。 */
  todayIndex: number;
}

const PADDING = 24;
const TITLE_HEIGHT = 40;
const HEADER_HEIGHT = 40;
const INDENT = 16;
const FONT_SIZE = 13;
const DAY_WIDTH: Record<GanttZoom, number> = { week: 96, month: 30 };
const COLUMN_WIDTH = { start: 92, end: 92, days: 84, progress: 64 };
const TEXT = "#1e293b";
const MUTED = "#64748b";
const GRID = "#e2e8f0";

function fitText(text: string, maxWidth: number): string {
  if (estimateTextWidth(text, FONT_SIZE) <= maxWidth) return text;
  let width = estimateCharWidth("…", FONT_SIZE);
  let shown = "";
  for (const char of text) {
    width += estimateCharWidth(char, FONT_SIZE);
    if (width > maxWidth) break;
    shown += char;
  }
  return `${shown}…`;
}

export function ganttProvenance(rows: GanttRow[]): AiProvenance | null {
  return rows.map((row) => readAiProvenance(row.task.description || "")).find(Boolean) || null;
}

/** 固定用浅色底，导出的图片在任何背景上都能看清。 */
export function buildGanttExportSvg({ title, columns, rows, days, zoom, labels, dependencies, colorOf, todayIndex }: GanttExportInput) {
  const dayWidth = DAY_WIDTH[zoom];
  const nameWidth = Math.ceil(Math.min(480, Math.max(160, ...rows.map((row) => estimateTextWidth(row.task.title, FONT_SIZE) + row.depth * INDENT + 24))));
  const columnX = {
    start: nameWidth,
    end: nameWidth + COLUMN_WIDTH.start,
    days: nameWidth + COLUMN_WIDTH.start + COLUMN_WIDTH.end,
    progress: nameWidth + COLUMN_WIDTH.start + COLUMN_WIDTH.end + COLUMN_WIDTH.days,
  };
  const tableWidth = columnX.progress + COLUMN_WIDTH.progress;
  const chartWidth = days.length * dayWidth;
  const bodyHeight = rows.length * GANTT_ROW_HEIGHT;
  const contentWidth = tableWidth + chartWidth;
  const width = contentWidth + PADDING * 2;
  const height = TITLE_HEIGHT + HEADER_HEIGHT + bodyHeight + PADDING * 2;
  const provenance = ganttProvenance(rows);

  const text = (x: number, y: number, value: string, extra = "") =>
    `<text x="${x}" y="${y}" dominant-baseline="middle" ${extra}>${escapeXml(value)}</text>`;
  const line = (x1: number, y1: number, x2: number, y2: number) =>
    `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${GRID}"/>`;

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="${DIAGRAM_FONT_FAMILY}" font-size="${FONT_SIZE}" fill="${TEXT}">`,
  ];
  if (provenance) parts.push(`<metadata>${aiXmpMetadata(provenance)}</metadata>`);
  parts.push(
    `<defs><marker id="arrow" markerWidth="6" markerHeight="4" refX="6" refY="2" orient="auto"><polygon points="0 0, 6 2, 0 4" fill="${MUTED}"/></marker></defs>`,
    `<rect width="${width}" height="${height}" fill="#ffffff"/>`,
    `<g transform="translate(${PADDING} ${PADDING})">`,
    text(0, 12, title, `font-size="16" font-weight="600"`),
    text(estimateTextWidth(title, 16) + 12, 12, `${format(days[0], "yyyy-MM-dd")} – ${format(days[days.length - 1], "yyyy-MM-dd")}`, `fill="${MUTED}"`),
  );
  if (provenance) parts.push(text(contentWidth, 12, AI_CONTENT_LABEL, `text-anchor="end" font-size="16" fill="#475569"`));

  // 表头
  parts.push(`<g transform="translate(0 ${TITLE_HEIGHT})">`, `<rect width="${contentWidth}" height="${HEADER_HEIGHT}" fill="#f8fafc"/>`);
  parts.push(text(8, HEADER_HEIGHT / 2, columns.name, `font-weight="600"`));
  for (const key of ["start", "end", "days", "progress"] as const) {
    parts.push(text(columnX[key] + COLUMN_WIDTH[key] / 2, HEADER_HEIGHT / 2, columns[key], `font-weight="600" text-anchor="middle"`));
  }
  if (todayIndex >= 0) {
    parts.push(`<rect x="${tableWidth + todayIndex * dayWidth}" width="${dayWidth}" height="${HEADER_HEIGHT + bodyHeight}" fill="#eef2ff"/>`);
  }
  labels.forEach((label, index) => {
    const center = tableWidth + (index + 0.5) * dayWidth;
    parts.push(text(center, 13, label.top, `text-anchor="middle" font-size="12"`));
    if (label.bottom) parts.push(text(center, 28, label.bottom, `text-anchor="middle" font-size="11" fill="${MUTED}"`));
  });

  // 网格
  for (let index = 0; index <= days.length; index += 1) {
    const x = tableWidth + index * dayWidth;
    parts.push(line(x, 0, x, HEADER_HEIGHT + bodyHeight));
  }
  for (let index = 0; index <= rows.length; index += 1) {
    const y = HEADER_HEIGHT + index * GANTT_ROW_HEIGHT;
    parts.push(line(0, y, contentWidth, y));
  }

  // 每行的文字
  rows.forEach((row, index) => {
    const y = HEADER_HEIGHT + (index + 0.5) * GANTT_ROW_HEIGHT;
    const indent = 8 + row.depth * INDENT;
    const cell = (key: keyof typeof COLUMN_WIDTH, value: string) => text(columnX[key] + COLUMN_WIDTH[key] / 2, y, value, `text-anchor="middle" font-size="12" fill="${MUTED}"`);
    parts.push(
      text(indent, y, fitText(row.task.title, nameWidth - indent - 8)),
      cell("start", row.startDate), cell("end", row.endDate), cell("days", String(row.days)), cell("progress", `${row.progress}%`),
    );
  });

  // 时间条和依赖线
  parts.push(`<g transform="translate(${tableWidth} ${HEADER_HEIGHT})">`);
  rows.forEach((row, index) => {
    const bar = ganttBar(row, days, dayWidth);
    if (!bar) return;
    const y = index * GANTT_ROW_HEIGHT + 5;
    parts.push(`<g data-gantt-bar="${escapeXml(row.task.id)}" opacity="${row.task.isCompleted ? 0.5 : 1}">`,
      `<rect x="${bar.x + 1}" y="${y}" width="${bar.width - 2}" height="22" rx="4" fill="${safeColor(colorOf(row), "#6b7280")}"/>`);
    if (bar.progressWidth > 0) {
      parts.push(`<rect data-gantt-progress="" x="${bar.x + 1}" y="${y}" width="${(bar.width - 2) * (bar.progressWidth / bar.width)}" height="22" rx="4" fill="#000000" fill-opacity="0.28"/>`);
    }
    parts.push("</g>");
  });
  for (const { points, done } of ganttDependencyLines(rows, days, dayWidth, dependencies)) {
    parts.push(`<polyline points="${points.map((point) => `${point.x},${point.y}`).join(" ")}" fill="none" stroke="${MUTED}" stroke-width="1.5" opacity="${done ? 0.4 : 0.9}" marker-end="url(#arrow)"/>`);
  }
  parts.push("</g></g></g></svg>");
  return { svgContent: parts.join("\n"), width, height };
}
