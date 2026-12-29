"use strict";
const { normalizeLocale } = require("./locale");
const strings = {
  "zh-CN": {
    fileUnsaved: "文件有未保存的修改", keepEditing: "继续编辑", discardChanges: "放弃修改",
    copySuffix: "副本", saveCopy: "另存 UTF-8 副本",
    saveAs: "另存副本", openOriginal: "选择打开原文件的应用",
    fileOpenFailed: "无法打开文件。请选择有效的本地文件，不支持符号链接。 MD/TXT ≤ 10 MB · XLSX ≤ 20 MB · DOCX/PPTX ≤ 50 MB · PDF ≤ 100 MB",
    quickNote: "快速笔记", newNote: "新建笔记", searchNotes: "搜索笔记", desktopTasks: "桌面待办",
    chooserTitle: "选择打开附件副本的应用", open: "打开", applications: "应用程序",
    changeServer: "更换服务器…", switchToFull: "切换到本地模式", switchToLite: "切换到轻量模式…",
    showMain: "显示主窗口", newQuickNote: "新建快速笔记", mode: "当前模式：",
    liteOnly: "轻量发行版", lite: "轻量（远端）", local: "本地", quit: "退出",
  },
  "zh-TW": {
    fileUnsaved: "檔案有尚未儲存的變更", keepEditing: "繼續編輯", discardChanges: "放棄變更",
    copySuffix: "副本", saveCopy: "另存 UTF-8 副本",
    saveAs: "另存副本", openOriginal: "選擇開啟原始檔案的應用程式",
    fileOpenFailed: "無法開啟檔案。請選擇有效的本機檔案，不支援符號連結。 MD/TXT ≤ 10 MB · XLSX ≤ 20 MB · DOCX/PPTX ≤ 50 MB · PDF ≤ 100 MB",
    quickNote: "快速筆記", newNote: "新增筆記", searchNotes: "搜尋筆記", desktopTasks: "桌面待辦",
    chooserTitle: "選擇開啟附件副本的應用程式", open: "開啟", applications: "應用程式",
    changeServer: "更換伺服器…", switchToFull: "切換至本機模式", switchToLite: "切換至輕量模式…",
    showMain: "顯示主視窗", newQuickNote: "新增快速筆記", mode: "目前模式：",
    liteOnly: "輕量發行版", lite: "輕量（遠端）", local: "本機", quit: "結束",
  },
  en: {
    fileUnsaved: "This file has unsaved changes", keepEditing: "Keep editing", discardChanges: "Discard changes",
    copySuffix: "copy", saveCopy: "Save UTF-8 copy",
    saveAs: "Save a copy", openOriginal: "Choose an app to open the original",
    fileOpenFailed: "Choose a valid local file. Symbolic links are unsupported. MD/TXT ≤ 10 MB · XLSX ≤ 20 MB · DOCX/PPTX ≤ 50 MB · PDF ≤ 100 MB",
    quickNote: "Quick Note", newNote: "New Note", searchNotes: "Search Notes", desktopTasks: "Desktop tasks",
    chooserTitle: "Choose an application to open a copy", open: "Open", applications: "Applications",
    changeServer: "Change Server…", switchToFull: "Switch to Local Mode", switchToLite: "Switch to Lite Mode…",
    showMain: "Show Window", newQuickNote: "New Quick Note", mode: "Mode: ",
    liteOnly: "Lite Edition", lite: "Lite (Remote)", local: "Local", quit: "Quit",
  },
  ja: {
    fileUnsaved: "ファイルに未保存の変更があります", keepEditing: "編集を続ける", discardChanges: "変更を破棄",
    copySuffix: "コピー", saveCopy: "UTF-8 でコピーを保存",
    saveAs: "コピーを保存", openOriginal: "元のファイルを開くアプリを選択",
    fileOpenFailed: "有効なローカルファイルを選択してください。シンボリックリンクは使用できません。 MD/TXT ≤ 10 MB · XLSX ≤ 20 MB · DOCX/PPTX ≤ 50 MB · PDF ≤ 100 MB",
    quickNote: "クイックノート", newNote: "新規ノート", searchNotes: "ノートを検索", desktopTasks: "デスクトップタスク",
    chooserTitle: "添付ファイルのコピーを開くアプリケーションを選択", open: "開く", applications: "アプリケーション",
    changeServer: "サーバーを変更…", switchToFull: "ローカルモードに切り替え", switchToLite: "ライトモードに切り替え…",
    showMain: "メインウインドウを表示", newQuickNote: "新規クイックノート", mode: "モード：",
    liteOnly: "ライト版", lite: "ライト（リモート）", local: "ローカル", quit: "終了",
  },
  ko: {
    fileUnsaved: "파일에 저장하지 않은 변경 사항이 있습니다", keepEditing: "계속 편집", discardChanges: "변경 사항 버리기",
    copySuffix: "사본", saveCopy: "UTF-8 사본 저장",
    saveAs: "사본 저장", openOriginal: "원본을 열 앱 선택",
    fileOpenFailed: "유효한 로컬 파일을 선택하세요. 심볼릭 링크는 지원되지 않습니다. MD/TXT ≤ 10 MB · XLSX ≤ 20 MB · DOCX/PPTX ≤ 50 MB · PDF ≤ 100 MB",
    quickNote: "빠른 노트", newNote: "새 노트", searchNotes: "노트 검색", desktopTasks: "데스크톱 할 일",
    chooserTitle: "첨부 파일 복사본을 열 애플리케이션 선택", open: "열기", applications: "애플리케이션",
    changeServer: "서버 변경…", switchToFull: "로컬 모드로 전환", switchToLite: "라이트 모드로 전환…",
    showMain: "기본 창 표시", newQuickNote: "새 빠른 노트", mode: "모드: ",
    liteOnly: "라이트 에디션", lite: "라이트(원격)", local: "로컬", quit: "종료",
  },
};

function nativeLabels(locale) {
  // Preserve booleans for existing internal callers passing the original Chinese flag.
  const resolved = typeof locale === "boolean" ? (locale ? "zh-CN" : "en") : normalizeLocale(locale) || "en";
  return strings[resolved] || strings.en;
}

module.exports = { nativeLabels };
