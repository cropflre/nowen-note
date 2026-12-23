import type { ReactNode } from "react";

/**
 * 权限弹窗空状态小剧场：一个"你"在等一位还没到的伙伴。
 * 主句负责情绪，副句必须直白说明事实与可执行动作。
 */
export default function PermissionEmptyScene({
  title,
  hint,
  action,
}: {
  title: string;
  hint: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center px-4 py-7 text-center">
      <svg aria-hidden="true" width="120" height="60" viewBox="0 0 120 60" className="text-accent-primary">
        <ellipse cx="60" cy="54" rx="44" ry="3.5" fill="currentColor" opacity="0.08" />
        {/* 你 */}
        <circle cx="40" cy="30" r="16" fill="currentColor" opacity="0.14" />
        <circle cx="40" cy="30" r="16" fill="none" stroke="currentColor" strokeWidth="1.5" opacity="0.55" />
        <circle cx="35" cy="28" r="1.6" fill="currentColor" />
        <circle cx="45" cy="28" r="1.6" fill="currentColor" />
        <path d="M35.5 34 Q40 37.5 44.5 34" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        {/* 还没到的伙伴 */}
        <g className="nowen-perm-scene-bob">
          <circle cx="82" cy="28" r="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="4 4" opacity="0.6" />
          <path d="M82 22.5v11M76.5 28h11" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" opacity="0.75" />
        </g>
        <path className="nowen-perm-scene-star" d="M100 9l1.4 3 3 1.4-3 1.4-1.4 3-1.4-3-3-1.4 3-1.4z" fill="currentColor" />
        <path className="nowen-perm-scene-star nowen-perm-scene-star--late" d="M20 12l1 2 2 1-2 1-1 2-1-2-2-1 2-1z" fill="currentColor" />
      </svg>
      <div className="mt-2 text-sm font-medium text-tx-primary">{title}</div>
      <div className="mt-1 text-xs text-tx-tertiary">{hint}</div>
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}
