import { describe, expect, it } from "vitest";
import type { MindMapData } from "@/types";
import { pruneMindMapReferences } from "@/lib/mindMapReferences";

function map(children: string[], extra: Partial<MindMapData> = {}): MindMapData {
  return {
    root: { id: "root", text: "Root", children: children.map((id) => ({ id, text: id, children: [] })) },
    ...extra,
  };
}

describe("pruning references after nodes are removed", () => {
  it("drops relations that point to a missing node", () => {
    const data = map(["a", "b"], {
      relations: [
        { id: "r1", fromId: "a", toId: "b" },
        { id: "r2", fromId: "a", toId: "gone" },
        { id: "r3", fromId: "gone", toId: "b" },
      ],
    });
    expect(pruneMindMapReferences(data).relations?.map((relation) => relation.id)).toEqual(["r1"]);
  });

  it("shrinks boundaries and removes those with fewer than two nodes left", () => {
    const data = map(["a", "b"], {
      boundaries: [
        { id: "keep", nodeIds: ["a", "b", "gone"], color: "#22c55e" },
        { id: "drop", nodeIds: ["a", "gone"] },
        { id: "same", nodeIds: ["a", "b"] },
      ],
    });
    expect(pruneMindMapReferences(data).boundaries).toEqual([
      { id: "keep", nodeIds: ["a", "b"], color: "#22c55e" },
      { id: "same", nodeIds: ["a", "b"] },
    ]);
  });

  it("returns the same object when nothing changes and never edits the input", () => {
    const plain = map(["a"]);
    expect(pruneMindMapReferences(plain)).toBe(plain);
    const intact = map(["a", "b"], { relations: [{ id: "r1", fromId: "a", toId: "b" }], boundaries: [{ id: "x", nodeIds: ["a", "b"] }] });
    expect(pruneMindMapReferences(intact)).toBe(intact);
    const broken = map(["a"], { relations: [{ id: "r1", fromId: "a", toId: "gone" }] });
    const before = structuredClone(broken);
    expect(pruneMindMapReferences(broken)).not.toBe(broken);
    expect(broken).toEqual(before);
  });

  it("sees nodes hidden inside collapsed branches", () => {
    const data: MindMapData = {
      root: { id: "root", text: "Root", children: [{ id: "a", text: "a", collapsed: true, children: [{ id: "a1", text: "a1", children: [] }] }] },
      relations: [{ id: "r1", fromId: "root", toId: "a1" }],
    };
    expect(pruneMindMapReferences(data)).toBe(data);
  });
});
