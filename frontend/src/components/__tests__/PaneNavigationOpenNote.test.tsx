import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { Note } from "@/types";

const note = { id: "11111111-1111-4111-8111-111111111111", title: "已经打开的笔记", notebookId: "nb" } as Note;
vi.mock("@/lib/api", () => ({ api: { getNote: vi.fn(async () => note) } }));
vi.mock("@/lib/realtime", () => ({ realtime: { on: () => () => undefined } }));

import { openNoteById } from "@/lib/blockNavigation";
import { usePaneNavigation } from "../editorPane/usePaneNavigation";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("手机停在列表时，打开正好是当前这篇的笔记也会切回编辑页", async () => {
  const actions = { setActiveNote: vi.fn(), openNoteTab: vi.fn(), setMobileView: vi.fn() };
  const loadNote = async ({ request, onSuccess }: { request: () => Promise<Note>; onSuccess: (note: Note) => void }) => onSuccess(await request());
  function Pane() {
    usePaneNavigation({ activeNote: note, loadNote, t: (key: string) => key, actions, userPrefs: { enableNoteTabs: false } } as never);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => { root.render(<Pane />); });
  await act(async () => { openNoteById(note.id); });
  expect(actions.setActiveNote).toHaveBeenCalledWith(note);
  expect(actions.setMobileView).toHaveBeenCalledWith("editor");
  act(() => root.unmount());
});
