import React from "react";

export type Setter<T> = React.Dispatch<React.SetStateAction<T>>;

export type BubblePosition = { open: boolean; top: number; left: number };

export type TableBubble = { open: boolean; top: number; left: number; cellText: string };

export type LinkBubble = {
  open: boolean; top: number; left: number; href: string; filename: string;
  source: "caret" | "hover"; from: number; to: number;
};

export type TableSheet = "row" | "col" | "more" | null;

export type TableSizeDialog = { open: boolean; rows: number; cols: number };
