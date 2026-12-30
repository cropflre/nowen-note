// The regular document is always scriptless. Store the original separately in an
// inert trailer so a note and its interactive version travel in one versioned write.
// Base64 is transport encoding, NOT access control. publicNoteContent strips it.
const MARKER = "<!--nowen-interactive-v1:";

export function hasInlineInteraction(doc: Document): boolean {
  return Array.from(doc.querySelectorAll("*")).some((el) => {
    if (el.localName === "script" && !el.hasAttribute("src") && el.textContent?.trim()) {
      return /^(?:|module|(?:text|application)\/(?:java|ecma)script)$/i.test(el.getAttribute("type")?.trim() || "");
    }
    return el.getAttributeNames().some((name) => /^on[a-z]+$/i.test(name));
  });
}

export function encodeHtmlLesson(source: string): string {
  const bytes = new TextEncoder().encode(source);
  const chunks: string[] = [];
  // A multiple of three avoids padding between chunks, even for large files.
  for (let i = 0; i < bytes.length; i += 24576) {
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 24576))));
  }
  return MARKER + chunks.join("") + "-->";
}

export function splitHtmlLesson(content: string) {
  const index = content.lastIndexOf(MARKER);
  if (index < 0 || !content.endsWith("-->")) return { page: content, payload: "" };
  const payload = content.slice(index + MARKER.length, -3);
  return { page: content.slice(0, index), payload };
}

export function decodeHtmlLesson(payload: string): string | null {
  if (!payload) return null;
  try {
    const binary = atob(payload);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}
