// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import i18n from "@/i18n";
import AIKnowledgeScopePicker from "@/components/AIKnowledgeScopePicker";
import CopilotMessageBody from "@/components/agent/CopilotMessageBody";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("translates the selected knowledge scope and code controls without rewriting notebook or assistant contents", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onChange = vi.fn();
  try {
    await act(async () => root.render(
      <>
        <AIKnowledgeScopePicker notebooks={[{ id: "book-a", name: "我的笔记本" }]} value="" onChange={onChange} allLabel="All" />
        <CopilotMessageBody content={"\n```js\nconst 原文 = 1;\n```"} />
      </>,
    ));
    await act(async () => host.querySelector("button")?.click());
    for (const [locale, scope, copy] of [
      ["zh-CN", "选择知识库范围", "复制代码"],
      ["zh-TW", "選擇知識庫範圍", "複製程式碼"],
      ["en", "Choose knowledge scope", "Copy code"],
      ["ja", "ナレッジの範囲を選択", "コードをコピー"],
      ["ko", "지식 범위 선택", "코드 복사"],
    ]) {
      await act(async () => { await i18n.changeLanguage(locale); });
      expect(document.body.textContent).toContain(scope);
      expect(host.textContent).toContain(copy);
      expect(document.body.textContent).toContain("我的笔记本");
      expect(host.textContent).toContain("const 原文 = 1;");
    }
    const notebook = Array.from(document.body.querySelectorAll("button")).find(el => el.textContent?.includes("我的笔记本"));
    await act(async () => notebook?.click());
    expect(onChange).toHaveBeenCalledWith("book-a");
  } finally {
    await act(async () => root.unmount());
    await i18n.changeLanguage("zh-CN");
    host.remove();
  }
});
