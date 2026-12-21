// ---------------------------------------------------------------------------
// 智能 toggleHeading：先把当前段落里的 hardBreak 拆成独立段落，再 toggle
// ---------------------------------------------------------------------------
// 对应用户场景：老数据里已经存在"一个 <p> + 多个 <br>"的伪多行段落。
// 若用户只选中其中几个字点 H1，期望只把这一行转成标题，而不是整段。
//
// 策略：
//   1) 找到选区所覆盖的 paragraph 节点范围；
//   2) 对这些 paragraph 里的 hardBreak，从后往前遍历（避免位置偏移问题），
//      在 hardBreak 处执行 split（把前后切成两个 paragraph），并删除 hardBreak
//      自身；
//   3) split 完成后，用户光标会自然落到他原本选中的那一行对应的新段落里；
//   4) 最后调用标准 toggleHeading，只影响该段。
//
// 如果原段落里没有 hardBreak，直接走标准 toggleHeading（无性能损失）。
// ---------------------------------------------------------------------------
export function toggleHeadingSmart(editor: any, level: 1 | 2 | 3 | 4 | 5 | 6) {
  if (!editor || editor.isDestroyed) return;
  try {
    const { state } = editor;
    const hardBreakType = state.schema.nodes.hardBreak;
    if (!hardBreakType) {
      editor.chain().focus().toggleHeading({ level }).run();
      return;
    }
    const { from, to } = state.selection;

    // 找出选区覆盖的"块级文本节点"（paragraph / heading）的位置区间
    const blocks: Array<{ from: number; to: number }> = [];
    state.doc.nodesBetween(from, to, (node: any, pos: number) => {
      if (node.type.name === "paragraph" || node.type.name === "heading") {
        blocks.push({ from: pos, to: pos + node.nodeSize });
        return false; // 不再深入（hardBreak 在叶子内部）
      }
      return true;
    });
    if (blocks.length === 0) {
      editor.chain().focus().toggleHeading({ level }).run();
      return;
    }

    // 收集所有需要拆的 hardBreak 绝对位置（倒序处理）
    const breakPositions: number[] = [];
    blocks.forEach((b) => {
      state.doc.nodesBetween(b.from, b.to, (node: any, pos: number) => {
        if (node.type === hardBreakType) breakPositions.push(pos);
      });
    });

    if (breakPositions.length === 0) {
      editor.chain().focus().toggleHeading({ level }).run();
      return;
    }

    // 倒序拆分：在每个 hardBreak 处 split paragraph 并删除 hardBreak。
    // tr.delete(pos, pos+1) + tr.split(pos) 会把 hardBreak 所在位置切成两个段落。
    const tr = state.tr;
    // 在未应用中间事务时，同一份 doc 上所有位置仍相对稳定；倒序保证前面位置不被影响。
    breakPositions.sort((a, b) => b - a);
    breakPositions.forEach((pos) => {
      // 删除 hardBreak（1 个位置），然后在原位置 split 到 paragraph 层
      tr.delete(pos, pos + 1);
      tr.split(pos);
    });
    editor.view.dispatch(tr);

    // split 后再触发 toggleHeading：此时光标所在段落就是单行
    editor.chain().focus().toggleHeading({ level }).run();
  } catch (e) {
    if (typeof console !== "undefined") console.warn("[toggleHeadingSmart] fallback:", e);
    editor.chain().focus().toggleHeading({ level }).run();
  }
}
