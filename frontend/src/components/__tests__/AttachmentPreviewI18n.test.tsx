import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { it, expect, vi } from "vitest";
import i18n from "@/i18n";
import AttachmentMediaPreview from "@/components/attachmentPreview/AttachmentMediaPreview";
import ExcelWorkbookPreview from "@/components/ExcelWorkbookPreview";
import AttachmentTextPreview from "@/components/attachmentPreview/AttachmentTextPreview";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
it("renders five media and spreadsheet previews in-place without translating filenames or refetching text", async () => {
  const text = "用户原始内容";
  const fetchMock = vi.fn(async () => ({ ok: true, arrayBuffer: async () => new TextEncoder().encode(text).buffer }));
  vi.stubGlobal("fetch", fetchMock);
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => {
      await i18n.changeLanguage("zh-CN");
      root.render(<>
        <AttachmentMediaPreview filename="原始视频.unknown" url="/file.unknown" mimeType="application/x-unknown" kind="video" />
        <ExcelWorkbookPreview data="invalid" />
        <AttachmentTextPreview filename="原始文件.txt" url="/file.txt" mimeType="text/plain" size={100} />
      </>);
    });
    await vi.waitFor(() => expect(host.textContent).toContain(text));
    const expected = [
      ["zh-CN", "下载原文件", "无法解析该 Excel 工作簿快照。"],
      ["zh-TW", "下載原始檔案", "無法解析此 Excel 活頁簿快照。"],
      ["en", "Download original file", "Unable to parse this Excel workbook snapshot."],
      ["ja", "元のファイルをダウンロード", "この Excel ブックのスナップショットを解析できません。"],
      ["ko", "원본 파일 다운로드", "이 Excel 통합 문서 스냅샷을 분석할 수 없습니다."],
    ];
    for (const [lang, download, excel] of expected) {
      await act(async () => { await i18n.changeLanguage(lang); });
      expect(host.textContent).toContain(download);
      expect(host.textContent).toContain(excel);
      expect(host.textContent).toContain(text);
      expect(host.querySelector("a[download]")?.getAttribute("download")).toBe("原始视频.unknown");
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals();
  }
});
