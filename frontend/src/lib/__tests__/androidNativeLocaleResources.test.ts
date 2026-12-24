import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const resource = (dir: string) => readFileSync(resolve(process.cwd(), "android/app/src/main/res", dir, "strings.xml"), "utf8");
const java = (name: string) => readFileSync(resolve(process.cwd(), "android/app/src/main/java/com/nowen/note", name + ".java"), "utf8");
const dirs = ["values", "values-en", "values-zh", "values-b+zh+Hant", "values-ja", "values-ko"] as const;
function strings(xml: string) {
  return Object.fromEntries([...xml.matchAll(/<string name="([^"]+)">(.*?)<\/string>/gs)].map(m => [m[1], m[2]]));
}
function placeholders(s: string) {
  return [...s.matchAll(/%\d+\$[ds]/g)].map(m => m[0]).sort();
}

describe("Android-native share import / media / task widget resources", () => {
  it("provides each user-visible native string in default and all five supported locales including placeholders", () => {
    const all = dirs.map(dir => strings(resource(dir)));
    const baseKeys = Object.keys(all[0]).filter(key => /^(share_|media_|widget_)/.test(key)).sort();
    expect(baseKeys).toHaveLength(31);
    for (const dictionary of all) {
      expect(Object.keys(dictionary).filter(key => /^(share_|media_|widget_)/.test(key)).sort()).toEqual(baseKeys);
      for (const key of baseKeys) {
        expect(dictionary[key]).toBeTruthy();
        expect(placeholders(dictionary[key])).toEqual(placeholders(all[0][key]));
      }
    }
    expect(all[0].media_share_export_title).toBe(all[1].media_share_export_title);
    expect(all[2].app_name).toBe("弄文笔记");
    expect(all[3].app_name).toBe("弄文筆記");
    expect(all[3].title_activity_main).toBe("弄文筆記");
    expect(all[4].share_upload_cancelled).toBe("アップロードをキャンセルしました");
    expect(all[5].share_upload_cancelled).toBe("업로드가 취소되었습니다");
  });

  it("preserves share payload's file/name and backend error contract while getting static native UI text from resources", () => {
    const share = java("ShareImportPlugin");
    const media = java("MediaStoreSavePlugin");
    const widget = java("TaskWidgetPlugin");
    const keys = Object.keys(strings(resource("values"))).filter(key => /^(share_|media_|widget_)/.test(key));
    for (const key of keys) expect([share, media, widget].join("\n")).toContain("R.string." + key);
    expect(share).toContain('item.put("name", safeName)');
    expect(share).toContain('lookup.item.optString("name", "shared-file")');
    expect(share).toContain('response.optString("error", context.getString(R.string.share_upload_http_failed, status))');
    expect(share).toContain('throw new UploadException("UPLOAD_CANCELLED", context.getString(R.string.share_upload_cancelled))');
    expect(share).toContain('throw new UploadException("INVALID_RESPONSE", context.getString(R.string.share_invalid_response, status))');
    expect(media).toContain('getContext().getString(R.string.media_no_app), "NO_APP"');
    expect(media).toContain('getContext().getString(R.string.media_no_space), "NO_SPACE"');
    expect(media).toContain('getContext().getString(R.string.media_file_failed, error.getClass().getSimpleName()), "FILE_FAILED"');
    expect(media).toContain('call.getString("title", getContext().getString(R.string.media_share_export_title))');
    expect(widget).toContain('call.reject(getContext().getString(R.string.widget_update_failed))');
  });
});
