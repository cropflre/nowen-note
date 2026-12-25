import { Compartment } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { Awareness } from "y-protocols/awareness";
import type * as Y from "yjs";
import { isNoteSaving } from "@/lib/noteSaves";
import { hasUnsentText } from "@/lib/offlineQueue";
import { joinSharedMarkdownText } from "@/lib/sharedMarkdownText";
import { getYjsProvider } from "@/lib/yjsProvider";

/** 载入过和送出过的正文留几份，接上共享文档时用来分清哪些字服务器已经有了。 */
const REMEMBERED_TEXTS = 6;
const RETRY_MS = 300;

/**
 * 一个 Markdown 编辑器和它的共享文档。
 *
 * 打开笔记后先走普通保存，共享文档到了再原地接上：编辑器不重建，已经写下的字合进去，光标和撤销记录都在。
 * 接上以后正文只由共享文档送出；同一处修改不能两条路都走，否则服务器会收到两遍。
 */
export class SharedMarkdownEditor {
  private readonly compartment = new Compartment();
  /** 放进编辑器的扩展列表，接上以前是空的。 */
  readonly extension = this.compartment.of([]);
  private knownTexts: string[] = [];
  private shared = false;
  /** 有正文走了普通保存，手里的共享文档可能是在它送达之前取的。 */
  private outdated = false;

  readonly isShared = (): boolean => this.shared;

  /** 编辑器载入了这份正文。 */
  loaded(text: string): void {
    this.knownTexts = [text, ...this.knownTexts.filter((known) => known !== text)].slice(0, REMEMBERED_TEXTS);
  }

  /** 这份正文交给了普通保存。 */
  sent(text: string): void {
    this.outdated = true;
    this.loaded(text);
  }

  /** 尽快接上；返回的函数用来断开，编辑器回到普通保存。 */
  connect({ view, noteId, doc, awareness }: {
    view: EditorView;
    noteId: string;
    doc: Y.Doc;
    awareness?: Awareness | null;
  }): () => void {
    const text = doc.getText("content");
    const provider = getYjsProvider(doc);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopWaiting: (() => void) | undefined;

    const join = () => {
      stopWaiting?.();
      stopWaiting = undefined;
      const saving = isNoteSaving(noteId) || hasUnsentText(noteId);
      if (saving) this.outdated = true;
      if (saving || view.composing) {
        timer = setTimeout(join, RETRY_MS);
        return;
      }
      if (provider && this.outdated && view.state.doc.toString() !== text.toString()) {
        // 照旧的一份合，会把已经送过的字再写一遍；重新取一次再合。
        this.outdated = false;
        stopWaiting = provider.on("status", (status) => { if (status === "synced") join(); });
        if (provider.isSyncedOnce()) provider.requestResync();
        return;
      }
      this.shared = true;
      joinSharedMarkdownText({ view, compartment: this.compartment, text, awareness, knownTexts: this.knownTexts });
    };
    join();

    return () => {
      clearTimeout(timer);
      stopWaiting?.();
      if (!this.shared) return;
      this.shared = false;
      this.outdated = false;
      this.knownTexts = [view.state.doc.toString()];
      view.dispatch({ effects: this.compartment.reconfigure([]) });
    };
  }
}
