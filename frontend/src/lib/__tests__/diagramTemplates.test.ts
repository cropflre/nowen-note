import i18next from "i18next";
import { describe, expect, it } from "vitest";
import { enDiagramTranslations, zhCNDiagramTranslations } from "@/i18n/diagramTranslations";
import en from "@/i18n/locales/en.json";
import zhCN from "@/i18n/locales/zh-CN.json";
import { createFlowchartData, parseFlowDiagram } from "@/lib/diagram/flowData";
import { buildFlowEdgeGeometry } from "@/lib/diagram/flowNode";
import {
  createDataFromSavedTemplate,
  createTemplateData,
  DIAGRAM_TEMPLATES,
  getTemplateTitle,
  isBlankMindMapTemplate,
  stripSavedTemplatePrefix,
  toSavedTemplateData,
} from "@/lib/diagramTemplates";
import { parseMindMapSnapshotData } from "@/lib/mindMapSnapshot";
import type { FlowDiagram, MindMapData, MindMapNode } from "@/types";

const i18n = i18next.createInstance();
await i18n.init({
  fallbackLng: false,
  resources: {
    "zh-CN": { translation: { mindMap: zhCN.mindMap, ...zhCNDiagramTranslations } },
    en: { translation: { mindMap: en.mindMap, ...enDiagramTranslations } },
  },
});
const languages = [["zh-CN"], ["en"]] as const;

function collectTopics(node: MindMapNode): MindMapNode[] {
  return [node, ...node.children.flatMap(collectTopics)];
}

function collectTexts(data: MindMapData): string[] {
  if (data.kind !== "flowchart") return collectTopics(data.root).map((node) => node.text);
  return [...data.flow!.nodes.map((node) => node.text), ...data.flow!.edges.flatMap((edge) => edge.label ?? [])];
}

/** 折线拆成一段一段，去掉圆角。 */
function toSegments(path: string): Array<{ x1: number; y1: number; x2: number; y2: number }> {
  const points = Array.from(path.matchAll(/[MLQ]\s*([-\d.]+)[ ,]([-\d.]+)(?:[ ,]+([-\d.]+)[ ,]([-\d.]+))?/g))
    .map((match) => ({ x: Number(match[3] ?? match[1]), y: Number(match[4] ?? match[2]) }));
  return points.slice(1).map((point, index) => ({ x1: points[index].x, y1: points[index].y, x2: point.x, y2: point.y }));
}

function findCrossings(flow: FlowDiagram): string[] {
  const byId = new Map(flow.nodes.map((node) => [node.id, node]));
  return flow.edges.flatMap((edge) => {
    const geometry = buildFlowEdgeGeometry(edge, byId.get(edge.from.nodeId)!, byId.get(edge.to.nodeId)!);
    const others = flow.nodes.filter((node) => node.id !== edge.from.nodeId && node.id !== edge.to.nodeId);
    return toSegments(geometry.path).flatMap((segment) => others.filter((node) => (
      Math.max(segment.x1, segment.x2) > node.x && Math.min(segment.x1, segment.x2) < node.x + node.width
      && Math.max(segment.y1, segment.y2) > node.y && Math.min(segment.y1, segment.y2) < node.y + node.height
    )).map((node) => `${edge.id} 穿过 ${node.id}`));
  });
}

describe("built-in diagram templates", () => {
  it("has unique ids and both kinds of diagrams", () => {
    expect(new Set(DIAGRAM_TEMPLATES.map((template) => template.id)).size).toBe(DIAGRAM_TEMPLATES.length);
    const count = (category: string) => DIAGRAM_TEMPLATES.filter((template) => template.category === category).length;
    expect(count("mindmap")).toBe(5);
    expect(count("flowchart")).toBe(6);
    expect(DIAGRAM_TEMPLATES.filter(isBlankMindMapTemplate)).toHaveLength(1);
  });

  describe.each(languages)("in %s", (language) => {
    const t = i18n.getFixedT(language) as unknown as (key: string, options?: Record<string, unknown>) => string;

    it.each(DIAGRAM_TEMPLATES.map((template) => [template.id, template] as const))("creates a valid %s", (_id, template) => {
      const data = createTemplateData(template, t);
      const texts = [t(template.nameKey), t(template.descriptionKey), getTemplateTitle(template, t), ...collectTexts(data)];
      for (const text of texts) {
        expect(text).toBeTruthy();
        // 漏掉的翻译会原样显示成键名。
        expect(text).not.toMatch(/^(diagram|mindMap)\.|\{\{/);
        if (language === "en") expect(text).not.toMatch(/[一-鿿]/);
      }
      expect(data).not.toHaveProperty("isTemplate");
      expect(data.root.text).toBe(getTemplateTitle(template, t));
      expect(parseMindMapSnapshotData(JSON.stringify(data))).toEqual(data);

      if (template.category === "mindmap") {
        expect(data.kind).toBeUndefined();
        const ids = collectTopics(data.root).map((node) => node.id);
        expect(new Set(ids).size).toBe(ids.length);
        return;
      }
      expect(data.kind).toBe("flowchart");
      const flow = data.flow!;
      const parsed = parseFlowDiagram(JSON.parse(JSON.stringify(flow)));
      // 解析后一模一样：没有被丢掉的节点和连线，文字也都放得下，打开后不会变形。
      expect(parsed).toEqual({ diagram: flow, truncated: false });
      const overlaps = flow.nodes.flatMap((a, index) => flow.nodes.slice(index + 1).filter((b) => (
        a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
      )).map((b) => `${a.id} 压住 ${b.id}`));
      expect(overlaps).toEqual([]);
      expect(findCrossings(flow)).toEqual([]);
    });
  });

  it("creates a fresh copy every time", () => {
    const t = (key: string) => key;
    for (const template of DIAGRAM_TEMPLATES) {
      const first = createTemplateData(template, t);
      const pristine = JSON.stringify(first);
      first.root.text = "改了";
      first.flow?.nodes.forEach((node) => { node.x += 100; });
      first.flow?.nodes.splice(0, 1);
      expect(JSON.stringify(createTemplateData(template, t))).toBe(pristine);
    }
  });
});

describe("templates saved by the user", () => {
  const original: MindMapData = {
    ...createFlowchartData("工艺流程", {
      version: 1,
      nodes: [{ id: "a", shape: "process", x: 0, y: 0, width: 140, height: 56, text: "投料" }],
      edges: [],
    }),
    viewport: { x: 10, y: 20, zoom: 2, userSet: true },
    appearance: { nodeStyle: "minimal" },
  };

  it("copies everything except the viewport and never touches the original", () => {
    const before = JSON.stringify(original);
    const { viewport, ...content } = original;
    expect(viewport).toBeDefined();

    const template = toSavedTemplateData(original);
    expect(template).toEqual({ ...content, isTemplate: true });

    const created = createDataFromSavedTemplate(template);
    expect(created).toEqual(content);
    created.flow!.nodes[0].text = "改了新图";
    created.root.text = "改了新图";
    expect(template).toEqual({ ...content, isTemplate: true });
    expect(JSON.stringify(original)).toBe(before);
  });

  it("does not tie copies to the tasks made from the original", () => {
    const node = (taskId?: string): MindMapNode => ({ id: "a", text: "a", ...(taskId && { taskId }), children: [{ id: "b", text: "b", ...(taskId && { taskId }), children: [] }] });
    expect(toSavedTemplateData({ root: node("task") })).toEqual({ root: node(), isTemplate: true });
    expect(createDataFromSavedTemplate({ root: node("task"), isTemplate: true })).toEqual({ root: node() });
  });

  it("names a map created from a template without the template prefix", () => {
    for (const [language] of languages) {
      const saved = i18n.getFixedT(language)("diagram.templates.savedTitle", { title: "工艺流程", interpolation: { escapeValue: false } });
      expect(saved).not.toBe("工艺流程");
      expect(stripSavedTemplatePrefix(saved)).toBe("工艺流程");
    }
    expect(stripSavedTemplatePrefix("自己起的名字")).toBe("自己起的名字");
    expect(stripSavedTemplatePrefix("模板 · ")).toBe("模板 · ");
  });
});
