import React from "react";
import { RotateCcw } from "lucide-react";

export type LogsEmptySceneVariant = "calm" | "operations" | "filtered" | "client";

export interface LogsEmptySceneProps {
  variant: LogsEmptySceneVariant;
  title: string;
  subtitle: string;
  actionLabel?: string;
  onAction?: () => void;
}

/**
 * Theme-adaptive playful micro-scene for empty log states.
 * Follows nowen-ui Level C guidelines: soft semantic tints, aria-hidden SVG,
 * and automatic stillness under prefers-reduced-motion.
 */
export default function LogsEmptyScene({
  variant,
  title,
  subtitle,
  actionLabel,
  onAction,
}: LogsEmptySceneProps) {
  return (
    <div className="flex flex-col items-center justify-center px-4 py-10 text-center">
      <div className="relative mb-3.5 flex h-24 w-36 items-center justify-center" aria-hidden="true">
        {variant === "calm" || variant === "client" ? (
          <svg viewBox="0 0 144 96" className="h-full w-full overflow-visible">
            {/* Soft ambient glow */}
            <ellipse
              cx="72"
              cy="66"
              rx="46"
              ry="16"
              fill={variant === "calm" ? "rgba(16, 185, 129, 0.14)" : "rgba(139, 92, 246, 0.14)"}
            />
            {/* Floating paper plane / calm radar */}
            <g className="nowen-scene-bob">
              <rect
                x="44"
                y="24"
                width="56"
                height="40"
                rx="14"
                fill="currentColor"
                className="text-white dark:text-zinc-900"
                stroke={variant === "calm" ? "rgba(16, 185, 129, 0.45)" : "rgba(139, 92, 246, 0.45)"}
                strokeWidth="1.6"
              />
              {/* Little friendly eyes & smile */}
              <circle
                cx="61"
                cy="42"
                r="2.4"
                fill={variant === "calm" ? "#10b981" : "#8b5cf6"}
              />
              <circle
                cx="83"
                cy="42"
                r="2.4"
                fill={variant === "calm" ? "#10b981" : "#8b5cf6"}
              />
              <path
                d="M66 50 C69 54, 75 54, 78 50"
                fill="none"
                stroke={variant === "calm" ? "#10b981" : "#8b5cf6"}
                strokeWidth="2"
                strokeLinecap="round"
              />
              {/* Tiny antenna dot */}
              <line
                x1="72"
                y1="24"
                x2="72"
                y2="15"
                stroke={variant === "calm" ? "rgba(16, 185, 129, 0.55)" : "rgba(139, 92, 246, 0.55)"}
                strokeWidth="1.6"
                strokeLinecap="round"
              />
              <circle
                cx="72"
                cy="12.5"
                r="3"
                fill={variant === "calm" ? "#34d399" : "#a78bfa"}
              />
            </g>
            {/* Staggered four-point sparkles */}
            <path
              d="M28 28 L30 22 L32 28 L38 30 L32 32 L30 38 L28 32 L22 30 Z"
              fill={variant === "calm" ? "rgba(16, 185, 129, 0.72)" : "rgba(139, 92, 246, 0.72)"}
              className="nowen-scene-twinkle"
            />
            <path
              d="M114 20 L115.5 16 L117 20 L121 21.5 L117 23 L115.5 27 L114 23 L110 21.5 Z"
              fill="rgba(56, 189, 248, 0.75)"
              className="nowen-scene-twinkle"
              style={{ animationDelay: "0.9s" }}
            />
            <circle
              cx="116"
              cy="58"
              r="2.6"
              fill="rgba(251, 191, 36, 0.65)"
              className="nowen-scene-twinkle"
              style={{ animationDelay: "1.6s" }}
            />
          </svg>
        ) : variant === "filtered" ? (
          <svg viewBox="0 0 144 96" className="h-full w-full overflow-visible">
            <ellipse cx="72" cy="70" rx="44" ry="14" fill="rgba(99, 102, 241, 0.12)" />
            <g className="nowen-scene-bob">
              <circle
                cx="68"
                cy="42"
                r="18"
                fill="currentColor"
                className="text-white dark:text-zinc-900"
                stroke="rgba(99, 102, 241, 0.55)"
                strokeWidth="2.2"
              />
              <line
                x1="81"
                y1="55"
                x2="96"
                y2="68"
                stroke="rgba(99, 102, 241, 0.65)"
                strokeWidth="3.5"
                strokeLinecap="round"
              />
              <path
                d="M62 42 H74"
                stroke="rgba(99, 102, 241, 0.45)"
                strokeWidth="2"
                strokeLinecap="round"
              />
            </g>
            <path
              d="M32 28 L33.5 24 L35 28 L39 29.5 L35 31 L33.5 35 L32 31 L28 29.5 Z"
              fill="rgba(56, 189, 248, 0.7)"
              className="nowen-scene-twinkle"
            />
          </svg>
        ) : (
          <svg viewBox="0 0 144 96" className="h-full w-full overflow-visible">
            <ellipse cx="72" cy="70" rx="44" ry="14" fill="rgba(14, 165, 233, 0.12)" />
            <g className="nowen-scene-bob">
              <rect
                x="46"
                y="22"
                width="52"
                height="46"
                rx="12"
                fill="currentColor"
                className="text-white dark:text-zinc-900"
                stroke="rgba(14, 165, 233, 0.45)"
                strokeWidth="1.6"
              />
              <line x1="58" y1="36" x2="86" y2="36" stroke="rgba(14, 165, 233, 0.5)" strokeWidth="2.2" strokeLinecap="round" />
              <line x1="58" y1="46" x2="80" y2="46" stroke="rgba(14, 165, 233, 0.35)" strokeWidth="2.2" strokeLinecap="round" />
              <line x1="58" y1="56" x2="72" y2="56" stroke="rgba(14, 165, 233, 0.25)" strokeWidth="2.2" strokeLinecap="round" />
            </g>
            <path
              d="M110 26 L111.5 22 L113 26 L117 27.5 L113 29 L111.5 33 L110 29 L106 27.5 Z"
              fill="rgba(14, 165, 233, 0.65)"
              className="nowen-scene-twinkle"
              style={{ animationDelay: "0.5s" }}
            />
          </svg>
        )}
      </div>

      <p className="text-sm font-semibold text-tx-primary">{title}</p>
      <p className="mt-1 max-w-sm text-xs leading-5 text-tx-tertiary">{subtitle}</p>

      {actionLabel && onAction && (
        <button
          type="button"
          onClick={onAction}
          className="nowen-tactile-btn mt-3.5 inline-flex items-center gap-1.5 rounded-xl border border-zinc-200/80 bg-white/85 px-3 py-1.5 text-xs font-medium text-tx-secondary hover:border-zinc-300 hover:text-tx-primary dark:border-zinc-700/80 dark:bg-zinc-900/80"
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{actionLabel}</span>
        </button>
      )}
    </div>
  );
}
