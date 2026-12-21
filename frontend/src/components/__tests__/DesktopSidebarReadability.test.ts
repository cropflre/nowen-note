import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const source = (name: string) => readFileSync(path.resolve(__dirname, `../${name}`), "utf8");

describe("desktop sidebar readability", () => {
  it("keeps primary tree labels readable in both desktop browsing modes", () => {
    const tree = source("KnowledgeTreePanel.tsx");
    const quick = source("MobileKnowledgeTreePanel.tsx");

    expect(tree).toContain('classicText ? "gap-1.5 py-1.5 text-xs" : "gap-1.5 py-1.5 text-sm leading-5"');
    expect(tree).toContain('variant === "mobile" || classicText ? "text-tx-secondary" : "text-tx-primary"');
    expect(quick).toContain('classicText ? "text-xs" : "text-sm font-medium"');
    expect(quick).toContain('variant === "mobile" || classicText ? "text-tx-secondary" : "text-tx-primary"');
  });

  it("uses larger desktop rail labels and more legible note previews", () => {
    const rail = source("NavRail.tsx");
    const notes = source("noteList/NoteCard.tsx");
    const viewport = source("noteList/VirtualNoteList.tsx");

    expect(rail).toContain('classicText ? "text-[10px] leading-none"');
    expect(rail).toContain('"text-[11px] font-medium leading-tight"');
    expect(notes).toContain('classicText ? "text-xs text-tx-tertiary" : "text-[13px] text-tx-secondary"');
    // Row sizes are shared by cards and the virtual viewport; numerical layout
    // cases are verified in noteListPresentation.test.ts.
    expect(notes).toContain('minHeight: (rowHeight ?? noteListRowHeight(titleOnly, searchQuery)) - 4');
    expect(viewport).toContain('rowHeight={itemHeight}');
    expect(viewport).toContain('const itemHeight = noteListRowHeight(titleOnly, searchQuery, textScale)');
  });
});
