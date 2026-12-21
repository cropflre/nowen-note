import type { useApp, useAppActions } from "@/store/AppContext";
import type { Dispatch, SetStateAction } from "react";

export type ListState = ReturnType<typeof useApp>["state"];
export type ListActions = ReturnType<typeof useAppActions>;
export type Setter<T> = Dispatch<SetStateAction<T>>;
export type ShareTarget = { id: string; title: string; resourceType?: "note" | "mindmap" };
