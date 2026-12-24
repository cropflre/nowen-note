import type { ReactNode } from "react";
import "@/components/center-playful.css";

export type PlayfulSceneVariant =
  | "search"
  | "search-empty"
  | "comments"
  | "tasks"
  | "diary"
  | "transfer"
  | "ai";

function SceneGraphic({ variant }: { variant: PlayfulSceneVariant }) {
  switch (variant) {
    case "search":
      return (
        <svg aria-hidden="true" width="124" height="68" viewBox="0 0 124 68" className="text-accent-primary">
          <ellipse cx="62" cy="60" rx="40" ry="3.5" fill="currentColor" opacity="0.08" />
          <g className="nowen-scene-bob">
            <rect x="24" y="16" width="38" height="30" rx="7" fill="currentColor" opacity="0.1" stroke="currentColor" strokeWidth="1.5" />
            <path d="M32 26h20M32 33h13" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" opacity="0.55" />
            <circle cx="76" cy="29" r="14" fill="currentColor" opacity="0.16" stroke="currentColor" strokeWidth="1.8" />
            <path d="M86 39l10 9" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
            <circle cx="72" cy="25" r="2.2" fill="currentColor" opacity="0.7" />
          </g>
          <path className="nowen-scene-star" d="M104 11l1.5 3.2 3.2 1.5-3.2 1.5-1.5 3.2-1.5-3.2-3.2-1.5 3.2-1.5z" fill="currentColor" />
          <path className="nowen-scene-star nowen-scene-star--late" d="M16 14l1 2.2 2.2 1-2.2 1-1 2.2-1-2.2-2.2-1 2.2-1z" fill="currentColor" />
        </svg>
      );
    case "search-empty":
      return (
        <svg aria-hidden="true" width="124" height="68" viewBox="0 0 124 68" className="text-accent-primary">
          <ellipse cx="62" cy="60" rx="38" ry="3.5" fill="currentColor" opacity="0.08" />
          <g className="nowen-scene-bob">
            <circle cx="58" cy="30" r="16" fill="currentColor" opacity="0.1" stroke="currentColor" strokeWidth="1.6" strokeDasharray="4 4" />
            <path d="M70 42l10 9" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" opacity="0.7" />
            <path d="M53 27h2M62 27h2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            <path d="M54 35 Q58 32 62 35" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </g>
          <path className="nowen-scene-star nowen-scene-star--late" d="M96 14l1.2 2.6 2.6 1.2-2.6 1.2-1.2 2.6-1.2-2.6-2.6-1.2 2.6-1.2z" fill="currentColor" />
        </svg>
      );
    case "comments":
      return (
        <svg aria-hidden="true" width="120" height="64" viewBox="0 0 120 64" className="text-accent-primary">
          <ellipse cx="60" cy="57" rx="38" ry="3.5" fill="currentColor" opacity="0.08" />
          <g className="nowen-scene-bob">
            <path d="M28 18h46a8 8 0 0 1 8 8v12a8 8 0 0 1-8 8H44l-10 7v-7h-6a8 8 0 0 1-8-8V26a8 8 0 0 1 8-8z" fill="currentColor" opacity="0.13" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
            <circle cx="43" cy="32" r="2" fill="currentColor" opacity="0.7" />
            <circle cx="51" cy="32" r="2" fill="currentColor" opacity="0.5" />
            <circle cx="59" cy="32" r="2" fill="currentColor" opacity="0.35" />
          </g>
          <path className="nowen-scene-star" d="M96 12l1.4 3 3 1.4-3 1.4-1.4 3-1.4-3-3-1.4 3-1.4z" fill="currentColor" />
          <path className="nowen-scene-star nowen-scene-star--late" d="M18 16l1 2 2 1-2 1-1 2-1-2-2-1 2-1z" fill="currentColor" />
        </svg>
      );
    case "tasks":
      return (
        <svg aria-hidden="true" width="120" height="64" viewBox="0 0 120 64" className="text-accent-primary">
          <ellipse cx="60" cy="57" rx="38" ry="3.5" fill="currentColor" opacity="0.08" />
          <g className="nowen-scene-bob">
            <rect x="34" y="13" width="52" height="36" rx="10" fill="currentColor" opacity="0.13" stroke="currentColor" strokeWidth="1.6" />
            <path d="M47 31l7 7 16-15" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
          </g>
          <path className="nowen-scene-star" d="M98 11l1.5 3.2 3.2 1.5-3.2 1.5-1.5 3.2-1.5-3.2-3.2-1.5 3.2-1.5z" fill="currentColor" />
          <path className="nowen-scene-star nowen-scene-star--late" d="M22 18l1.1 2.4 2.4 1.1-2.4 1.1-1.1 2.4-1.1-2.4-2.4-1.1 2.4-1.1z" fill="currentColor" />
        </svg>
      );
    case "diary":
      return (
        <svg aria-hidden="true" width="120" height="64" viewBox="0 0 120 64" className="text-accent-primary">
          <ellipse cx="60" cy="57" rx="38" ry="3.5" fill="currentColor" opacity="0.08" />
          <g className="nowen-scene-bob">
            <rect x="32" y="14" width="56" height="36" rx="8" fill="currentColor" opacity="0.12" stroke="currentColor" strokeWidth="1.6" />
            <path d="M60 14v36" stroke="currentColor" strokeWidth="1.4" opacity="0.45" />
            <path d="M39 24h14M39 31h11M67 24h14M67 31h10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" opacity="0.65" />
          </g>
          <path className="nowen-scene-star" d="M98 10l1.4 3 3 1.4-3 1.4-1.4 3-1.4-3-3-1.4 3-1.4z" fill="currentColor" />
          <path className="nowen-scene-star nowen-scene-star--late" d="M20 15l1 2.2 2.2 1-2.2 1-1 2.2-1-2.2-2.2-1 2.2-1z" fill="currentColor" />
        </svg>
      );
    case "transfer":
      return (
        <svg aria-hidden="true" width="120" height="64" viewBox="0 0 120 64" className="text-accent-primary">
          <ellipse cx="60" cy="57" rx="40" ry="3.5" fill="currentColor" opacity="0.08" />
          <g className="nowen-scene-bob">
            <rect x="36" y="20" width="48" height="28" rx="8" fill="currentColor" opacity="0.13" stroke="currentColor" strokeWidth="1.6" />
            <path d="M36 28h48" stroke="currentColor" strokeWidth="1.4" opacity="0.45" />
            <path d="M60 9v14m0 0l-5-5m5 5l5-5" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
          </g>
          <path className="nowen-scene-star" d="M98 13l1.4 3 3 1.4-3 1.4-1.4 3-1.4-3-3-1.4 3-1.4z" fill="currentColor" />
          <path className="nowen-scene-star nowen-scene-star--late" d="M20 18l1 2 2 1-2 1-1 2-1-2-2-1 2-1z" fill="currentColor" />
        </svg>
      );
    case "ai":
    default:
      return (
        <svg aria-hidden="true" width="120" height="64" viewBox="0 0 120 64" className="text-accent-primary">
          <ellipse cx="60" cy="57" rx="38" ry="3.5" fill="currentColor" opacity="0.08" />
          <g className="nowen-scene-bob">
            <circle cx="60" cy="31" r="17" fill="currentColor" opacity="0.14" stroke="currentColor" strokeWidth="1.6" />
            <path d="M60 20l2.6 7.4L70 30l-7.4 2.6L60 40l-2.6-7.4L50 30l7.4-2.6z" fill="currentColor" opacity="0.85" />
          </g>
          <path className="nowen-scene-star" d="M95 12l1.4 3 3 1.4-3 1.4-1.4 3-1.4-3-3-1.4 3-1.4z" fill="currentColor" />
          <path className="nowen-scene-star nowen-scene-star--late" d="M24 15l1.1 2.3 2.3 1.1-2.3 1.1-1.1 2.3-1.1-2.3-2.3-1.1 2.3-1.1z" fill="currentColor" />
        </svg>
      );
  }
}

export default function PlayfulEmptyScene({
  variant,
  title,
  description,
  action,
  className = "",
}: {
  variant: PlayfulSceneVariant;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={`flex flex-col items-center justify-center text-center ${className}`}>
      <SceneGraphic variant={variant} />
      <h2 className="mt-3 text-base font-semibold tracking-tight text-tx-primary">{title}</h2>
      {description != null && (
        <p className="mt-1.5 max-w-md text-xs leading-5 text-tx-tertiary sm:text-sm sm:leading-6">
          {description}
        </p>
      )}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
