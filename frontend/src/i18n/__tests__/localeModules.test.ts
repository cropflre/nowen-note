// @vitest-environment jsdom
import { afterAll, describe, expect, it, vi } from "vitest";
import { createLocaleResourceCache, loadLocalePart } from "../localeResources";
import type { SupportedAppLanguage } from "../locale";

const languages: SupportedAppLanguage[] = ["zh-CN", "zh-TW", "en", "ja", "ko"];
const legacy = import.meta.glob("../locales/*.json", { eager: true, import: "default" });
describe("modular resource packs", () => {
  it.each(languages)("preserves every translated key and value in %s", async language => {
    const [base, finance, novel, settings, mcp] = await Promise.all([
      loadLocalePart(language), loadLocalePart(language, "finance"), loadLocalePart(language, "novel"), loadLocalePart(language, "settings-details"), loadLocalePart(language, "mcp"),
    ]);
    expect({ ...base, ...finance, ...novel, ...settings, ...mcp }).toEqual(legacy[`../locales/${language}.json`]);
    const baseFinance = base.finance as Record<string, unknown>;
    const baseNovel = base.novelStudio as Record<string, unknown>;
    expect(base).not.toHaveProperty("mcpConnect"); expect(base).not.toHaveProperty("embeddingSettingsI18n");
    expect(baseFinance).not.toHaveProperty("transactions");
    expect(baseNovel).not.toHaveProperty("lint");
    expect(baseFinance).toHaveProperty("subscriptions.due.today");
    expect(baseNovel).toHaveProperty("title");
  });
  it.each(languages)("the %s texts of a share page are a small copy of the full dictionary", async language => {
    const [share, base] = await Promise.all([loadLocalePart(language, "share"), loadLocalePart(language)]);
    expect(base).toMatchObject(share);
    expect(JSON.stringify(share).length).toBeLessThan(JSON.stringify(base).length / 10);
  });
  it("deduplicates pending fetches, caches successes, and retries failures", async () => {
    const ok = { default: { common: { loading: "Loading" } } };
    const loader = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(ok);
    const source = Object.fromEntries(languages.map(language => [
      language, { base: loader, share: loader, novel: loader, finance: loader, "settings-details": loader, mcp: loader }
    ])) as unknown as NonNullable<Parameters<typeof createLocaleResourceCache>[0]>;
    const cache = createLocaleResourceCache(source);
    const first = cache("ja");
    expect(cache("ja")).toBe(first);
    await expect(first).rejects.toThrow("offline");
    const second = cache("ja");
    expect(cache("ja")).toBe(second);
    expect(await second).toEqual(ok.default);
    expect(await cache("ja")).toEqual(ok.default);
    expect(loader).toHaveBeenCalledTimes(2);
    await cache("ja", "finance");
    expect(loader).toHaveBeenCalledTimes(3);
  });
});
describe("production locale bootstrap contract", () => {
  afterAll(() => { vi.unstubAllEnvs(); localStorage.removeItem("i18nextLng"); });
  it("starts with only the active dictionary, defers features, and preserves active features after language changes", async () => {
    vi.stubEnv("MODE", "production");
    localStorage.setItem("i18nextLng", "ja");
    const { default: i18n, appI18nReady, ensureTranslationModule, changeAppLanguage, warmOfflineLanguagePacks } = await import("../index");
    await appI18nReady;
    expect(i18n.language).toBe("ja");
    expect(i18n.getResourceBundle("ja", "translation")).toBeDefined();
    // English is the safety net; it joins well after startup instead of delaying it.
    expect(i18n.getResourceBundle("en", "translation")).toBeUndefined();
    expect(i18n.getResourceBundle("ko", "translation")).toBeUndefined();
    expect(i18n.getResource("ja", "translation", "finance.transactions")).toBeUndefined();
    expect(i18n.t("common.loading")).not.toEqual("common.loading");
    expect(i18n.t("finance.subscriptions.due.today")).not.toEqual("finance.subscriptions.due.today");
    await ensureTranslationModule("finance");
    expect(i18n.getResource("ja", "translation", "finance.transactions")).toBeDefined();
    await ensureTranslationModule("settings-details");
    expect(i18n.getResource("ja", "translation", "settingsNav")).toBeDefined();
    expect(i18n.getResource("ja", "translation", "mcpConnect")).toBeUndefined();
    await ensureTranslationModule("mcp");
    const switched = await changeAppLanguage("ko", true);
    expect(switched).toBe(true);
    expect(i18n.language).toBe("ko");
    expect(document.documentElement.lang).toBe("ko");
    expect(localStorage.getItem("i18nextLng")).toBe("ko");
    expect(i18n.getResource("ko", "translation", "finance.transactions")).toBeDefined();
    expect(i18n.getResource("ko", "translation", "settingsNav")).toBeDefined();
    expect(i18n.getResource("ko", "translation", "mcpConnect")).toBeDefined();
    expect(i18n.getResource("ko", "translation", "novelStudio.lint")).toBeUndefined();
    await ensureTranslationModule("novel");
    expect(i18n.getResource("ko", "translation", "novelStudio.lint")).toBeDefined();
    expect(i18n.t("novelStudio.title")).not.toBe("novelStudio.title");
    vi.useFakeTimers();
    try {
      warmOfflineLanguagePacks();
      expect(i18n.getResourceBundle("en", "translation")).toBeUndefined();
      await vi.advanceTimersByTimeAsync(20_000);
    } finally { vi.useRealTimers(); }
    await vi.waitFor(() => expect(i18n.getResourceBundle("en", "translation")).toBeDefined());
    expect(i18n.getResource("en", "translation", "common.loading")).toBeTruthy();
    const [earlier, later] = await Promise.all([changeAppLanguage("zh-CN", true),changeAppLanguage("zh-TW", true)]);
    expect(earlier).toBe(false);
    expect(later).toBe(true);
    expect(i18n.language).toBe("zh-TW");
    expect(localStorage.getItem("i18nextLng")).toBe("zh-TW");
  });
  it("starts a visitor's share page with its small dictionary and adds the rest before an editor opens", async () => {
    vi.resetModules();
    vi.stubEnv("MODE", "production");
    localStorage.setItem("i18nextLng", "zh-CN");
    history.replaceState(null, "", "/share/abc_-123");
    try {
      const { default: i18n, appI18nReady, ensureBaseTranslations } = await import("../index");
      await appI18nReady;
      expect(i18n.t("sharedReader.sharedBy", { name: "作者" })).toContain("作者");
      expect(i18n.getResource("zh-CN", "translation", "tiptap.undo")).toBeUndefined();
      await ensureBaseTranslations();
      expect(i18n.getResource("zh-CN", "translation", "tiptap.undo")).toBeDefined();
      expect(Object.keys(i18n.store.data)).toEqual(["zh-CN"]);
    } finally {
      history.replaceState(null, "", "/");
    }
  });
  it("falls back to English without changing the saved choice when the active dictionary cannot load", async () => {
    vi.resetModules();
    vi.stubEnv("MODE", "production");
    localStorage.setItem("i18nextLng", "ja");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.doMock("../localeResources", async () => {
      const actual = await vi.importActual<typeof import("../localeResources")>("../localeResources");
      return { ...actual, loadLocalePart: (language: SupportedAppLanguage, part?: "base") => language === "ja" ? Promise.reject(new TypeError("offline")) : actual.loadLocalePart(language, part) };
    });
    try {
      const { default: i18n, appI18nReady } = await import("../index");
      await appI18nReady;
      expect(i18n.language).toBe("en");
      expect(i18n.t("common.loading")).not.toBe("common.loading");
      expect(localStorage.getItem("i18nextLng")).toBe("ja");
    } finally {
      vi.doUnmock("../localeResources");
      vi.restoreAllMocks();
    }
  });
});

describe("offline editor insertion feedback", () => {
  it.each(languages)("does not claim a server upload when the editor has only added a local file in %s", async language => {
    const pack = await loadLocalePart(language) as { tiptap: Record<string, string> };
    for (const key of ["attachmentUploading", "attachmentUploaded", "imageUploading", "imageUploadSuccess", "videoUploading", "videoUploaded"]) {
      const label = pack.tiptap[key];
      expect(label?.trim()).toBeTruthy();
      expect(label).not.toMatch(/upload|上传|上傳|アップロード|업로드/i);
    }
  });
});
