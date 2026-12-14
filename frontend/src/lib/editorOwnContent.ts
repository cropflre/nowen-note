/** 记住的历史正文条数；更早的回声按外部内容处理。 */
const REMEMBERED_CONTENTS = 8;

type NoteBody = { id: string; content: string; version: number };

/**
 * 记录一个编辑器对当前笔记写出过、父组件可能原样写回 `note.content` 的正文。
 *
 * 自动保存发出正文后，父组件会把它写回来；保存结果、置顶等请求也可能带回更早的版本。
 * 这时编辑器里可能已经有更新的输入，不能用写回的旧正文覆盖它、也不能取消它的保存。
 * 不是自己写出的正文一律视为外部修改，照常载入。
 */
export class EditorOwnContent {
  private noteId = "";
  private editor: object | null = null;
  private readonly contents = new Map<string, number>();
  private generation = 0;
  private confirmedGeneration = 0;
  private confirmedVersion = 0;
  private seenContent: string | null = null;

  /**
   * 记下即将写出的正文，返回本次保存代次。
   * 父组件写回前会规范化附件地址时，把两种形式都传进来。
   */
  emit(noteId: string, editor: object, ...contents: string[]): number {
    this.bind(noteId, editor);
    this.generation += 1;
    for (const content of contents) this.remember(content, this.generation);
    return this.generation;
  }

  /** 编辑器载入了 note 的正文。外部正文会取代此前写出的内容；自己的回声不算服务端确认。 */
  adopt(note: NoteBody, editor: object): void {
    this.bind(note.id, editor);
    if (!this.contents.has(note.content)) this.confirmedGeneration = this.generation;
    this.confirmedVersion = note.version;
  }

  /** 服务端确认了一次保存；content 是服务端实际存下的正文。 */
  acknowledge(ack: { noteId: string; version: number; content: string; saveGeneration: number }): void {
    if (ack.noteId !== this.noteId) return;
    this.remember(ack.content, Math.max(this.contents.get(ack.content) ?? 0, ack.saveGeneration));
    this.confirmedGeneration = Math.max(this.confirmedGeneration, ack.saveGeneration);
    this.confirmedVersion = ack.version;
  }

  /**
   * 调用方接手了待保存内容（恢复版本、解决冲突、手动同步）。
   * 此后只有编辑器当前内容算自己的，更早写出的正文再出现时按外部修改载入。
   */
  handOver(currentContent: string | null): void {
    this.contents.clear();
    if (currentContent !== null) this.remember(currentContent, this.generation);
    this.confirmedGeneration = this.generation;
  }

  /** 正文没变、只有版本号变化时（桌面端推送确认会改小版本号）跟随新版本号。 */
  observe(noteId: string, content: string, version: number): void {
    if (noteId === this.noteId && content === this.seenContent) this.confirmedVersion = version;
    this.seenContent = content;
  }

  /**
   * note 带来的是自己写出过的旧正文，用它覆盖编辑器会丢掉之后的输入。
   * hasPendingInput：还有没写出去的输入（防抖等待中或输入法组字中）。
   */
  isStaleEcho(note: NoteBody, editor: object, hasPendingInput: boolean): boolean {
    if (note.id !== this.noteId || editor !== this.editor) return false;
    const generation = this.contents.get(note.content);
    if (generation === undefined) return false;
    if (hasPendingInput || note.version < this.confirmedVersion) return true;
    return this.generation > this.confirmedGeneration && generation < this.generation;
  }

  private bind(noteId: string, editor: object): void {
    if (this.noteId === noteId && this.editor === editor) return;
    this.noteId = noteId;
    this.editor = editor;
    this.contents.clear();
    this.confirmedGeneration = this.generation;
    this.confirmedVersion = 0;
  }

  private remember(content: string, generation: number): void {
    this.contents.delete(content);
    this.contents.set(content, generation);
    if (this.contents.size > REMEMBERED_CONTENTS) {
      this.contents.delete(this.contents.keys().next().value!);
    }
  }
}
