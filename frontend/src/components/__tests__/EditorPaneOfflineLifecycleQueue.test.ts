import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(path.resolve(__dirname, "../EditorPane.tsx"), "utf8");

describe("EditorPane lifecycle offline queue", () => {
  it("queues lifecycle snapshots only while the browser is offline", () => {
    const start = source.indexOf("const flushToLocal = () => {");
    const end = source.indexOf("const onPageHide = () => flushToLocal();", start);
    const flushToLocal = source.slice(start, end);

    expect(flushToLocal).toContain("if (navigator.onLine) return;");
    // 手机的修改由本机库和它的待同步记录负责，再排进网页版队列会留下一份永远发不出去的旧内容。
    expect(flushToLocal.indexOf("if (getLocalRepository()) return;")).toBeGreaterThan(-1);
    expect(flushToLocal.indexOf("if (getLocalRepository()) return;")).toBeLessThan(flushToLocal.indexOf("enqueueOfflineMutation({"));
    expect(flushToLocal).toContain("enqueueOfflineMutation({");
  });
});
