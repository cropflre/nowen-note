import { beforeEach, describe, expect, it } from "vitest";
import {
  getLastMoveNotebook,
  rememberLastMoveNotebook,
  resolveDefaultMoveNotebook,
} from "../moveNoteMemory";

describe("moveNoteMemory", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("remembers and resolves the last moved notebook per workspace", () => {
    const personalNotebooks = [{ id: "nb-1" }, { id: "nb-2" }];
    const teamNotebooks = [{ id: "ws-nb-1" }, { id: "ws-nb-2" }];

    rememberLastMoveNotebook(null, "nb-2");
    rememberLastMoveNotebook("ws-alpha", "ws-nb-1");

    expect(getLastMoveNotebook(null)).toBe("nb-2");
    expect(getLastMoveNotebook("ws-alpha")).toBe("ws-nb-1");
    expect(resolveDefaultMoveNotebook(null, personalNotebooks, "nb-1")).toBe("nb-2");
    expect(resolveDefaultMoveNotebook("ws-alpha", teamNotebooks, "ws-nb-2")).toBe("ws-nb-1");
  });

  it("returns null when the remembered notebook is the current notebook or no longer exists", () => {
    const notebooks = [{ id: "nb-1" }, { id: "nb-2" }];
    rememberLastMoveNotebook(null, "nb-1");
    expect(resolveDefaultMoveNotebook(null, notebooks, "nb-1")).toBeNull();

    rememberLastMoveNotebook(null, "nb-deleted");
    expect(resolveDefaultMoveNotebook(null, notebooks, "nb-1")).toBeNull();
  });
});
