import type { DiagramSide, FlowEdge, FlowNode, FlowShape, MindMapData, MindMapNode } from "@/types";
import { withoutNodeTaskIds } from "@/lib/diagram/branchTasks";
import { NODE_COLORS } from "@/lib/diagram/colors";
import { createFlowchartData } from "@/lib/diagram/flowData";
import { arrangeSerpentine, DEFAULT_SERPENTINE_PER_ROW } from "@/lib/diagram/serpentine";
import { FLOW_SHAPES } from "@/lib/diagram/shapes";

type Translate = (key: string, options?: Record<string, unknown>) => string;
/** 取 diagram.templates.texts 下的文案。 */
type TemplateText = (key: string, options?: Record<string, unknown>) => string;

export interface DiagramTemplate {
  id: string;
  category: "mindmap" | "flowchart";
  nameKey: string;
  descriptionKey: string;
  /** 新图的默认标题；缺省用模板名称。 */
  titleKey?: string;
  create(title: string, text: TemplateText): MindMapData;
}

/* ===== 脑图 ===== */

type Topic = string | [text: string, children: Topic[]];

function toMindMapNodes(topics: Topic[], idPrefix: string): MindMapNode[] {
  return topics.map((topic, index) => {
    const id = `${idPrefix}${index + 1}`;
    const [text, children] = typeof topic === "string" ? [topic, []] : topic;
    return { id, text, children: toMindMapNodes(children, `${id}-`) };
  });
}

function createMindMap(title: string, topics: Topic[]): MindMapData {
  return { root: { id: "root", text: title, children: toMindMapNodes(topics, "n") } };
}

/* ===== 流程图 ===== */

const ACCENT = NODE_COLORS[0];
const SOFT = { bg: "#eef2ff", color: "#1f2937", border: "#a5b4fc" };

/** centerX / centerY 是节点中心：同一行、同一列中心对齐，连线才是直的。 */
function flowNode(
  id: string, shape: FlowShape, text: string, centerX: number, centerY: number,
  options: { width?: number; style?: FlowNode["style"] } = {},
): FlowNode {
  const { height, width: defaultWidth } = FLOW_SHAPES[shape];
  const width = options.width ?? defaultWidth;
  return {
    id, shape, text, x: centerX - width / 2, y: centerY - height / 2, width, height,
    ...(options.style && { style: { ...options.style } }),
  };
}

function flowEdge(
  from: string, fromSide: DiagramSide, to: string, toSide: DiagramSide,
  options: Pick<FlowEdge, "label" | "line" | "arrow"> = {},
): FlowEdge {
  return { id: `${from}-${to}`, from: { nodeId: from, side: fromSide }, to: { nodeId: to, side: toSide }, ...options };
}

const createFlowchart = (title: string, nodes: FlowNode[], edges: FlowEdge[]) => (
  createFlowchartData(title, { version: 1, nodes, edges })
);

function createBasicFlow(title: string, text: TemplateText): MindMapData {
  return createFlowchart(title, [
    flowNode("start", "terminator", text("start"), 0, 0),
    flowNode("step1", "process", text("step", { index: 1 }), 0, 100),
    flowNode("step2", "process", text("step", { index: 2 }), 0, 200),
    flowNode("output", "document", text("output"), 0, 300),
    flowNode("end", "terminator", text("end"), 0, 400),
  ], [
    flowEdge("start", "bottom", "step1", "top"),
    flowEdge("step1", "bottom", "step2", "top"),
    flowEdge("step2", "bottom", "output", "top"),
    flowEdge("output", "bottom", "end", "top"),
  ]);
}

function createDecisionFlow(title: string, text: TemplateText): MindMapData {
  return createFlowchart(title, [
    flowNode("start", "terminator", text("start"), 0, 0),
    flowNode("submit", "data", text("submit"), 0, 100),
    flowNode("review", "process", text("review"), 0, 200),
    flowNode("note", "annotation", text("reviewNote"), 230, 200),
    flowNode("approved", "decision", text("approved"), 0, 320),
    flowNode("revise", "process", text("revise"), -240, 320),
    flowNode("archive", "document", text("archive"), 0, 450),
    flowNode("end", "terminator", text("end"), 0, 550),
  ], [
    flowEdge("start", "bottom", "submit", "top"),
    flowEdge("submit", "bottom", "review", "top"),
    flowEdge("review", "right", "note", "left", { line: "dashed", arrow: "none" }),
    flowEdge("review", "bottom", "approved", "top"),
    flowEdge("approved", "bottom", "archive", "top", { label: text("yes") }),
    flowEdge("approved", "left", "revise", "right", { label: text("no") }),
    flowEdge("revise", "top", "submit", "left"),
    flowEdge("archive", "bottom", "end", "top"),
  ]);
}

const SERPENTINE_STEPS = 12;

/** 开始 → 若干步骤 → 结束，每行 6 个左右交替。 */
function createSerpentineFlow(title: string, text: TemplateText): MindMapData {
  const nodes = Array.from({ length: SERPENTINE_STEPS }, (_, index) => {
    if (index === 0) return flowNode("n1", "terminator", text("start"), 0, 0);
    if (index === SERPENTINE_STEPS - 1) return flowNode(`n${index + 1}`, "terminator", text("end"), 0, 0);
    return flowNode(`n${index + 1}`, "process", text("step", { index }), 0, 0);
  });
  const edges = nodes.slice(1).map((node, index) => flowEdge(nodes[index].id, "right", node.id, "left"));
  return createFlowchartData(title, arrangeSerpentine({ version: 1, nodes, edges }, DEFAULT_SERPENTINE_PER_ROW)!);
}

const ORG_COLUMN = 270;
const ORG_MEMBER_OFFSET = 65;

function createOrgChart(title: string, text: TemplateText): MindMapData {
  const nodes = [flowNode("leader", "process", text("leader"), 0, 0, { style: ACCENT })];
  const edges: FlowEdge[] = [];
  ["departmentA", "departmentB", "departmentC"].forEach((department, column) => {
    const centerX = (column - 1) * ORG_COLUMN;
    nodes.push(flowNode(department, "process", text(department), centerX, 120, { style: SOFT }));
    edges.push(flowEdge("leader", "bottom", department, "top", { arrow: "none" }));
    [1, 2].forEach((index) => {
      const member = `${department}-${index}`;
      nodes.push(flowNode(member, "process", text("member", { index }), centerX + (index * 2 - 3) * ORG_MEMBER_OFFSET, 240, { width: 110 }));
      edges.push(flowEdge(department, "bottom", member, "top", { arrow: "none" }));
    });
  });
  return createFlowchart(title, nodes, edges);
}

const TIMELINE_STEP = 180;

/** 中间一排是时间，事项上下交替，避免相邻文字挤在一起。 */
function createTimeline(title: string, text: TemplateText): MindMapData {
  const nodes: FlowNode[] = [];
  const edges: FlowEdge[] = [];
  [1, 2, 3, 4, 5].forEach((index) => {
    const centerX = (index - 1) * TIMELINE_STEP;
    const above = index % 2 === 1;
    nodes.push(flowNode(`time${index}`, "terminator", text(`timelineDate${index}`), centerX, 0, { width: 100, style: ACCENT }));
    nodes.push(flowNode(`event${index}`, "process", text(`timelineEvent${index}`), centerX, above ? -110 : 110, { style: SOFT }));
    edges.push(flowEdge(`time${index}`, above ? "top" : "bottom", `event${index}`, above ? "bottom" : "top", { line: "dashed", arrow: "none" }));
    if (index > 1) edges.push(flowEdge(`time${index - 1}`, "right", `time${index}`, "left"));
  });
  return createFlowchart(title, nodes, edges);
}

/* ===== 注册表 ===== */

const BLANK_MINDMAP_ID = "blank-mindmap";

export const DIAGRAM_TEMPLATES: DiagramTemplate[] = [
  {
    id: BLANK_MINDMAP_ID, category: "mindmap",
    nameKey: "mindMap.templateBlank", descriptionKey: "diagram.templates.descriptions.blankMindMap", titleKey: "mindMap.untitled",
    create: (title) => createMindMap(title, []),
  },
  {
    id: "project", category: "mindmap",
    nameKey: "mindMap.templateProject", descriptionKey: "diagram.templates.descriptions.project",
    create: (title, text) => createMindMap(title, [
      [text("goals"), [text("coreGoal"), text("keyMetrics")]],
      [text("tasks"), [text("todo"), text("doing"), text("done")]],
      [text("schedule"), ["Q1", "Q2"]],
    ]),
  },
  {
    id: "meeting", category: "mindmap",
    nameKey: "mindMap.templateMeeting", descriptionKey: "diagram.templates.descriptions.meeting",
    create: (title, text) => createMindMap(title, [
      text("attendees"),
      [text("agenda"), [[text("agendaItem", { index: 1 }), [text("conclusion"), text("followUp")]]]],
      [text("actions"), [text("actionItem")]],
    ]),
  },
  {
    id: "reading", category: "mindmap",
    nameKey: "mindMap.templateReading", descriptionKey: "diagram.templates.descriptions.reading",
    create: (title, text) => createMindMap(title, [
      text("book"),
      [text("ideas"), [text("idea", { index: 1 }), text("idea", { index: 2 })]],
      text("quotes"),
      text("thoughts"),
    ]),
  },
  {
    id: "analysis", category: "mindmap",
    nameKey: "mindMap.templateAnalysis", descriptionKey: "diagram.templates.descriptions.analysis",
    create: (title, text) => createMindMap(title, [
      text("problem"),
      [text("causes"), [text("cause", { index: 1 }), text("cause", { index: 2 })]],
      [text("solutions"), [text("solutionA"), text("solutionB")]],
      text("plan"),
    ]),
  },
  {
    id: "blank-flowchart", category: "flowchart",
    nameKey: "diagram.templates.names.blankFlowchart", descriptionKey: "diagram.templates.descriptions.blankFlowchart", titleKey: "diagram.templates.untitledFlowchart",
    create: (title) => createFlowchart(title, [], []),
  },
  {
    id: "basic-flow", category: "flowchart",
    nameKey: "diagram.templates.names.basicFlow", descriptionKey: "diagram.templates.descriptions.basicFlow",
    create: createBasicFlow,
  },
  {
    id: "decision-flow", category: "flowchart",
    nameKey: "diagram.templates.names.decisionFlow", descriptionKey: "diagram.templates.descriptions.decisionFlow",
    create: createDecisionFlow,
  },
  {
    id: "serpentine", category: "flowchart",
    nameKey: "diagram.templates.names.serpentine", descriptionKey: "diagram.templates.descriptions.serpentine",
    create: createSerpentineFlow,
  },
  {
    id: "org-chart", category: "flowchart",
    nameKey: "diagram.templates.names.orgChart", descriptionKey: "diagram.templates.descriptions.orgChart",
    create: createOrgChart,
  },
  {
    id: "timeline", category: "flowchart",
    nameKey: "diagram.templates.names.timeline", descriptionKey: "diagram.templates.descriptions.timeline",
    create: createTimeline,
  },
];

/** 空白脑图就是服务端新建脑图的默认内容，建完不用再保存一次。 */
export function isBlankMindMapTemplate(template: DiagramTemplate): boolean {
  return template.id === BLANK_MINDMAP_ID;
}

export function getTemplateTitle(template: DiagramTemplate, t: Translate): string {
  return t(template.titleKey ?? template.nameKey);
}

export function createTemplateData(template: DiagramTemplate, t: Translate): MindMapData {
  return template.create(getTemplateTitle(template, t), (key, options) => t(`diagram.templates.texts.${key}`, options));
}

/* ===== 用户另存的模板 ===== */

/** 复制一张图的内容。视口是每张图自己的浏览位置，节点对应的任务也属于原来那张图，都不跟着走。 */
function copyDiagramData(data: MindMapData): MindMapData {
  const copy = JSON.parse(JSON.stringify(data)) as MindMapData;
  delete copy.viewport;
  delete copy.isTemplate;
  copy.root = withoutNodeTaskIds(copy.root);
  return copy;
}

export function toSavedTemplateData(data: MindMapData): MindMapData {
  return { ...copyDiagramData(data), isTemplate: true };
}

export function createDataFromSavedTemplate(data: MindMapData): MindMapData {
  return copyDiagramData(data);
}

/** “模板 · 工艺流程” → “工艺流程”；两种语言都认，切换过界面语言也能去掉。 */
export function stripSavedTemplatePrefix(title: string): string {
  return title.replace(/^(?:模板|Template) · /, "") || title;
}
