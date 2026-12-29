import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { loadDocumentCopy, type DocumentBridge } from "./documentEditor";
import type { OfficeKind, openOffice } from "./localOffice";

interface BinaryFile {
  kind: OfficeKind | "pdf";
  name: string;
  locale: string;
  bytes: ArrayBuffer;
}

export interface BinaryBridge extends Pick<DocumentBridge, "onChanged" | "onLanguage" | "dirty"> {
  read(): Promise<BinaryFile>;
  openWith(): Promise<boolean | null>;
  copy(bytes: ArrayBuffer | null): ReturnType<DocumentBridge["copy"]>;
  importNote(bytes: ArrayBuffer | null): ReturnType<DocumentBridge["importNote"]>;
}

export async function mountBinaryDocument(bridge: BinaryBridge, file: BinaryFile) {
  let language = await loadDocumentCopy(file.locale);
  type Message = keyof typeof language.local;
  let status: Message | null = "loading";
  const { kind, name } = file;
  const pdf = kind === "pdf", slides = kind === "pptx", excel = kind === "xlsx";
  let office: Awaited<ReturnType<typeof openOffice>> | undefined;
  let reader: PDFDocumentProxy | undefined;
  let task: RenderTask | undefined;
  let index = 0, total = 0, zoom = 100, rendering = 0, version = 0, saved = 0;
  let editing = false, busy = false, failed = false;
  document.body.className = "binary";
  document.body.innerHTML = `
    <header>
      <strong></strong><span id="state"></span>
      <button id="open-with"></button><button id="import"></button><button id="save"></button>
    </header>
    <aside hidden role="alert"></aside>
    <nav hidden>
      <select hidden></select>
      <button id="prev">‹</button><span id="page"></span><button id="next">›</button>
      <button id="minus">−</button><span id="zoom"></span><button id="plus">+</button>
      <button id="edit"></button><button id="present"></button>
    </nav>
    <main></main>
    <footer><span role="status"></span><span id="format"></span></footer>`;
  const element = (id: string) => document.getElementById(id)!;
  const button = (id: string) => element(id) as HTMLButtonElement;
  const main = document.querySelector("main")!;
  const nav = document.querySelector("nav")!;
  const warning = document.querySelector("aside")!;
  const sheets = document.querySelector("select")!;
  const title = document.querySelector("strong")!;
  title.textContent = title.title = name;
  element("format").textContent = kind.toUpperCase();

  function labels() {
    const { local, editor, locale } = language;
    const dirty = version !== saved;
    document.documentElement.lang = locale;
    document.title = (dirty ? "• " : "") + name + " — Nowen Note";
    element("state").textContent = dirty ? local.unsaved : pdf ? local.viewOnly : local.local;
    button("open-with").textContent = local.openWith;
    button("open-with").title = local.original;
    button("save").textContent = local.saveAs;
    button("import").textContent = local.importNote;
    button("import").title = local.importFile;
    button("save").disabled = button("import").disabled = busy || !total;
    warning.textContent = local.warning;
    button("prev").title = editor.previous;
    button("next").title = editor.next;
    button("prev").disabled = index === 0;
    button("next").disabled = index >= total - 1;
    element("page").textContent = (index + 1) + " / " + total;
    element("zoom").textContent = zoom + "%";
    button("minus").title = local.zoomOut;
    button("plus").title = local.zoomIn;
    button("minus").disabled = zoom <= 50;
    button("plus").disabled = zoom >= 250;
    button("edit").hidden = pdf;
    button("edit").textContent = excel ? local.editCells : local.editText;
    button("edit").setAttribute("aria-pressed", String(editing));
    button("present").hidden = !slides;
    button("present").textContent = document.fullscreenElement ? local.exitShow : local.present;
    nav.hidden = !total;
    button("prev").hidden = button("next").hidden = element("page").hidden = total <= 1;
    document.querySelector('[role="status"]')!.textContent = status ? local[status] :
      excel ? local.sheetHint : pdf ? local.viewOnly : local.limited;
    if (failed) main.textContent = local.cannotPreview;
  }
  function change() {
    if (version === saved) bridge.dirty(true);
    version++;
    status = null;
    labels();
  }
  function edit(enabled: boolean) {
    editing = enabled;
    for (const run of main.querySelectorAll<HTMLElement>(".office-text")) {
      run.contentEditable = enabled ? "plaintext-only" : "false";
    }
    labels();
  }
  async function render() {
    const request = ++rendering;
    task?.cancel();
    failed = false;
    main.replaceChildren();
    main.scrollTop = main.scrollLeft = 0;
    labels();
    if (office) {
      const page = office.pages[index];
      if (page.sheet) sheets.value = page.sheet;
      const surface = page.render();
      surface.style.zoom = String(zoom / 100);
      main.append(surface);
      edit(editing);
    } else if (reader) {
      try {
        const page = await reader.getPage(index + 1);
        if (request !== rendering) return;
        const unit = page.getViewport({ scale: 1 });
        const scale = Math.min(2, Math.max(1, main.clientWidth - 40) / unit.width) * zoom / 100;
        const ratio = Math.min(devicePixelRatio * scale, 6000 / Math.max(unit.width, unit.height),
          Math.sqrt(12000000 / (unit.width * unit.height)));
        const viewport = page.getViewport({ scale: ratio });
        const canvas = document.createElement("canvas");
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        canvas.style.width = Math.min(8000, unit.width * scale) + "px";
        main.append(canvas);
        task = page.render({ canvasContext: canvas.getContext("2d")!, viewport });
        await task.promise;
      } catch {
        if (request === rendering) { failed = true; labels(); }
      }
    }
  }
  function move(step: number) {
    if (index + step < 0 || index + step >= total) return;
    index += step;
    void render();
  }
  function resize(step: number) {
    zoom += step;
    if (pdf) void render();
    else {
      (main.firstElementChild as HTMLElement).style.zoom = String(zoom / 100);
      labels();
    }
  }
  async function send(action: "copy" | "import") {
    if (busy || !total) return;
    busy = true;
    const atStart = version;
    status = action === "import" ? "importing" : null;
    labels();
    try {
      const data = office ? await office.exportCopy() : null;
      if (action === "copy") {
        const result = await bridge.copy(data);
        if (result) {
          saved = atStart;
          bridge.dirty(version !== saved);
          status = "copied";
        } else if (result === false) status = "copyFailed";
      } else {
        const result = await bridge.importNote(data);
        status = result === "imported" ? "fileImported" : result;
      }
    } catch { status = action === "import" ? "failed" : "error"; }
    finally { busy = false; labels(); }
  }
  button("open-with").onclick = async () => {
    const opened = await bridge.openWith().catch(() => false);
    if (opened === false) { status = "readFailed"; labels(); }
  };
  button("save").onclick = () => void send("copy");
  button("import").onclick = () => void send("import");
  button("edit").onclick = () => edit(!editing);
  button("prev").onclick = () => move(-1);
  button("next").onclick = () => move(1);
  button("minus").onclick = () => resize(-25);
  button("plus").onclick = () => resize(25);
  sheets.onchange = () => { index = Number(sheets.selectedOptions[0].dataset.index); void render(); };
  button("present").onclick = async () => {
    if (document.fullscreenElement) await document.exitFullscreen();
    else {
      edit(false);
      resize(100 - zoom);
      await document.body.requestFullscreen();
    }
  };
  document.onfullscreenchange = labels;
  main.onclick = () => { if (document.fullscreenElement && slides) move(1); };
  document.onkeydown = e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void send("copy");
    } else if (!editing && e.target !== sheets && !e.isComposing) {
      if (total < 2) return;
      const forward = ["ArrowRight", "PageDown"].includes(e.key) || (document.fullscreenElement && e.key === " ");
      const backward = ["ArrowLeft", "PageUp"].includes(e.key);
      if (forward || backward) {
        e.preventDefault();
        move(forward ? 1 : -1);
      }
    }
  };
  bridge.onChanged(changed => { warning.hidden = !changed; button("open-with").disabled = changed; });
  let revision = 0;
  bridge.onLanguage(async locale => {
    const id = ++revision;
    const next = await loadDocumentCopy(locale).catch(() => null);
    if (next && id === revision) { language = next; labels(); }
  });
  labels();
  try {
    if (kind === "pdf") {
      const [pdfjs, worker] = await Promise.all([
        import("pdfjs-dist/legacy/build/pdf.mjs"),
        import("pdfjs-dist/legacy/build/pdf.worker.mjs?url"),
      ]);
      pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
      reader = await pdfjs.getDocument({
        data: new Uint8Array(file.bytes), isEvalSupported: false, useSystemFonts: true,
      }).promise;
      total = reader.numPages;
    } else {
      const { openOffice } = await import("./localOffice");
      office = await openOffice(kind, file.bytes, change);
      total = office.pages.length;
      office.pages.forEach(({ sheet }, i) => {
        if (!sheet || sheet === office!.pages[i - 1]?.sheet) return;
        const option = new Option(sheet, sheet);
        option.dataset.index = String(i);
        sheets.add(option);
      });
      sheets.hidden = !excel;
    }
    status = null;
    await render();
  } catch {
    failed = true;
    status = "readFailed";
    labels();
  }
}
