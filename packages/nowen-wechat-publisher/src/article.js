import { marked } from "marked";
import { projectMarkdownForUser } from "../../../frontend/src/lib/markdownUserContent.ts";

export const themes = {
  indigo: { name: "弄文靛蓝", primary: "#4f46e5", dark: "#1e1b4b", accent: "#d97706", soft: "#f5f7ff", tint: "#e0e7ff" },
  pine: { name: "账本松绿", primary: "#0f766e", dark: "#134e4a", accent: "#b45309", soft: "#f0fdfa", tint: "#ccfbf1" },
  ink: { name: "克制极简黑", primary: "#18181b", dark: "#09090b", accent: "#71717a", soft: "#f4f4f5", tint: "#e4e4e7" },
};

const tags = new Map(Object.entries({
  doc: "section", paragraph: "p", bulletList: "ul", orderedList: "ol", listItem: "li",
  taskList: "ul", taskItem: "li", horizontalRule: "hr", hardBreak: "br", blockquote: "blockquote",
  codeBlock: "pre", table: "table", tableRow: "tr", tableCell: "td", tableHeader: "th",
  image: "img", inlineImage: "img", bold: "strong", italic: "em", underline: "u", strike: "s",
  code: "code", highlight: "mark", link: "a", superscript: "sup", subscript: "sub",
}));

function richNode(node) {
  if (node.type === "text") {
    let result = document.createTextNode(node.text);
    for (const mark of node.marks || []) {
      const tag = tags.get(mark.type);
      if (!tag) continue;
      const parent = document.createElement(tag);
      if (tag === "a") parent.setAttribute("href", mark.attrs?.href || "");
      parent.append(result);
      result = parent;
    }
    return result;
  }
  const tag = node.type === "heading" ? "h" + Math.max(1, Math.min(6, parseInt(node.attrs?.level, 10) || 2)) : tags.get(node.type);
  const result = document.createElement(tag || "div");
  if (tag === "img") result.alt = node.attrs?.alt || node.attrs?.title || "";
  if (node.type === "taskItem") result.append(node.attrs?.checked ? "☑ " : "☐ ");
  if (tag === "ol") result.start = Number(node.attrs?.start) || 1;
  for (const child of node.content || []) result.append(richNode(child));
  if (!tag && !result.hasChildNodes()) result.dataset.unsupported = "true";
  return result;
}

function sourceTree(note) {
  if (note.contentFormat === "tiptap-json") {
    const doc = JSON.parse(note.content);
    if (doc?.type !== "doc") throw new Error("Invalid document");
    return richNode(doc);
  }
  // Template content is inert. Never attach imported elements or their attributes to the live page.
  const template = document.createElement("template");
  template.innerHTML = note.contentFormat === "markdown"
    ? marked.parse(projectMarkdownForUser(note.content), { breaks: true }) : note.content;
  return template.content;
}

function webLink(value) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password && !url.pathname.startsWith("/api/")
      && !/token|signature|password|secret|auth/i.test(url.search)) return url.href;
  } catch { /* internal note links, fragments and relative attachment URLs stay plain */ }
  return "";
}

function element(tag, role = tag) {
  const el = document.createElement(tag);
  el.dataset.role = role;
  return el;
}

const allowed = new Set("p strong b i em u s del code mark sub sup pre br hr ol ul li blockquote table thead tbody tr th td a".split(" "));
const omit = new Set("script style noscript svg iframe object embed template head title form button select textarea audio video canvas math".split(" "));

export function buildArticle(note) {
  const source = sourceTree(note);
  const article = element("section", "body");
  let count = 0, pictures = 0, unsupported = 0;
  const first = source.firstElementChild;
  if (first?.localName === "h1" && first.textContent.trim() === note.title.trim()) first.remove();

  function append(parent, node) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (parent === article && node.data.trim()) {
        const paragraph = element("p");
        paragraph.textContent = node.data;
        parent.append(paragraph);
        return;
      }
      parent.append(node.data);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const tag = node.localName;
    if (omit.has(tag) || node.hidden || node.dataset?.unsupported) {
      if (node.dataset?.unsupported || ["audio", "video", "iframe", "canvas"].includes(tag)) unsupported++;
      return;
    }
    if (tag === "img") {
      const slot = element("span", "picture");
      slot.textContent = "配图 " + (++pictures) + " · " + (node.getAttribute("alt")?.trim() || "在公众号后台插入图片");
      parent.append(slot);
      return;
    }
    if (tag === "input") {
      if (node.type === "checkbox") parent.append(node.checked ? "☑ " : "☐ ");
      return;
    }
    let output;
    if (/^h[12]$/.test(tag)) {
      output = element("section", "heading");
      const badge = element("span", "badge");
      badge.textContent = String(++count).padStart(2, "0");
      const title = element("span", "headingText");
      output.append(badge, " ", title);
      parent.append(output);
      output = title;
    } else if (/^h[3-6]$/.test(tag)) {
      output = element("p", "subheading");
    } else if (tag === "a") {
      const href = webLink(node.getAttribute("href"));
      output = element(href ? "a" : "span");
      if (href) output.href = href;
    } else if (tag === "pre") {
      output = element("pre");
      output.textContent = node.textContent;
      parent.append(output);
      return;
    } else if (allowed.has(tag)) {
      output = element(tag);
      if (tag === "ol" && node.start > 1) output.start = node.start;
    } else if (["div", "section", "article", "figure", "figcaption"].includes(tag)) {
      output = element("section", "group");
    }
    for (const child of node.childNodes) append(output || parent, child);
    if (output && !output.parentNode) parent.append(output);
  }
  for (const child of source.childNodes) append(article, child);
  return { article, pictures, unsupported };
}

// Restyle the existing tree in place. Re-parsing the note would discard preview edits.
export function applyTheme(article, theme) {
  const { dark, primary, soft, accent, tint } = themes[theme];
  const cell = "padding:8px;border:1px solid #e2e8f0;text-align:left;vertical-align:top;";
  const bold = `font-weight:700;color:${dark}`;
  const styles = {
    body: "font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',sans-serif;font-size:15px;line-height:1.85;letter-spacing:.5px;color:#333;overflow-wrap:anywhere",
    p: "margin:0 0 16px;text-align:justify",
    group: "margin:0 0 12px",
    heading: `margin:28px 0 16px;padding-bottom:9px;border-bottom:1px solid #e2e8f0;font-size:17px;${bold}`,
    badge: `display:inline-block;padding:1px 7px;margin-right:5px;border-radius:4px;background:${primary};color:white;font-size:12px;vertical-align:middle`,
    subheading: `margin:22px 0 10px;padding-left:10px;border-left:3px solid ${accent};font-size:16px;${bold}`,
    strong: bold, b: bold, i: "font-style:italic", em: "font-style:italic",
    a: `color:${primary};text-decoration:underline`, mark: `background:${tint};color:${dark}`,
    blockquote: `margin:18px 0 22px;padding:14px 16px;background:${soft};border-left:4px solid ${primary};border-radius:0 8px 8px 0;color:${dark}`,
    code: `display:inline-block;padding:2px 5px;border-radius:4px;background:${soft};color:${primary};font-size:13px;font-family:monospace`,
    pre: `margin:16px 0;padding:14px;border-radius:9px;background:${dark};color:white;font:13px/1.7 monospace;white-space:pre-wrap`,
    ol: "margin:0 0 16px;padding-left:24px;list-style:decimal", ul: "margin:0 0 16px;padding-left:24px;list-style:disc",
    li: "margin:6px 0", table: "width:100%;margin:16px 0;border-collapse:collapse;table-layout:fixed;font-size:14px",
    th: cell + `background:${soft};${bold}`, td: cell,
    hr: `margin:26px auto;border:0;border-top:2px solid ${accent};width:38px`,
    picture: "display:block;margin:18px 0;padding:14px;border:1px dashed #cbd5e1;border-radius:10px;background:#fafafa;text-align:center;font-size:13px;color:#64748b",
  };
  for (const el of [article, ...article.querySelectorAll("[data-role]")]) {
    el.style.cssText = styles[el.dataset.role] || "";
    if (el.matches("blockquote > p:last-child, li > p:last-child, td > p:last-child, th > p:last-child")) el.style.margin = "0";
  }
}

export function exportArticle(article) {
  const copy = article.cloneNode(true);
  for (const picture of copy.querySelectorAll('[data-role="picture"]')) {
    const parent = picture.parentElement;
    picture.remove();
    if (parent.matches("p") && !parent.hasChildNodes()) parent.remove();
  }
  for (const el of [copy, ...copy.querySelectorAll("*")]) {
    for (const name of el.getAttributeNames()) {
      if (!["href", "style", "start"].includes(name)) el.removeAttribute(name);
    }
  }
  const html = copy.outerHTML;
  for (const br of copy.querySelectorAll("br")) br.replaceWith("\n");
  for (const block of copy.querySelectorAll("p,section,li,tr,pre,div")) block.append("\n");
  for (const cell of copy.querySelectorAll("th,td")) cell.append("\t");
  return { html, text: copy.textContent.trim() };
}
