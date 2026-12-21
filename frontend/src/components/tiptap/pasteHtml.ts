import { rescuePastedImages, type RescueStats } from "@/lib/pastedImages";

const NOTE_WIKI_LINK_RE = /\[\[note:([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})(?:#blk:([a-zA-Z0-9_-]+))?(?:\|((?:\\\]|[^\]])*))?\]\]/g;

export function parsePastedWikiNoteLinks(text: string, fallbackTitle: string): HTMLDivElement | null {
  NOTE_WIKI_LINK_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  let lastIndex = 0;
  let found = false;
  const wrapper = document.createElement("div");

  while ((match = NOTE_WIKI_LINK_RE.exec(text)) !== null) {
    found = true;
    if (match.index > lastIndex) {
      wrapper.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
    }

    const [, noteId, blockId, rawTitle] = match;
    const title = (rawTitle || fallbackTitle).replace(/\\]/g, "]");
    const anchor = document.createElement("a");
    anchor.setAttribute("href", blockId ? `note:${noteId}#blk:${blockId}` : `note:${noteId}`);
    anchor.setAttribute("rel", `noopener noreferrer nofollow nowen-title-${rawTitle ? "alias" : "auto"}`);
    anchor.textContent = title || fallbackTitle;
    wrapper.appendChild(anchor);
    lastIndex = match.index + match[0].length;
  }

  if (!found) return null;
  if (lastIndex < text.length) {
    wrapper.appendChild(document.createTextNode(text.slice(lastIndex)));
  }
  return wrapper;
}


// ---------------------------------------------------------------------------
// 粘贴 HTML 归一化：把"伪多行段落"拆成真正的多个 <p>
// ---------------------------------------------------------------------------
// 很多来源（微信/QQ/钉钉/飞书网页复制、Word、部分浏览器富文本）在 clipboard
// 的 text/html 里会把多行文本序列化成：
//     <p>行1<br>行2<br>行3</p>          ← 同一段落内多个 <br>
//     <div>行1</div><div>行2</div>       ← 多个 <div> 当段落
// 这种结构粘到 Tiptap 后 ProseMirror 会解析成**一个 paragraph 节点里多个
// hardBreak**，视觉上是多行，但块级操作（toggleHeading / setParagraph /
// blockquote）会把**整段**转换，就出现"只选一行却整段变标题"的 bug。
//
// 这里在粘贴进入 PM DOMParser 之前，把顶层的 <br> 拆成段落边界、把 <div>
// 统一升级为 <p>，让 PM 看到的是真正的多段落结构。
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// isWordLikeHtml：判断剪贴板 HTML 是否来自 Microsoft Word / WPS / Outlook
// ---------------------------------------------------------------------------
// Office 系产品在写剪贴板 HTML 时有非常稳定的"指纹"：
//   - <html xmlns:o="urn:schemas-microsoft-com:office:office"> 等 Office 命名空间
//   - CSS class 带 Mso 前缀（MsoNormal、MsoListParagraph 等）
//   - 专有标签：<o:p>、<v:shape>、<v:imagedata>
//   - 注释 "ProgId" 指示 MS Office HTML
//   - <img src="file:///..."> 指向 Word 临时目录的本地图片（复制到其他程序后不可访问）
//
// 识别这些来源是为了在图片丢失时给出**更有针对性**的提示，告诉用户
// "Word 粘贴带不过来图片，请改用导入 Word 文档"。
// ---------------------------------------------------------------------------
export function isWordLikeHtml(html: string): boolean {
  if (!html) return false;
  const head = html.slice(0, 4096); // 指纹基本都在头部，避免扫全量大块
  return (
    /xmlns:o="urn:schemas-microsoft-com:office/i.test(head) ||
    /xmlns:w="urn:schemas-microsoft-com:office:word/i.test(head) ||
    /<meta[^>]+content=["']?[^"']*Microsoft[^"']*Word/i.test(head) ||
    /ProgId["']?\s*=?\s*["']?Word\.Document/i.test(head) ||
    /class=["'][^"']*Mso[A-Z]/i.test(html) ||
    /<o:p[\s>/]/i.test(html) ||
    /<v:imagedata\b/i.test(html) ||
    /<v:shape\b/i.test(html)
  );
}

// ---------------------------------------------------------------------------
// extractImagesFromRtf：从 Word/WPS 粘贴的 RTF 里提取内联图片。
//
// 背景：Word 全选复制时，text/html 里的 <img> src 通常是 "file:///C:/Users/
// .../clip_image001.png" 等本地路径（浏览器出于安全限制无法加载），而真正
// 的图像二进制放在同时携带的 text/rtf 中，以 \pngblip 或 \jpegblip 开头、
// 后跟一大段十六进制字符、以 `}` 结束。腾讯文档 / Google Docs 粘贴能保留
// 图片就是因为它们解析了 RTF 通道。
//
// 返回顺序的 data URL 数组，与 HTML 里 <img> 出现顺序一一对应。
// ---------------------------------------------------------------------------
function hexToBase64(hex: string): string {
  // hex 字符串转 Uint8Array 再转 base64。采用分块 String.fromCharCode
  // 避免一次性 apply 超大数组栈溢出。
  const clean = hex.replace(/[^0-9a-fA-F]/g, "");
  const len = Math.floor(clean.length / 2);
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = parseInt(clean.substr(i * 2, 2), 16);
  }
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(
      null,
      Array.from(bytes.subarray(i, i + CHUNK))
    );
  }
  return btoa(binary);
}

export function extractImagesFromRtf(rtf: string): string[] {
  const result: string[] = [];
  if (!rtf || rtf.length === 0) return result;
  // 以 \pict 块为单位扫描（Word 每张图都包在 {\pict ... } 里）。
  // 正则说明：
  //   \{\\\*?\\?pict      匹配 "{\pict" 或 "{\*\pict"（兼容部分写法）
  //   [\s\S]*?            非贪婪匹配块内内容
  //   (\\pngblip|\\jpegblip)   图片格式标识
  //   ([\s\S]*?)          捕获十六进制（含空白和换行）
  //   \}                  块结束
  // 用简化版：直接定位 \pngblip / \jpegblip，然后往后读十六进制直到遇到
  // 非 hex（通常是 `}` 或控制字）。这样对嵌套 {} 容忍度更高。
  const re = /\\(pngblip|jpegblip)[^}]*?([0-9a-fA-F\s]{32,})/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(rtf)) !== null) {
    const format = m[1] === "pngblip" ? "png" : "jpeg";
    const hex = m[2];
    try {
      const b64 = hexToBase64(hex);
      if (b64.length > 0) {
        result.push(`data:image/${format};base64,${b64}`);
      }
    } catch {
      /* 单张图损坏不影响其他 */
    }
  }
  return result;
}

export function normalizePastedHtmlForBlocks(html: string): { html: string; imageStats: RescueStats; isWordSource: boolean } {
  const empty: RescueStats = { total: 0, rescued: 0, failed: 0 };
  if (!html) return { html, imageStats: empty, isWordSource: false };
  const isWordSource = isWordLikeHtml(html);
  try {
    const doc = new DOMParser().parseFromString(`<div id="__root">${html}</div>`, "text/html");
    const root = doc.getElementById("__root");
    if (!root) return { html, imageStats: empty, isWordSource };

    // 0) 先抢救图片：把 Discuz / 懒加载站点中藏在 file/zoomfile/data-src
    //    等属性里的"真正图片地址"提升到 src，并补全相对路径，
    //    避免后续 PM DOMParser 把"src 是占位 / 空 / 相对路径"的 <img> 节点丢掉。
    const imageStats = rescuePastedImages(root);

    // 1) 顶层 <div> 直接替换为 <p>（保留内部内联内容）
    //    注意只处理"直接子节点层"，不递归改动引用/表格内的 <div>。
    Array.from(root.children).forEach((child) => {
      if (child.tagName === "DIV") {
        const p = doc.createElement("p");
        while (child.firstChild) p.appendChild(child.firstChild);
        child.replaceWith(p);
      }
    });

    // 2) 递归遍历 block 元素内部：<p>/<h1..h6>/<li>/<blockquote> 里若出现顶层 <br>，
    //    就按 <br> 切成多个同类型的兄弟节点（对 <p> 最常见，对标题也适用）。
    const splitByTopLevelBr = (el: Element) => {
      const brs = Array.from(el.children).filter((c) => c.tagName === "BR");
      if (brs.length === 0) return;
      const parent = el.parentNode;
      if (!parent) return;
      // 收集每一段内容（按 <br> 切分的内联片段）
      const groups: Node[][] = [[]];
      Array.from(el.childNodes).forEach((n) => {
        if (n.nodeType === 1 && (n as Element).tagName === "BR") {
          groups.push([]);
        } else {
          groups[groups.length - 1].push(n);
        }
      });
      // 丢掉完全空白的首/尾段，中间空段保留为空段落（符合用户视觉预期）
      while (groups.length && isWhitespaceGroup(groups[0])) groups.shift();
      while (groups.length && isWhitespaceGroup(groups[groups.length - 1])) groups.pop();
      if (groups.length <= 1) return; // 没有实际切分效果
      const frag = doc.createDocumentFragment();
      groups.forEach((nodes) => {
        const clone = doc.createElement(el.tagName.toLowerCase());
        // 拷贝属性（保留 class/style 等）
        Array.from(el.attributes).forEach((a) => clone.setAttribute(a.name, a.value));
        nodes.forEach((n) => clone.appendChild(n));
        frag.appendChild(clone);
      });
      parent.replaceChild(frag, el);
    };

    const isWhitespaceGroup = (nodes: Node[]) =>
      nodes.every((n) => n.nodeType === 3 && !(n.nodeValue || "").trim());

    // 只拆顶层 block：<p> <h1..h6>，避免破坏列表/表格/代码块内部结构
    const topBlocks = Array.from(root.querySelectorAll(":scope > p, :scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > h6"));
    topBlocks.forEach(splitByTopLevelBr);

    return { html: root.innerHTML, imageStats, isWordSource };
  } catch (e) {
    // 异常时不阻塞粘贴流程，返回原 HTML
    if (typeof console !== "undefined") console.warn("[normalizePastedHtmlForBlocks] failed:", e);
    return { html, imageStats: empty, isWordSource };
  }
}


/**
 * 检测粘贴的多行纯文本是否看起来像代码/命令，而非中文自然语言段落。
 *
 * 策略：计算"中文字符密度"——如果文本中中文字符占比较高，说明是自然语言文本，
 * 不应自动包成 codeBlock。同时检测一些代码特征（缩进、大括号、分号结尾等）。
 *
 * 用例对比：
 *   - 代码：`const x = 1;\nif (x) {\n  return;\n}`       → true（无中文，有代码特征）
 *   - 运维文档：`#查看raid信息\nyum install megacli -y\n通过命令...` → false（中文占比高）
 *   - shell 命令：`ls -la\ncd /tmp\nmkdir test`           → true（无中文，命令格式）
 */
export function looksLikeCode(text: string): boolean {
  // 统计中文字符数量（CJK统一汉字 + 扩展）
  const cjkChars = text.match(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g);
  const cjkCount = cjkChars ? cjkChars.length : 0;
  // 统计非空白可见字符总数
  const visibleChars = text.replace(/\s/g, "").length;
  if (visibleChars === 0) return false;

  const cjkRatio = cjkCount / visibleChars;

  // 如果中文字符占比 > 20%，大概率是自然语言文本而非代码
  if (cjkRatio > 0.2) return false;

  // 如果中文字符占比 > 8% 且没有明显的代码特征，也不当做代码
  if (cjkRatio > 0.08) {
    const lines = text.split("\n");
    let codeSignals = 0;
    for (const line of lines) {
      const trimmed = line.trimEnd();
      // 缩进（至少2空格或tab开头）
      if (/^(\s{2,}|\t)/.test(line) && trimmed.length > 0) codeSignals++;
      // 行尾分号、大括号
      if (/[;{}]\s*$/.test(trimmed)) codeSignals++;
      // 赋值语句
      if (/[=!<>]=|=>|->/.test(trimmed)) codeSignals++;
      // 函数调用 xxx(...)
      if (/\w+\(.*\)\s*[;{]?\s*$/.test(trimmed)) codeSignals++;
    }
    // 如果代码特征不够多，不当做代码
    if (codeSignals < lines.length * 0.3) return false;
  }

  return true;
}

/**
 * 检测粘贴的文本是否包含 Markdown 格式标记
 * 通过匹配多种 Markdown 语法特征来判断
 */
export function looksLikeMarkdown(text: string): boolean {
  // 短路：图片 / 链接 Markdown 语法在自然文本里几乎不会自然出现，一旦
  // 命中立刻判定为 Markdown。这是为了配合 AI 写作助手的"格式化"路径：
  // 若用户只选了一段含链接的短文本，AI 输出依然可能是单段，按下方累计
  // 评分仅 1~2 分（链接 +1、粗体 +1）拿不到 3 分阈值，就会被当纯文本
  // 插入 → 链接 URL 被吞掉。这条短路把这种情况兜住。
  if (/!\[[^\]]*\]\([^)\s]+(?:\s+"[^"]*")?\)/.test(text)) return true;  // 图片 ![](url)
  if (/(?<!!)\[[^\]]+\]\([^)\s]+(?:\s+"[^"]*")?\)/.test(text)) return true;  // 链接 [](url)

  const lines = text.split("\n");
  let score = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    // 标题：# ## ###
    if (/^#{1,6}\s+.+/.test(trimmed)) score += 2;
    // 代码块开始/结束：``` 或 ~~~
    else if (/^(`{3,}|~{3,})/.test(trimmed)) score += 2;
    // 表格行：| xxx | xxx |
    else if (/^\|.+\|$/.test(trimmed)) score += 2;
    // 表格分隔行：|---|---|
    else if (/^\|[\s:]*-{2,}[\s:]*\|/.test(trimmed)) score += 3;
    // 无序列表：- xxx 或 * xxx（排除分隔线）
    else if (/^[-*+]\s+(?!\[[ xX]\])/.test(trimmed) && !/^[-*_]{3,}$/.test(trimmed)) score += 1;
    // 有序列表：1. xxx
    else if (/^\d+\.\s+/.test(trimmed)) score += 1;
    // 引用块：> xxx
    else if (/^>\s+/.test(trimmed)) score += 1;
    // 粗体：**xxx**
    else if (/\*\*.+?\*\*/.test(trimmed)) score += 1;
    // 行内代码：`xxx`
    else if (/`.+?`/.test(trimmed)) score += 0.5;
    // 链接：[xxx](url)
    else if (/\[.+?\]\(.+?\)/.test(trimmed)) score += 1;
    // 任务列表：- [x] 或 - [ ]
    else if (/^[-*]\s+\[[ xX]\]\s+/.test(trimmed)) score += 2;
    // 水平线：--- *** ___
    else if (/^(---|\*\*\*|___)$/.test(trimmed)) score += 1;
  }

  // 得分阈值：至少需要 3 分才认为是 Markdown 内容
  // 单独的一行粗体或行内代码不应触发转换
  return score >= 3;
}
