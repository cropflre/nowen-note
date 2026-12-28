"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const {
  normalizeLocale,
  resolveSystemLocale,
  isChineseLocale,
} = require("../locale");

test("桌面端识别五种界面语言，未知语言回退英文", () => {
  for (const value of ["zh", "zh-CN", "zh_CN.UTF-8", "zh-Hans-HK", "zh-Hans-CN"]) {
    assert.equal(normalizeLocale(value), "zh-CN", `expected zh-CN for ${value}`);
    assert.equal(isChineseLocale(value), true);
  }

  for (const value of ["en", "en_US.UTF-8", "fr_FR.UTF-8", "C", "C.UTF-8", "POSIX"]) {
    assert.equal(normalizeLocale(value), "en", `expected en for ${value}`);
    assert.equal(isChineseLocale(value), false);
  }

  for (const value of ["zh-TW", "zh_HK.UTF-8", "zh-MO", "zh-Hant-CN"]) {
    assert.equal(normalizeLocale(value), "zh-TW");
    assert.equal(isChineseLocale(value), true);
  }
  assert.equal(normalizeLocale("ja_JP.UTF-8"), "ja");
  assert.equal(normalizeLocale("ko-KR"), "ko");
  assert.equal(normalizeLocale(""), null);
  assert.equal(normalizeLocale("   "), null);
  assert.equal(normalizeLocale(undefined), null);
});

test("resolveSystemLocale prioritizes LC_ALL > LC_MESSAGES > LANG > appLocale > intlLocale > en", () => {
  assert.equal(
    resolveSystemLocale({
      env: { LC_ALL: "en_US.UTF-8", LC_MESSAGES: "zh_CN.UTF-8", LANG: "zh_CN.UTF-8" },
      appLocale: "zh-CN",
    }),
    "en",
  );

  assert.equal(
    resolveSystemLocale({
      env: { LC_MESSAGES: "zh_TW.UTF-8", LANG: "en_US.UTF-8" },
      appLocale: "en-US",
    }),
    "zh-TW",
  );

  assert.equal(
    resolveSystemLocale({
      env: { LANG: "C" },
      appLocale: "zh-CN",
    }),
    "en",
  );

  assert.equal(
    resolveSystemLocale({
      env: { LANG: "ja_JP.UTF-8" },
      appLocale: "zh-CN",
    }),
    "ja",
  );

  assert.equal(
    resolveSystemLocale({
      env: {},
      appLocale: "zh-CN",
    }),
    "zh-CN",
  );

  assert.equal(
    resolveSystemLocale({
      env: {},
      appLocale: "de-DE",
    }),
    "en",
  );

  assert.equal(
    resolveSystemLocale({
      env: {},
      appLocale: "",
      intlLocale: "fr-FR",
    }),
    "en",
  );
});

function loadWithMockElectron(modulePath) {
  const originalLoad = Module._load;
  const mockElectron = {
    Menu: {
      buildFromTemplate: (template) => template,
      setApplicationMenu: () => {},
      getApplicationMenu: () => null,
    },
    app: {
      name: "Nowen Note",
      isPackaged: true,
      getLocale: () => "en-US",
      quit: () => {},
    },
    shell: { openExternal: () => {} },
    BrowserWindow: {
      getFocusedWindow: () => null,
      getAllWindows: () => [],
    },
    Tray: function MockTray() {},
    nativeImage: { createFromPath: () => ({ resize: () => ({}) }) },
  };

  delete require.cache[require.resolve(modulePath)];
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === "electron") return mockElectron;
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    return require(modulePath);
  } finally {
    Module._load = originalLoad;
  }
}

test("menu and tray labels support five languages", () => {
  const { buildMenuTemplate } = loadWithMockElectron("../menu");
  const { buildTrayMenuTemplate } = loadWithMockElectron("../tray");

  const enMenu = buildMenuTemplate({ locale: "fr-FR", appName: "Nowen Note", isDev: false });
  const zhMenu = buildMenuTemplate({ locale: "zh-CN", appName: "Nowen Note", isDev: false });

  assert.ok(enMenu.some((item) => String(item.label).includes("File")));
  assert.ok(enMenu.some((item) => String(item.label).includes("Edit")));
  assert.ok(zhMenu.some((item) => String(item.label).includes("文件")));
  assert.ok(zhMenu.some((item) => String(item.label).includes("编辑")));

  const enTray = buildTrayMenuTemplate({ locale: "fr-FR", mode: "full" });
  const zhTray = buildTrayMenuTemplate({ locale: "zh-CN", mode: "full" });

  assert.equal(enTray[0].label, "Show Window");
  assert.equal(enTray[1].label, "New Note");
  assert.equal(enTray[enTray.length - 1].label, "Quit");

  assert.equal(zhTray[0].label, "显示主窗口");
  assert.equal(zhTray[1].label, "新建笔记");
  assert.equal(zhTray[zhTray.length - 1].label, "退出");
});

function stripLabels(items) {
  return items.map(({ label, click, submenu, ...item }) => ({
    ...item, hasClick: typeof click === "function",
    ...(submenu ? { submenu: stripLabels(submenu) } : {}),
  }));
}

test("native desktop menu preserves commands, role, IDs, accelerators and lite mode in every locale on macOS and Windows", () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  try {
    for (const os of ["darwin", "win32", "linux"]) {
      Object.defineProperty(process, "platform", { configurable: true, value: os });
      const { buildMenuTemplate } = loadWithMockElectron("../menu");
      const cases = [
        ["zh-CN", "文件", "新建笔记", "更换服务器…", "切换到本地模式", "标题 1"],
        ["zh_HK.UTF-8", "檔案", "新增筆記", "更換伺服器…", "切換至本機模式", "標題 1"],
        ["en", "File", "New Note", "Change Server…", "Switch to Local Mode", "Heading 1"],
        ["ja-JP", "ファイル", "新規ノート", "サーバーを変更…", "ローカルモードに切り替え", "見出し 1"],
        ["ko_KR.UTF-8", "파일", "새 노트", "서버 변경…", "로컬 모드로 전환", "제목 1"],
      ];
      for (const mode of ["full", "lite"]) {
        for (const liteOnly of [false, true]) {
          const options = { appName: "Nowen Note", isDev: true, mode, liteOnly };
          const structure = stripLabels(buildMenuTemplate({ ...options, locale: "en" }));
          for (const [locale, file, note, change, switchLocal, heading] of cases) {
            const template = buildMenuTemplate({ ...options, locale });
            assert.deepEqual(stripLabels(template), structure, locale + " " + os);
            const fileMenu = template[os === "darwin" ? 1 : 0];
            assert.equal(fileMenu.label.replace(/\(&[A-Z]\)$/, "").replace("&", ""), file);
            assert.equal(fileMenu.submenu[0].label, note);
            const menuItems = template.flatMap(item => item.submenu ?? []);
            assert.equal(menuItems.find(item => item.id === "fmt:h1").label, heading);
            if (mode === "lite") {
              const modeItems = menuItems.find(item => Array.isArray(item.submenu) && item.submenu.length > 0).submenu;
              assert.equal(modeItems[0].label, change);
              assert.equal(modeItems.length, liteOnly ? 1 : 2);
              if (!liteOnly) assert.equal(modeItems[1].label, switchLocal);
            }
          }
        }
      }
    }
  } finally {
    Object.defineProperty(process, "platform", platform);
    delete require.cache[require.resolve("../menu")];
  }
});

test("native tray, popup titles and attachment chooser localize without invoking actual native actions", async () => {
  const { nativeLabels } = require("../native-labels");
  const { buildTrayMenuTemplate } = loadWithMockElectron("../tray");
  const { chooseApplication } = require("../attachment-open");
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  const examples = [
    ["zh-CN", "显示主窗口", "快速笔记", "打开"],
    ["zh-HK", "顯示主視窗", "快速筆記", "開啟"],
    ["en", "Show Window", "Quick Note", "Open"],
    ["ja", "メインウインドウを表示", "クイックノート", "開く"],
    ["ko", "기본 창 표시", "빠른 노트", "열기"],
  ];
  try {
    Object.defineProperty(process, "platform", { configurable: true, value: "darwin" });
    for (const [locale, show, quick, open] of examples) {
      const copy = nativeLabels(locale);
      const template = buildTrayMenuTemplate({ locale, showModeInTray: true, mode: "lite", quickNoteEnabled: true });
      assert.equal(template[0].label, show);
      assert.equal(template[1].label, copy.newQuickNote);
      assert.equal(copy.quickNote, quick);
      assert.deepEqual(Object.keys(copy), Object.keys(nativeLabels("en")));
      let dialog;
      const chosen = await chooseApplication("/tmp/原件.pdf", async options => {
        dialog = options;
        return { canceled: true, filePaths: [] };
      }, locale);
      assert.equal(chosen, false);
      assert.equal(dialog.buttonLabel, open);
      assert.equal(dialog.message, "原件.pdf");
      assert.equal(dialog.title, copy.chooserTitle);
    }
  } finally {
    Object.defineProperty(process, "platform", platform);
  }
});

test("独立文件冷启动可恢复上次界面语言，无效缓存交给系统语言处理", t => {
  const fs = require("node:fs");
  const path = require("node:path");
  const { readDesktopLanguage, rememberDesktopLanguage } = require("../locale");
  const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "nowen-lang-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.equal(readDesktopLanguage(root), null);
  for (const locale of ["zh-CN", "zh-TW", "en", "ja", "ko"]) {
    rememberDesktopLanguage(root, locale);
    assert.equal(readDesktopLanguage(root), locale);
  }
  fs.writeFileSync(path.join(root, "ui-language"), "bad", "utf8");
  assert.equal(readDesktopLanguage(root), null);
});
