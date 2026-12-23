import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const java = (name: string) => readFileSync(resolve(process.cwd(), `android/app/src/main/java/com/nowen/note/${name}.java`), "utf8");

describe("附件原生传输插件的约束", () => {
  const client = java("AttachmentTransferClient"), plugin = java("AttachmentTransferPlugin");

  it("在主界面注册，路径先规范化再限定在附件目录里", () => {
    expect(java("MainActivity")).toContain("registerPlugin(AttachmentTransferPlugin.class);");
    expect(client).toContain("getCanonicalFile()");
    expect(client).toContain('new File(filesDir, "attachments").getCanonicalPath() + File.separator');
    expect(plugin).toContain("AttachmentTransferClient.resolveFile(getContext().getFilesDir(), path, url)");
  });

  it("不跟随重定向，上传按固定长度流式写出，不把整个文件读进内存", () => {
    expect(client).toContain("setInstanceFollowRedirects(false)");
    expect(client).toContain("setFixedLengthStreamingMode(file.length())");
    expect(client).not.toMatch(/readAllBytes|Base64/);
  });

  it("空间不足和内容对不上用单独的错误码回传，与网络中断分开", () => {
    expect(plugin).toContain('call.reject("Attachment transfer failed", error.code)');
    for (const code of ["DOWNLOAD_INVALID", "STORAGE_WRITE_FAILED"]) expect(client).toContain(`"${code}"`);
  });

  it("令牌和服务器地址不进日志，也不进回传给页面的错误", () => {
    for (const source of [client, plugin]) expect(source).not.toMatch(/\bLog\.|Logger|System\.out|printStackTrace|getMessage\(\)/);
  });
});
