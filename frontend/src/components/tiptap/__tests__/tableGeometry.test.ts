import { afterEach, describe, expect, it } from "vitest";
import {
  BAR_MARGIN,
  RAIL_SIZE,
  findScrollContainer,
  fitMenuInViewport,
  resolveFloatingBarPosition,
  resolveTrackEdges,
  visibleBoundaries,
  visibleSegments,
} from "../tableGeometry";

describe("表外轨道坐标", () => {
  it("由单元格推出边界，合并单元格遮住的内部边界按等分补齐", () => {
    expect(resolveTrackEdges([{ from: 0, to: 1, start: 0, end: 80 }, { from: 1, to: 2, start: 80, end: 200 }], 2)).toEqual([0, 80, 200]);
    expect(resolveTrackEdges([{ from: 0, to: 2, start: 0, end: 100 }, { from: 2, to: 3, start: 100, end: 150 }], 3)).toEqual([0, 50, 100, 150]);
  });

  it("横向滚动时裁剪到可视范围，丢弃不可见的列与边界", () => {
    const edges = [0, 100, 200, 300, 400];
    expect(visibleSegments(edges, { start: 150, end: 320 })).toEqual([
      { index: 1, start: 150, end: 200 },
      { index: 2, start: 200, end: 300 },
      { index: 3, start: 300, end: 320 },
    ]);
    expect(visibleBoundaries(edges, { start: 150, end: 320 })).toEqual([{ index: 2, at: 200 }, { index: 3, at: 300 }]);
    // 表格首尾边界由末尾 + 条负责，不出现在缝隙插入点里。
    expect(visibleBoundaries(edges, { start: 0, end: 400 }).map(({ index }) => index)).toEqual([1, 2, 3]);
  });
});

describe("悬浮栏定位", () => {
  const container = { top: 100, left: 50, right: 850, bottom: 700 };
  const size = { width: 400, height: 40 };

  it("位于整张表与列轨道上方，不压住表格", () => {
    const position = resolveFloatingBarPosition({ table: { top: 300, left: 120, right: 700, bottom: 500 }, container, ...size })!;
    expect(position.docked).toBe(false);
    expect(position.top + size.height).toBeLessThanOrEqual(300 - RAIL_SIZE);
    expect(position.left).toBe(120);
  });

  it("表顶滚出可视区后吸附在滚动容器顶边内侧 8px", () => {
    expect(resolveFloatingBarPosition({ table: { top: -400, left: 120, right: 700, bottom: 500 }, container, ...size }))
      .toEqual({ top: 100 + BAR_MARGIN, left: 120, docked: true });
  });

  it("表格完全离开可视区时隐藏", () => {
    expect(resolveFloatingBarPosition({ table: { top: -400, left: 120, right: 700, bottom: 90 }, container, ...size })).toBeNull();
    expect(resolveFloatingBarPosition({ table: { top: 720, left: 120, right: 700, bottom: 900 }, container, ...size })).toBeNull();
  });

  it("左右都不越出滚动容器", () => {
    expect(resolveFloatingBarPosition({ table: { top: 300, left: -500, right: 700, bottom: 500 }, container, ...size })!.left).toBe(58);
    expect(resolveFloatingBarPosition({ table: { top: 300, left: 700, right: 900, bottom: 500 }, container, ...size })!.left).toBe(442);
  });
});

describe("菜单避让与滚动容器", () => {
  afterEach(() => { document.body.innerHTML = ""; });

  it("靠近右下角时向内收，菜单比视口高时贴顶", () => {
    expect(fitMenuInViewport({ top: 780, left: 1270 }, { width: 224, height: 300 }, { width: 1280, height: 800 })).toEqual({ top: 492, left: 1048 });
    expect(fitMenuInViewport({ top: 100, left: 10 }, { width: 224, height: 900 }, { width: 1280, height: 800 })).toEqual({ top: 8, left: 10 });
  });

  it("跳过只负责横向滚动的 tableWrapper", () => {
    document.body.innerHTML = '<div id="outer" style="overflow-y:auto"><div class="tableWrapper" style="overflow-y:auto"><table></table></div></div>';
    expect(findScrollContainer(document.querySelector("table")!)?.id).toBe("outer");
  });
});
