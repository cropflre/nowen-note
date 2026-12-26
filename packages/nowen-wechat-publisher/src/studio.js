import { applyTheme, buildArticle, exportArticle, themes } from "./article.js";
import { copyContent } from "./clipboard.js";

const icon = paths => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const copyIcon = icon('<rect x="8" y="8" width="13" height="13" rx="3"/><path d="M15 5V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h1"/>');
const pen = icon('<path d="m4 16-1 5 5-1L21 7l-4-4zM14 6l4 4"/>');
const tick = icon('<path d="m5 12 4 4L19 6"/>');
const hints = ["品牌靛蓝搭配暖金点缀", "沉静松绿，适合生活随笔", "黑白灰配色，适合深度阅读"];

function field(key, title, rows, placeholder) {
  return `<div class="nw-field"><label><span>${title}</span>
    <textarea data-field="${key}" rows="${rows}" placeholder="${placeholder}" spellcheck="false"></textarea></label>
    <button data-copy="${key}" aria-label="复制${title}">复制</button></div>`;
}

export function mountStudio(container, note, demo = false) {
  const root = document.createElement("div");
  root.className = "nw-pub";
  root.innerHTML = `
    <div class="nw-bar">
      <div class="nw-brand"><span>N</span><div><strong>弄文笔记 · 公众号排版</strong><small data-status></small></div></div>
      <div class="nw-actions">
        ${demo ? '<button data-source>更换文章</button>' : ""}
        <button data-edit aria-pressed="false">${pen}微调文字</button>
        <button data-export>${copyIcon}复制到公众号</button>
      </div>
    </div>
    <div class="nw-layout">
      <aside>
        <div class="nw-panel">
          <div class="nw-caption">排版配色主题</div>
          ${Object.entries(themes).map(([key, t], index) => `
            <button data-theme="${key}" aria-pressed="${index === 0}">
              <span class="nw-swatch" style="background:linear-gradient(135deg,${t.primary},${t.dark})"><i style="background:${t.accent}"></i></span>
              <span>${t.name}<small>${hints[index]}</small></span>${tick}
            </button>`).join("")}
        </div>
        <div class="nw-panel">
          <div class="nw-caption">预览与细节</div>
          <label class="nw-switch">显示配图提示<input type="checkbox" checked></label>
          <small data-pictures></small>
          <div class="nw-width">
            <button data-width="390" aria-pressed="true">手机 · 390px</button>
            <button data-width="640" aria-pressed="false">宽屏 · 640px</button>
          </div>
        </div>
        <div class="nw-panel">
          <div class="nw-caption">发布配套文案<small>单独复制</small></div>
          ${field("title", "文章标题", 2, "填写文章标题")}
          ${field("summary", "转发摘要", 3, "填写转发摘要")}
          <details><summary>自动回复文案</summary>${field("reply", "回复内容", 4, "输入关键词回复内容")}</details>
        </div>
      </aside>
      <div class="nw-stage">
        <div class="nw-paper">
          <div class="nw-phone"><span>‹</span>公众号预览<span>···</span></div>
          <div class="nw-page">
            <div class="nw-title"></div>
            <div class="nw-meta"><input aria-label="公众号名称（仅预览）" value="Nowen开源实验室" maxlength="32"> 今天</div>
            <div class="nw-article" spellcheck="false"></div>
          </div>
        </div>
        <small>在微信公众平台的正文编辑框按 Ctrl+V 或 ⌘V 粘贴，再检查配图与格式。</small>
      </div>
    </div>
    <div class="nw-toast" role="status" aria-live="polite" hidden></div>`;
  const $ = selector => root.querySelector(selector);
  const title = $('[data-field="title"]');
  const summary = $('[data-field="summary"]');
  const hint = $(".nw-switch input");
  const body = $(".nw-article");
  const edit = $("[data-edit]");
  const toast = $(".nw-toast");
  let timer, theme = "indigo", editing = false, article, pictures, unsupported;
  function notice(message) {
    toast.textContent = message;
    toast.hidden = false;
    clearTimeout(timer);
    timer = setTimeout(() => { toast.hidden = true; }, 3400);
  }
  function status() {
    $("[data-status]").textContent = editing ? "点击正文微调，关闭后不保存" :
      (unsupported ? `有 ${unsupported} 处特殊内容未导出，请核对` : "仅复制正文 · 不修改原笔记");
  }
  function setEditing(value) {
    editing = value;
    body.classList.toggle("nw-editing", value);
    // Only text runs are editable. Badges, image hints and the document structure stay intact.
    for (const el of article.querySelectorAll("p,li,pre,th,td,[data-role=headingText],[data-role=group],blockquote")) {
      if (el.querySelector("p,li,pre,section,table,blockquote") || el.matches("p:has(> [data-role=picture]:only-child)") && el.childNodes.length === 1) continue;
      el.contentEditable = value ? "plaintext-only" : "false";
    }
    for (const el of article.querySelectorAll('[data-role=picture],[data-role=badge]')) el.contentEditable = "false";
    edit.setAttribute("aria-pressed", String(value));
    edit.innerHTML = value ? tick + "完成微调" : pen + "微调文字";
    status();
  }
  function updateTitle() { $(".nw-title").textContent = title.value || "未填写标题"; }
  function updatePictures() { body.classList.toggle("nw-hide-pictures", !hint.checked); }
  function render(data) {
    ({ article, pictures, unsupported } = buildArticle(data));
    applyTheme(article, theme);
    body.replaceChildren(article);
    title.value = data.title;
    updateTitle();
    const intro = [...article.querySelectorAll("p:not([data-role=subheading])")]
      .filter(p => !p.querySelector('[data-role="picture"]') && !p.closest("li,table"))
      .map(p => p.textContent.trim()).filter(Boolean).join(" ");
    summary.value = data.summary || Array.from((intro || exportArticle(article).text).replace(/\s+/g, " ")).slice(0, 110).join("");
    $('[data-field="reply"]').value = data.reply || "";
    hint.disabled = pictures === 0;
    $("[data-pictures]").textContent = pictures ? `${pictures} 处配图仅作提示，复制后需手动补图` : "正文没有配图";
    updatePictures();
    setEditing(false);
  }

  title.oninput = updateTitle;
  hint.onchange = updatePictures;
  edit.onclick = () => setEditing(!editing);
  body.onclick = event => { if (event.target.closest("a")) event.preventDefault(); };
  body.ondrop = event => event.preventDefault();
  // Plaintext-only turns line breaks into literal newlines. Preserve them in the pasted HTML.
  body.addEventListener("focusout", event => {
    const el = event.target;
    if (!el.matches('[contenteditable="plaintext-only"]') || el.matches("pre")) return;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const changed = [];
    while (walker.nextNode()) if (walker.currentNode.data.includes("\n")) changed.push(walker.currentNode);
    for (const node of changed) {
      const parts = node.data.split("\n");
      node.replaceWith(...parts.flatMap((line, i) => i ? [document.createElement("br"), line] : [line]));
    }
  });
  for (const attribute of ["theme", "width"]) {
    const buttons = root.querySelectorAll(`[data-${attribute}]`);
    for (const button of buttons) button.onclick = () => {
      for (const other of buttons) other.setAttribute("aria-pressed", String(other === button));
      if (attribute === "theme") {
        theme = button.dataset.theme;
        applyTheme(article, theme);
      } else $(".nw-paper").style.maxWidth = button.dataset.width + "px";
    };
  }
  async function copy(payload, success) {
    if (!payload.text.trim()) return notice("内容为空，请先填写");
    try {
      await copyContent(payload);
      notice(success);
    } catch {
      notice("复制失败，请允许剪贴板访问或换用支持复制的浏览器");
    }
  }
  $("[data-export]").onclick = () => copy(exportArticle(article), pictures
    ? `正文已复制，请在公众号后台补上 ${pictures} 处配图` : "正文已复制，请粘贴到公众号后台");
  for (const button of root.querySelectorAll("[data-copy]")) button.onclick = () => {
    const input = button.parentElement.querySelector("textarea");
    copy({ text: input.value }, input.previousElementSibling.textContent + "已复制");
  };

  if (demo) {
    const dialog = document.createElement("dialog");
    dialog.innerHTML = `<form method="dialog">
      <strong>更换文章</strong><small>应用后会替换当前预览和微调内容。</small>
      <input aria-label="新标题" placeholder="文章标题" required>
      <textarea aria-label="Markdown 正文" rows="14" placeholder="粘贴 Markdown 或纯文本正文" required></textarea>
      <div class="nw-actions"><button type="button">取消</button><button data-export>应用排版</button></div></form>`;
    root.append(dialog);
    $("[data-source]").onclick = () => dialog.showModal();
    dialog.querySelector("button").onclick = () => dialog.close();
    dialog.querySelector("form").onsubmit = () => {
      render({ title: dialog.querySelector("input").value, content: dialog.querySelector("textarea").value, contentFormat: "markdown" });
    };
  }
  render(note);
  container.replaceChildren(root);
}
