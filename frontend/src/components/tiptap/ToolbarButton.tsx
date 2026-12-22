import React from "react";
import { cn } from "@/lib/utils";

interface ToolbarButtonProps {
  onClick: () => void;
  isActive?: boolean;
  disabled?: boolean;
  children: React.ReactNode;
  title?: string;
  compact?: boolean;
  className?: string;
  /** 标明这是编辑器的图片/视频按钮，手机上改为打开媒体面板；"link" 不接管。 */
  editorMedia?: "image" | "video" | "link";
}

export function ToolbarButton({ onClick, isActive, disabled, children, title, compact, className, editorMedia }: ToolbarButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      onMouseDown={(event) => event.preventDefault()}
      disabled={disabled}
      title={title}
      data-editor-media={editorMedia}
      className={cn(
        // nowen-press：按下轻微缩放；onMouseDown 已 preventDefault，不影响编辑器选区。
        compact ? "shrink-0 p-1 rounded-md nowen-press" : "shrink-0 p-1.5 rounded-md nowen-press",
        isActive
          ? "bg-accent-primary/20 text-accent-primary"
          : "text-tx-secondary hover:bg-app-hover hover:text-tx-primary",
        disabled && "opacity-30 cursor-not-allowed",
        className,
      )}
    >
      {children}
    </button>
  );
}

export function ToolbarDivider({ className }: { className?: string }) {
  return <div className={cn("h-5 w-px shrink-0 bg-app-border mx-1", className)} />;
}
