import React from "react";

export type Setter<T> = React.Dispatch<React.SetStateAction<T>>;

/** 选区实际占用的矩形；alignLeft 是首尾光标中靠左的位置，竖排菜单放在上下时对齐它。 */
export type BubbleAnchorRect = { top: number; bottom: number; left: number; right: number; alignLeft?: number };

export type BubblePosition = { open: boolean; top: number; left: number; anchor?: BubbleAnchorRect };

/** 位置由悬浮栏自己按整张表计算，这里只记录是否展示。 */
export type TableBubble = { open: boolean };

export type LinkBubble = {
  open: boolean; top: number; left: number; href: string; filename: string;
  source: "caret" | "hover"; from: number; to: number;
};

export type TableSheet = "style" | "more" | null;

export type TableSizeDialog = { open: boolean; rows: number; cols: number };
