// HTTP on a LAN may have no async Clipboard API. The copy event still permits both MIME types.
export async function copyContent({ text, html }) {
  if (!text.trim()) throw new Error("empty");
  try {
    if (!html) await navigator.clipboard.writeText(text);
    else await navigator.clipboard.write([new ClipboardItem({
      "text/html": new Blob([html], { type: "text/html" }),
      "text/plain": new Blob([text], { type: "text/plain" }),
    })]);
    return;
  } catch { /* denied or unavailable */ }

  let written = false;
  function write(event) {
    if (!event.clipboardData) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    event.clipboardData.setData("text/plain", text);
    if (html) event.clipboardData.setData("text/html", html);
    written = true;
  }
  window.addEventListener("copy", write, true);
  try {
    if (!document.execCommand("copy") || !written) throw new Error("denied");
  } finally {
    window.removeEventListener("copy", write, true);
  }
}
