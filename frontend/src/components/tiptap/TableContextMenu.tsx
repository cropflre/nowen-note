import { useCallback, useEffect, useMemo, useState } from "react";
import type { Editor } from "@tiptap/react";
import { TextSelection } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import type { TFunction } from "i18next";
import { Copy, MessageSquare, Phone, TextCursorInput } from "lucide-react";
import { createTableActions } from "./tableActions";
import { findPhoneNumber, selectedCellPositions, selectedCellsText } from "./tableCommands";
import {
  BackgroundSection,
  CellAlignSection,
  ClearItem,
  DeleteItem,
  DistributeItem,
  HeaderItem,
  InsertItems,
  MenuDivider,
  MenuItem,
  MergeItem,
  TableMenuPopup,
} from "./TableMenu";

interface TableContextMenuProps {
  editor: Editor;
  /** 可编辑、桌面端且用户没有关闭编辑器右键菜单 */
  enabled: boolean;
  t: TFunction;
  /** 切换到通用的文本 / 块菜单（剪贴板、转换、插件命令等） */
  onOpenTextMenu: (position: { top: number; left: number; blockPos: number }) => void;
}

function cellFromEvent(editor: Editor, target: EventTarget | null) {
  const element = target instanceof Element ? target : null;
  const cell = element?.closest<HTMLElement>("td, th");
  if (!element || !cell || !editor.view.dom.contains(cell)) return null;
  return { element, pos: editor.view.posAtDOM(cell, 0) - 1 };
}

const isSelectedCell = (editor: Editor, pos: number) =>
  editor.state.selection instanceof CellSelection && selectedCellPositions(editor.state).includes(pos);

/** 单元格右键菜单。划选了普通文本时不接管，仍走通用编辑菜单。 */
export function TableContextMenu({ editor, enabled, t, onOpenTextMenu }: TableContextMenuProps) {
  const [menu, setMenu] = useState<{ top: number; left: number } | null>(null);
  const actions = useMemo(() => createTableActions(editor, t), [editor, t]);
  const close = useCallback(() => setMenu(null), []);

  useEffect(() => {
    if (!enabled) {
      setMenu(null);
      return;
    }
    const dom = editor.view.dom;
    // 浏览器会在右键按下时把选区折叠到点击处，框选的单元格要先保住。
    const onMouseDown = (event: MouseEvent) => {
      if (event.button !== 2 || event.shiftKey) return;
      const cell = cellFromEvent(editor, event.target);
      if (cell && isSelectedCell(editor, cell.pos)) event.preventDefault();
    };
    const onContextMenu = (event: MouseEvent) => {
      if (event.shiftKey) return;
      const cell = cellFromEvent(editor, event.target);
      if (!cell || cell.element.closest("img, a, input, textarea")) return;
      const { selection } = editor.state;
      if (selection instanceof TextSelection && !selection.empty && !!editor.state.doc.textBetween(selection.from, selection.to).trim()) return;

      event.preventDefault();
      event.stopPropagation();
      editor.view.focus();
      if (!isSelectedCell(editor, cell.pos)) {
        const at = editor.view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? cell.pos + 1;
        const node = editor.state.doc.nodeAt(cell.pos);
        const inside = node && at > cell.pos && at < cell.pos + node.nodeSize ? at : cell.pos + 1;
        const { tr } = editor.state;
        editor.view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(inside))));
      }
      setMenu({ top: event.clientY, left: event.clientX });
    };
    dom.addEventListener("mousedown", onMouseDown);
    dom.addEventListener("contextmenu", onContextMenu);
    return () => {
      dom.removeEventListener("mousedown", onMouseDown);
      dom.removeEventListener("contextmenu", onContextMenu);
    };
  }, [editor, enabled]);

  if (!menu || !enabled) return null;
  const section = { editor, actions, t, onDone: close };
  const phone = selectedCellPositions(editor.state).length === 1 ? findPhoneNumber(selectedCellsText(editor.state)) : null;

  return (
    <TableMenuPopup key={`${menu.top}-${menu.left}`} anchor={menu} label={t("tiptap.tableCellMenu")} onClose={close}>
      {phone && (
        <>
          <MenuItem icon={Copy} label={t("tiptap.cellCopyPhone")} onSelect={() => { void actions.copyText(phone); close(); }} />
          <MenuItem icon={Phone} label={t("tiptap.cellCallPhone")} onSelect={() => { window.open(`tel:${phone}`, "_self"); close(); }} />
          <MenuItem icon={MessageSquare} label={t("tiptap.cellSmsPhone")} onSelect={() => { window.open(`sms:${phone}`, "_self"); close(); }} />
          <MenuDivider />
        </>
      )}
      <InsertItems {...section} axis="row" />
      <InsertItems {...section} axis="column" />
      <MenuDivider />
      <MergeItem {...section} />
      <BackgroundSection {...section} />
      <CellAlignSection {...section} />
      <MenuDivider />
      <HeaderItem {...section} axis="row" />
      <HeaderItem {...section} axis="column" />
      <DistributeItem {...section} />
      <MenuDivider />
      <ClearItem {...section} />
      <DeleteItem {...section} target="row" />
      <DeleteItem {...section} target="column" />
      <DeleteItem {...section} target="table" />
      <MenuDivider />
      <MenuItem
        icon={TextCursorInput}
        label={t("tiptap.tableTextMenu")}
        onSelect={() => { close(); onOpenTextMenu({ ...menu, blockPos: editor.state.selection.from }); }}
      />
    </TableMenuPopup>
  );
}
