// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import "@/i18n";
import BuiltinModuleView from "../BuiltinModuleView";
import { BUILTIN_MODULES } from "@/lib/builtinModules";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const originalLoad = BUILTIN_MODULES.finance.load;
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  BUILTIN_MODULES.finance.load = originalLoad;
  vi.restoreAllMocks();
});

it("shows a placeholder, keeps a failed download inside the module and opens it on retry", async () => {
  let fail: (error: Error) => void = () => {};
  const load = vi.fn()
    .mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }))
    .mockResolvedValue({ default: ({ note }: { note: string }) => <p>finance page {note}</p> });
  BUILTIN_MODULES.finance.load = load;

  const view = (open: boolean) => <><p>other page</p>{open && <BuiltinModuleView<{ note: string }> id="finance" note="ok" />}</>;
  await act(async () => root.render(view(false)));
  expect(load).not.toHaveBeenCalled();

  await act(async () => root.render(view(true)));
  expect(host.querySelector('[role="status"]')).not.toBeNull();

  await act(async () => fail(new TypeError("Failed to fetch dynamically imported module")));
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  expect(host.textContent).toContain("other page");

  await act(async () => host.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.textContent).toContain("finance page ok");
  expect(load).toHaveBeenCalledTimes(2);

  await act(async () => root.render(view(false)));
  await act(async () => root.render(view(true)));
  expect(load).toHaveBeenCalledTimes(2);
});

it("offers to reload the page once a retry failed too", async () => {
  // Older Chromium (seen in 149) remembers a failed module download, so there only a reload helps.
  BUILTIN_MODULES.finance.load = vi.fn().mockRejectedValue(new TypeError("Failed to fetch dynamically imported module"));
  const buttons = () => [...host.querySelectorAll<HTMLButtonElement>('[role="alert"] button')];
  await act(async () => root.render(<BuiltinModuleView id="finance" />));
  expect(buttons()).toHaveLength(1);
  await act(async () => buttons()[0].click());
  expect(buttons()).toHaveLength(2);
});
