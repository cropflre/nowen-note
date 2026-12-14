import { describe, expect, it } from "vitest";
import {
  getMindMapNodeStyle,
  parseMindMapDocument,
  preserveMindMapNodeStyleInSerializedData,
  withMindMapNodeStyle,
} from "../mindMapAppearance";

describe("mind map appearance", () => {
  it("keeps old mind maps on the card style by default", () => {
    const document = parseMindMapDocument('{"root":{"id":"root","text":"Map"}}');
    expect(getMindMapNodeStyle(document)).toBe("card");
  });

  it("stores the style without removing existing document fields", () => {
    const document = withMindMapNodeStyle({
      root: { id: "root", text: "Map" },
      layout: "left-right",
      appearance: { density: "comfortable" },
    }, "minimal");

    expect(document.layout).toBe("left-right");
    expect(document.appearance).toEqual({ density: "comfortable", nodeStyle: "minimal" });
  });

  it("preserves an active style across legacy editor autosaves", () => {
    const merged = preserveMindMapNodeStyleInSerializedData(
      '{"root":{"id":"root","text":"Map"},"viewport":{"zoom":1}}',
      "minimal",
    );
    expect(JSON.parse(merged).appearance.nodeStyle).toBe("minimal");

    const explicit = preserveMindMapNodeStyleInSerializedData(
      '{"root":{"id":"root","text":"Map"},"appearance":{"nodeStyle":"card"}}',
      "minimal",
    );
    expect(JSON.parse(explicit).appearance.nodeStyle).toBe("card");
  });
});
