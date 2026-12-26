import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const main = resolve(process.cwd(), "android/app/src/main"), read = (file: string) => readFileSync(resolve(main, file), "utf8");
const java = (name: string) => read(`java/com/nowen/note/${name}.java`);

/** 换字号、换壁纸或退出后再打开时，界面没了进程还在；没提交的事务会一直锁着本机库。 */
describe("安卓界面销毁时收掉本机库", () => {
  it("DCC-012: 界面销毁时先收掉本机库，再停数据库所在的线程", () => {
    const destroy = java("MainActivity").match(/public void onDestroy\(\) \{[\s\S]*?\n {2}\}/)![0];
    const release = destroy.indexOf("LocalDatabaseConnections.close(getBridge());");
    expect(release).toBeGreaterThan(-1);
    expect(release).toBeLessThan(destroy.indexOf("super.onDestroy();"));
  });

  it("DCC-012: 没提交的事务在原来的线程上回滚以后才关连接", () => {
    const source = java("LocalDatabaseConnections");
    expect(source).toContain("bridge.execute(() -> {");
    expect(source.indexOf("plugin.rollbackTransaction(")).toBeGreaterThan(-1);
    expect(source.indexOf("plugin.rollbackTransaction(")).toBeLessThan(source.indexOf("plugin.closeConnection("));
    expect(source).toContain("closed.await(WAIT_MS, TimeUnit.MILLISECONDS)");
  });

  it("折叠屏展开、改显示大小时不重建界面", () => {
    expect(read("AndroidManifest.xml")).toMatch(/android:configChanges="[^"]*\|density"/);
  });
});
