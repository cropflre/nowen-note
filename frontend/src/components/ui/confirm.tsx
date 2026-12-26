/**
 * 全局确认/输入弹窗（替代浏览器原生 window.confirm / window.prompt）
 *
 * 设计目标：
 * 1. **命令式 API**：旧代码里的 `if (!window.confirm("..."))` 这种命令式调用
 *    很常见，强行改成"声明式 Modal"会让每个调用点都炸成一团 state。所以
 *    这里直接给一个 Promise 化的命令式 API：
 *
 *      const ok = await confirm({ title, description, danger: true });
 *      const password = await prompt({ title, type: "password" });
 *
 * 2. **栈式**：同一时刻可能弹多个（比如批量操作里的二次确认套确认），
 *    用栈管理，最后弹的最先关。
 *
 * 3. **零 Provider 入侵**：函数式 API（导出的 confirm/prompt）通过 module
 *    级 dispatcher 派发，组件内可以直接 `import { confirm } from "@/components/ui/confirm"`
 *    使用。ConfirmProvider 在应用根节点统一挂载；挂载完成前的调用会排队，
 *    不回退浏览器原生弹窗。
 *
 * 4. **样式与产品深浅色一致**：复用 app 设计 token（app-surface / accent-primary
 *    / tx-* 等）。危险操作（danger: true）按钮用红色，并默认聚焦在"取消"。
 */
import * as React from "react";
import i18n from "i18next";
import { createPortal } from "react-dom";
import { motion, AnimatePresence, useIsPresent } from "framer-motion";
import { AlertTriangle, ChevronRight, Sparkles, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useMobileBackClose } from "@/hooks/useMobileBackClose";
import { dialogMotion, overlayMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";
import "./confirm-dialog-playful.css";

/** 调用方没有指定文字时按界面语言显示；语言包还没就绪时先用中文。 */
const defaultText = (key: string, fallback: string) => i18n.t(key, { defaultValue: fallback }) || fallback;

// ---------------------------------------------------------------------------
// 类型
// ---------------------------------------------------------------------------

export interface ConfirmOptions {
  /** 弹窗标题，必填 */
  title: string;
  /** 描述文本，支持多行（\n 自动转换为段落分隔）；也可以传 ReactNode 自由排版 */
  description?: React.ReactNode;
  /** 温和提示小胶囊（如“可从回收站恢复”） */
  hint?: string;
  /** 自定义顶部徽章图标 */
  icon?: React.ReactNode;
  /** 确认按钮文案，默认 "确定" */
  confirmText?: string;
  /** 取消按钮文案，默认 "取消" */
  cancelText?: string;
  /** 是否危险操作：true 时确认按钮变红 + 顶部出现告警图标 + 默认聚焦取消 */
  danger?: boolean;
}

export interface PromptOptions extends ConfirmOptions {
  /** 输入框初始值 */
  defaultValue?: string;
  /** 输入框 placeholder */
  placeholder?: string;
  /** 输入类型：text / password / email / number 等，默认 text */
  type?: React.HTMLInputTypeAttribute;
  multiline?: boolean;
  /** 自定义验证：返回 string 则视为错误信息阻止提交，返回 null/undefined 视为通过 */
  validate?: (value: string) => string | null | undefined;
  /** 是否允许空值提交，默认 false（空值会被拒绝） */
  allowEmpty?: boolean;
}

export interface ChoiceOption {
  value: string;
  label: string;
  /** 可选的一句话大白话说明，展示在选项卡片第二行 */
  description?: string;
  /** 可选的选项图标 */
  icon?: React.ReactNode;
  variant?: "default" | "outline" | "destructive";
}

export interface ChoiceOptions extends ConfirmOptions {
  choices: ChoiceOption[];
}

type StackItem =
  | {
      kind: "confirm";
      id: number;
      options: ConfirmOptions;
      resolve: (ok: boolean) => void;
    }
  | {
      kind: "prompt";
      id: number;
      options: PromptOptions;
      resolve: (value: string | null) => void;
    }
  | {
      kind: "choice";
      id: number;
      options: ChoiceOptions;
      resolve: (value: string | null) => void;
    };

// ---------------------------------------------------------------------------
// 全局 dispatcher（module 级单例）
// ---------------------------------------------------------------------------

type Dispatcher = {
  push: (item: Omit<StackItem, "id">) => number;
  resolve: (id: number, value: any) => void;
};

let dispatcher: Dispatcher | null = null;
let nextId = 1;
// Provider 尚未挂载时先排队，根节点就绪后统一交给应用内弹窗处理。
const pending: Array<Omit<StackItem, "id">> = [];

function setDispatcher(d: Dispatcher | null) {
  dispatcher = d;
  if (d) {
    while (pending.length) {
      d.push(pending.shift()!);
    }
  }
}

/**
 * 命令式 confirm。返回 Promise<boolean>。
 * 用法：
 *   const ok = await confirm({ title: "删除？", danger: true });
 *   if (!ok) return;
 */
export function confirm(options: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const item: Omit<StackItem, "id"> = { kind: "confirm", options, resolve };
    if (dispatcher) {
      dispatcher.push(item);
      return;
    }
    pending.push(item);
  });
}

/**
 * 命令式 prompt。返回 Promise<string | null>，取消返回 null。
 */
export function prompt(options: PromptOptions): Promise<string | null> {
  return new Promise((resolve) => {
    const item: Omit<StackItem, "id"> = { kind: "prompt", options, resolve };
    if (dispatcher) {
      dispatcher.push(item);
      return;
    }
    pending.push(item);
  });
}

// ---------------------------------------------------------------------------
// Hook 形式（如果组件内更喜欢 hook 风格）
// ---------------------------------------------------------------------------

export function choose(options: ChoiceOptions): Promise<string | null> {
  return new Promise((resolve) => {
    const item: Omit<StackItem, "id"> = { kind: "choice", options, resolve };
    if (dispatcher) {
      dispatcher.push(item);
      return;
    }
    pending.push(item);
  });
}

export function useConfirm() {
  return confirm;
}
export function usePrompt() {
  return prompt;
}
export function useChoice() {
  return choose;
}

// ---------------------------------------------------------------------------
// Provider + 渲染
// ---------------------------------------------------------------------------

export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const [stack, setStack] = React.useState<StackItem[]>([]);

  React.useEffect(() => {
    const d: Dispatcher = {
      push: (item) => {
        const id = nextId++;
        setStack((prev) => [...prev, { ...item, id } as StackItem]);
        return id;
      },
      resolve: (id, value) => {
        setStack((prev) => {
          const target = prev.find((it) => it.id === id);
          if (target) {
            // resolve 在 setState 同步阶段调用是安全的（回调是用户的 then）
            (target.resolve as any)(value);
          }
          return prev.filter((it) => it.id !== id);
        });
      },
    };
    setDispatcher(d);
    return () => {
      setDispatcher(null);
    };
  }, []);

  // ESC 关闭最上层（取消语义）
  React.useEffect(() => {
    if (stack.length === 0) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        const top = stack[stack.length - 1];
        if (!top) return;
        e.stopPropagation();
        if (top.kind === "confirm") top.resolve(false);
        else top.resolve(null);
        setStack((prev) => prev.filter((it) => it.id !== top.id));
      }
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [stack]);

  const close = (id: number, value: any) => {
    setStack((prev) => {
      const target = prev.find((it) => it.id === id);
      if (target) (target.resolve as any)(value);
      return prev.filter((it) => it.id !== id);
    });
  };

  return (
    <>
      {children}
      {createPortal(
        <AnimatePresence>
          {stack.map((item, idx) => {
            const isTop = idx === stack.length - 1;
            return (
              <DialogShell
                key={item.id}
                item={item}
                isTop={isTop}
                onCancel={() =>
                  close(item.id, item.kind === "confirm" ? false : null)
                }
                onConfirm={(value) =>
                  close(item.id, item.kind === "confirm" ? true : value)
                }
              />
            );
          })}
        </AnimatePresence>,
        document.body,
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// 单个对话框
// ---------------------------------------------------------------------------

function DialogShell({
  item,
  isTop,
  onCancel,
  onConfirm,
}: {
  item: StackItem;
  isTop: boolean;
  onCancel: () => void;
  onConfirm: (value?: string) => void;
}) {
  const { title, description, hint, icon, confirmText, cancelText, danger } = item.options;

  // prompt 专属
  const isPrompt = item.kind === "prompt";
  const isChoice = item.kind === "choice";
  const promptOpts = isPrompt ? (item.options as PromptOptions) : null;
  const choiceOpts = isChoice ? (item.options as ChoiceOptions) : null;
  const [value, setValue] = React.useState(promptOpts?.defaultValue ?? "");
  const [error, setError] = React.useState<string | null>(null);
  const [shaking, setShaking] = React.useState(false);

  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null);
  const cancelBtnRef = React.useRef<HTMLButtonElement | null>(null);
  const confirmBtnRef = React.useRef<HTMLButtonElement | null>(null);
  const shellRef = React.useRef<HTMLDivElement | null>(null);
  // 退出动画期间（已从栈移除但仍在 DOM 中）不再拦截点击，避免吞掉紧随其后的操作。
  const isPresent = useIsPresent();
  useMobileBackClose(isPresent, onCancel);
  // 记录弹窗出现前的焦点（自动聚焦在 30ms 后才执行，此时仍是触发元素 / 编辑器）。
  // 从右键菜单打开时，菜单在同一次提交里关闭并把焦点还给原处，所以等提交之后再记。
  const returnFocusTarget = React.useRef<Element | null>(null);
  React.useEffect(() => { returnFocusTarget.current = document.activeElement; }, []);

  // 只有焦点仍留在弹窗内或已丢到 body，才还给原元素；调用方在 then 里主动移动过焦点时不干预。
  // 原元素已经不在时只离开弹窗，免得按键还落在正在消失的按钮上。
  const giveFocusBack = React.useCallback(() => {
    const target = returnFocusTarget.current;
    const active = document.activeElement;
    const inShell = active instanceof HTMLElement && !!shellRef.current?.contains(active);
    if (active && active !== document.body && !inShell) return;
    if (target instanceof HTMLElement && target.isConnected && target !== document.body) target.focus({ preventScroll: true });
    else if (inShell) active.blur();
  }, []);
  // 退出动画一开始就还，不等动画结束。不能写成清理函数：React 会在它之后把焦点恢复到还没移除的按钮上。
  React.useLayoutEffect(() => { if (!isPresent) giveFocusBack(); }, [giveFocusBack, isPresent]);
  React.useLayoutEffect(() => giveFocusBack, [giveFocusBack]);

  React.useEffect(() => {
    // 自动聚焦：prompt 优先聚焦输入框；danger 默认聚焦取消（防误回车）；其它聚焦确认
    const t = setTimeout(() => {
      if (isPrompt) (textareaRef.current ?? inputRef.current)?.focus();
      else if (isChoice || danger) cancelBtnRef.current?.focus();
      else confirmBtnRef.current?.focus();
    }, 30);
    return () => clearTimeout(t);
  }, [isPrompt, isChoice, danger]);

  const submit = () => {
    if (isPrompt) {
      const v = value;
      if (!promptOpts!.allowEmpty && v.trim() === "") {
        setError(defaultText("common.required", "不能为空"));
        setShaking(true);
        return;
      }
      const err = promptOpts!.validate?.(v);
      if (err) {
        setError(err);
        setShaking(true);
        return;
      }
      onConfirm(v);
    } else {
      onConfirm();
    }
  };

  // 描述文本：字符串自动按 \n\n 拆段；ReactNode 直接渲染
  const renderDescription = () => {
    if (description == null) return null;
    if (typeof description !== "string") return description;
    return description.split(/\n\n+/).map((para, i) => (
      <p key={i} className="whitespace-pre-line">
        {para}
      </p>
    ));
  };

  return (
    <motion.div
      ref={shellRef}
      className={cn(
        "fixed inset-0 z-[10000] flex items-center justify-center px-4",
        isTop && isPresent ? "pointer-events-auto" : "pointer-events-none",
      )}
      initial={overlayMotion.initial}
      animate={overlayMotion.animate}
      exit={overlayMotion.exit}
      onMouseDown={(e) => {
        // 点击遮罩 = 取消（仅最顶层；点 dialog 本体不会冒泡到这里）
        if (isTop && isPresent && e.target === e.currentTarget) onCancel();
      }}
    >
      {/* 遮罩 */}
      <div className="absolute inset-0 bg-black/50 backdrop-blur-[2px]" />

      {/* 对话框 */}
      <motion.div
        role="dialog"
        aria-modal="true"
        initial={dialogMotion.initial}
        animate={dialogMotion.animate}
        exit={dialogMotion.exit}
        className={cn(
          "nowen-confirm-panel relative z-10 w-full max-w-md overflow-hidden rounded-3xl border border-app-border",
          danger && "nowen-confirm-panel--danger",
        )}
        onKeyDown={(e) => {
          if (e.target === textareaRef.current) return;
          if (e.key === "Enter" && !isChoice && (isPrompt || !danger)) {
            // prompt：回车提交；confirm 非危险：回车确认；危险确认默认要点
            e.preventDefault();
            submit();
          }
        }}
      >
        {/* 关闭 X */}
        <button
          type="button"
          onClick={onCancel}
          className="nowen-confirm-close absolute right-3.5 top-3.5 rounded-full p-1.5 text-tx-tertiary hover:bg-app-hover hover:text-tx-primary"
          aria-label={cancelText || defaultText("common.close", "关闭")}
        >
          <X size={16} />
        </button>

        <div className="p-5 pb-4 sm:p-6 sm:pb-4">
          <div className="nowen-confirm-header flex items-start gap-3.5">
            {(danger || icon || isChoice) && (
              <div
                className={cn(
                  "nowen-confirm-emblem mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl",
                  danger
                    ? "bg-red-500/12 text-red-500"
                    : "bg-accent-primary/10 text-accent-primary",
                )}
              >
                {icon ?? (danger ? <AlertTriangle size={19} /> : <Sparkles size={19} />)}
              </div>
            )}
            <div className="min-w-0 flex-1 pr-6">
              <h3 className="text-base font-semibold leading-snug text-tx-primary">
                {title}
              </h3>
              {description != null && (
                <div className="mt-1.5 space-y-1.5 text-sm leading-relaxed text-tx-secondary">
                  {renderDescription()}
                </div>
              )}
              {hint && (
                <div className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-app-hover/80 px-2.5 py-0.5 text-[11px] text-tx-tertiary">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500/80" aria-hidden="true" />
                  <span>{hint}</span>
                </div>
              )}
            </div>
          </div>

          {isChoice && choiceOpts!.choices.length > 0 && (
            <div className="mt-4 space-y-2">
              {choiceOpts!.choices.map((choice) => {
                const isDestructive = choice.variant === "destructive";
                const isPrimary = choice.variant === "default";
                return (
                  <button
                    key={choice.value}
                    type="button"
                    onClick={() => onConfirm(choice.value)}
                    className={cn(
                      "nowen-choice-card group flex w-full items-center gap-3 rounded-2xl border px-3.5 py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary/40",
                      isDestructive
                        ? "nowen-choice-card--danger border-red-500/25 bg-red-500/[0.06] hover:border-red-500/45 hover:bg-red-500/[0.11]"
                        : isPrimary
                          ? "border-accent-primary/30 bg-accent-primary/[0.06] hover:border-accent-primary/55 hover:bg-accent-primary/[0.11]"
                          : "border-app-border bg-app-hover/30 hover:border-accent-primary/35 hover:bg-app-hover/65",
                    )}
                  >
                    <div
                      className={cn(
                        "nowen-choice-icon flex h-9 w-9 shrink-0 items-center justify-center rounded-xl",
                        isDestructive
                          ? "bg-red-500/12 text-red-500"
                          : isPrimary
                            ? "bg-accent-primary/12 text-accent-primary"
                            : "bg-app-surface text-tx-secondary shadow-sm",
                      )}
                    >
                      {choice.icon ?? (isDestructive ? <Trash2 size={17} /> : <Sparkles size={17} />)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div
                        className={cn(
                          "text-sm font-medium leading-snug",
                          isDestructive
                            ? "text-red-600 dark:text-red-400"
                            : "text-tx-primary",
                        )}
                      >
                        {choice.label}
                      </div>
                      {choice.description && (
                        <div className="mt-0.5 text-xs leading-relaxed text-tx-tertiary">
                          {choice.description}
                        </div>
                      )}
                    </div>
                    <ChevronRight
                      size={16}
                      className={cn(
                        "nowen-choice-arrow shrink-0",
                        isDestructive ? "text-red-400" : "text-tx-tertiary",
                      )}
                    />
                  </button>
                );
              })}
            </div>
          )}

          {isPrompt && (
            // 动画播完就去掉类名，下次不合格再加上；不能靠换 key 重放，那会换掉输入框、丢掉焦点。
            <div className={cn("mt-4", shaking && error && "nowen-confirm-shake")} onAnimationEnd={() => setShaking(false)}>
              {promptOpts!.multiline ? (
                <textarea
                  ref={textareaRef}
                  aria-label={promptOpts!.placeholder || title}
                  placeholder={promptOpts!.placeholder}
                  value={value}
                  rows={6}
                  onChange={(e) => { setValue(e.target.value); setError(null); }}
                  aria-invalid={!!error}
                  className="block w-full rounded-xl border border-app-border bg-app-elevated px-3 py-2 text-sm text-tx-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary/40"
                />
              ) : <Input
                ref={inputRef}
                type={promptOpts!.type ?? "text"}
                value={value}
                placeholder={promptOpts!.placeholder}
                onChange={(e) => {
                  setValue(e.target.value);
                  if (error) setError(null);
                }}
                aria-invalid={!!error}
                className={cn("rounded-xl", error && "border-red-500 focus-visible:ring-red-500")}
              />}
              {error && (
                <p className="mt-1.5 text-xs text-red-500">{error}</p>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-app-border/70 bg-app-hover/20 px-5 py-3 sm:px-6">
          <Button
            ref={cancelBtnRef}
            type="button"
            variant="outline"
            size="sm"
            onClick={onCancel}
            className="nowen-confirm-btn rounded-full px-4"
          >
            {cancelText || defaultText("common.cancel", "取消")}
          </Button>
          {!isChoice && (
            <Button
              ref={confirmBtnRef}
              type="button"
              size="sm"
              variant={danger ? "destructive" : "default"}
              onClick={submit}
              className={cn(
                "nowen-confirm-btn rounded-full px-4",
                danger &&
                  "bg-red-500 hover:bg-red-500/90 text-white border-transparent shadow-sm",
              )}
            >
              {confirmText || defaultText("common.confirm", "确定")}
            </Button>
          )}
        </div>
      </motion.div>
    </motion.div>
  );
}
