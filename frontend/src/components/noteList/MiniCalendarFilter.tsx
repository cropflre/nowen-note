import { useState } from "react";
import { ChevronRight, ChevronLeft } from "lucide-react";
import { cn } from "@/lib/utils";
import { useTranslation } from "react-i18next";

/* ===== 迷你日历筛选器 =====
 * dateCounts：每个日期（YYYY-MM-DD）对应当天的笔记数量。
 *   - 由父组件根据**不含 dateFilter** 的笔记列表聚合传入，这样切日期筛选
 *     不会把日历徽章也过滤到只剩当天；
 *   - 未传或某日期无命中则不显示徽章，避免 0 挤占格子。
 */
export function MiniCalendarFilter({
  selectedDate,
  onSelect,
  onClear,
  dateCounts,
}: {
  selectedDate: string | null; // YYYY-MM-DD
  onSelect: (date: string) => void;
  onClear: () => void;
  dateCounts?: Record<string, number>;
}) {
  const { t } = useTranslation();
  const today = new Date();
  const [viewYear, setViewYear] = useState(today.getFullYear());
  const [viewMonth, setViewMonth] = useState(today.getMonth()); // 0-based

  const weekDays = [
    t("noteList.weekSun"),
    t("noteList.weekMon"),
    t("noteList.weekTue"),
    t("noteList.weekWed"),
    t("noteList.weekThu"),
    t("noteList.weekFri"),
    t("noteList.weekSat"),
  ];

  // 构建日历格子
  const firstDay = new Date(viewYear, viewMonth, 1).getDay();
  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
  const prevMonthDays = new Date(viewYear, viewMonth, 0).getDate();

  const cells: { day: number; current: boolean; dateStr: string }[] = [];

  // 上月补齐
  for (let i = firstDay - 1; i >= 0; i--) {
    const d = prevMonthDays - i;
    const m = viewMonth === 0 ? 12 : viewMonth;
    const y = viewMonth === 0 ? viewYear - 1 : viewYear;
    cells.push({ day: d, current: false, dateStr: `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` });
  }
  // 当月
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push({
      day: d,
      current: true,
      dateStr: `${viewYear}-${String(viewMonth + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`,
    });
  }
  // 下月补齐到 42 或至少填满最后一行
  const remaining = 7 - (cells.length % 7);
  if (remaining < 7) {
    for (let d = 1; d <= remaining; d++) {
      const m = viewMonth === 11 ? 1 : viewMonth + 2;
      const y = viewMonth === 11 ? viewYear + 1 : viewYear;
      cells.push({ day: d, current: false, dateStr: `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` });
    }
  }

  const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;

  const prevMonth = () => {
    if (viewMonth === 0) { setViewYear(viewYear - 1); setViewMonth(11); }
    else setViewMonth(viewMonth - 1);
  };
  const nextMonth = () => {
    if (viewMonth === 11) { setViewYear(viewYear + 1); setViewMonth(0); }
    else setViewMonth(viewMonth + 1);
  };
  const goToday = () => {
    setViewYear(today.getFullYear());
    setViewMonth(today.getMonth());
  };

  return (
    <div className="px-3 py-2 select-none">
      <p className="mb-1 text-xs font-medium text-tx-secondary">{t("noteList.calendarTitle")}</p>
      <p className="mb-2 text-[10px] text-tx-tertiary">{t("noteList.calendarSubtitle")}</p>
      {/* 月份导航 */}
      <div className="flex items-center justify-between mb-2">
        <button onClick={prevMonth} className="p-1 rounded-md hover:bg-app-hover text-tx-tertiary">
          <ChevronLeft size={14} />
        </button>
        <button onClick={goToday} className="text-xs font-medium text-tx-secondary hover:text-tx-primary transition-colors">
          {viewYear}{t("noteList.calendarYear")}{viewMonth + 1}{t("noteList.calendarMonth")}
        </button>
        <button onClick={nextMonth} className="p-1 rounded-md hover:bg-app-hover text-tx-tertiary">
          <ChevronRight size={14} />
        </button>
      </div>

      {/* 星期头 */}
      <div className="grid grid-cols-7 mb-1">
        {weekDays.map((wd) => (
          <div key={wd} className="text-center text-[10px] text-tx-tertiary py-0.5">{wd}</div>
        ))}
      </div>

      {/* 日期格子 */}
      <div className="grid grid-cols-7">
        {cells.map(({ day, current, dateStr }, idx) => {
          const isToday = dateStr === todayStr;
          const isSelected = dateStr === selectedDate;
          // 当日笔记数量（仅在 current 月内显示徽章；非当月格子保持简洁）
          const count = current ? (dateCounts?.[dateStr] || 0) : 0;
          return (
            <button
              key={idx}
              aria-label={dateStr}
              onClick={() => {
                if (isSelected) onClear();
                else onSelect(dateStr);
              }}
              className={cn(
                // 高度从 h-7 增到 h-9，给底部数量徽章留位置
                "h-9 text-[11px] rounded-md transition-all flex flex-col items-center justify-center gap-0.5",
                !current && "text-tx-tertiary/40",
                current && !isSelected && !isToday && "text-tx-secondary hover:bg-app-hover",
                isToday && !isSelected && "text-accent-primary font-bold",
                isSelected && "bg-accent-primary text-white font-medium shadow-sm"
              )}
            >
              <span className="leading-none">{day}</span>
              {/* 数量徽章：
                  - 仅当当月、count>0 时显示；
                  - 未选中：用 accent 主色（半透明）小圆点风格数字；
                  - 选中：白底蓝字反转，避免在蓝色高亮上看不清。 */}
              {count > 0 && (
                <span
                  className={cn(
                    "text-[8px] leading-none px-1 min-w-[12px] h-3 rounded-full inline-flex items-center justify-center tabular-nums font-medium",
                    isSelected
                      ? "bg-white/90 text-accent-primary"
                      : "bg-accent-primary/15 text-accent-primary"
                  )}
                >
                  {count > 99 ? "99+" : count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* 已选日期提示 + 清除 */}
      {selectedDate && (
        <div className="flex items-center justify-between mt-2 pt-2 border-t border-app-border/50">
          <span className="text-[10px] text-tx-tertiary">
            {t("noteList.filterDate")}: {selectedDate}
          </span>
          <button
            onClick={onClear}
            className="text-[10px] text-accent-primary hover:text-accent-primary/80 transition-colors"
          >
            {t("noteList.clearFilter")}
          </button>
        </div>
      )}
    </div>
  );
}
