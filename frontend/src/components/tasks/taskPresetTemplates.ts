import type { Task, TaskTemplateItem } from "@/types";

export type BuiltinTaskTemplateCategory = "fitness" | "diet";

export interface BuiltinTaskTemplate {
  id: string;
  key: "fitness_weekly" | "diet_weekly";
  category: BuiltinTaskTemplateCategory;
  name: string;
  description: string;
  icon: string;
  color: string;
  items: TaskTemplateItem[];
}

export function addLocalDays(baseDate: string, offsetDays: number): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(baseDate)) return null;
  const [year, month, day] = baseDate.split("-").map(Number);
  const date = new Date(year, month - 1, day + offsetDays);
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function buildBuiltinTaskTemplates(isZh: boolean): BuiltinTaskTemplate[] {
  if (isZh) {
    return [
      {
        id: "builtin:fitness_weekly",
        key: "fitness_weekly",
        category: "fitness",
        name: "一周健身训练计划（三分化 + 有氧）",
        description: "覆盖上肢推、上肢拉、下肢与核心、有氧恢复及周末体态复盘，按基准日期自动排布 7 天",
        icon: "dumbbell",
        color: "#ef4444",
        items: [
          {
            title: "一周健身训练计划",
            description: "训练前动态热身 10 分钟，练后静态拉伸 10 分钟；记录每组重量与体感，循序渐进递增负荷。",
            priority: 3,
            relativeDueDays: 6,
            parentIndex: null,
            sortOrder: 0,
          },
          {
            title: "Day 1 · 上肢推训练（胸 / 肩 / 三头）",
            description: "卧推或俯卧撑 4×8-12、哑铃推举 3×10-12、侧平举 3×15、绳索或俯身臂屈伸 3×12。",
            priority: 3,
            relativeDueDays: 0,
            parentIndex: 0,
            sortOrder: 1,
          },
          {
            title: "Day 2 · 轻量有氧与核心激活",
            description: "快走/慢跑/骑行 30 分钟（心率维持轻松对话区间），加平板支撑与死虫式各 3 组。",
            priority: 2,
            relativeDueDays: 1,
            parentIndex: 0,
            sortOrder: 2,
          },
          {
            title: "Day 3 · 上肢拉训练（背 / 二头 / 后束）",
            description: "高位下拉或引体向上 4×8-12、划船 4×10-12、面拉 3×15、哑铃弯举 3×12。",
            priority: 3,
            relativeDueDays: 2,
            parentIndex: 0,
            sortOrder: 3,
          },
          {
            title: "Day 4 · 主动恢复与拉伸放松",
            description: "泡沫轴放松背腿与肩颈 15 分钟，保证 7-8 小时睡眠，补充足量饮水。",
            priority: 1,
            relativeDueDays: 3,
            parentIndex: 0,
            sortOrder: 4,
          },
          {
            title: "Day 5 · 下肢与核心训练（臀 / 腿 / 腹）",
            description: "深蹲或腿举 4×8-10、罗马尼亚硬拉 4×10、箭步蹲 3×12/侧、卷腹或悬垂举腿 3×15。",
            priority: 3,
            relativeDueDays: 4,
            parentIndex: 0,
            sortOrder: 5,
          },
          {
            title: "Day 6 · 户外耐力有氧（35-45 分钟）",
            description: "慢跑、游泳、骑行或爬坡快走，保持平稳节奏，提升心肺基础。",
            priority: 2,
            relativeDueDays: 5,
            parentIndex: 0,
            sortOrder: 6,
          },
          {
            title: "Day 7 · 本周训练复盘与体重体围记录",
            description: "晨起空腹记录体重/腰围，回顾本周出勤率与动作进步，调整下周负荷。",
            priority: 2,
            relativeDueDays: 6,
            parentIndex: 0,
            sortOrder: 7,
          },
        ],
      },
      {
        id: "builtin:diet_weekly",
        key: "diet_weekly",
        category: "diet",
        name: "一周健康饮食与备餐计划",
        description: "包含食材采购、集中备餐、工作日高蛋白三餐执行与周末复盘，适合减脂或规律控糖",
        icon: "utensils",
        color: "#06b6d4",
        items: [
          {
            title: "一周健康饮食与备餐计划",
            description: "核心原则：每餐保证优质蛋白 + 复合主食 + 充足蔬菜，每日饮水 1.8-2.2L，减少精制糖与重油外卖。",
            priority: 3,
            relativeDueDays: 6,
            parentIndex: null,
            sortOrder: 0,
          },
          {
            title: "采购本周食材清单",
            description: "蛋白：鸡蛋、鸡胸/去皮鸡腿、鱼虾、牛肉、嫩豆腐、无糖酸奶；主食：燕麦、全麦、糙米、红薯/玉米；蔬果：西兰花、菠菜、番茄、黄瓜、蓝莓/苹果。",
            priority: 3,
            relativeDueDays: 0,
            parentIndex: 0,
            sortOrder: 1,
          },
          {
            title: "集中备餐预处理（分装 2-3 天份）",
            description: "清洗切配蔬菜、腌制鸡胸/牛肉分装冷藏、提前煮好杂粮饭或蒸红薯，降低工作日做饭阻力。",
            priority: 3,
            relativeDueDays: 0,
            parentIndex: 0,
            sortOrder: 2,
          },
          {
            title: "周初执行 · 高蛋白早餐 + 清淡午餐",
            description: "早餐鸡蛋+燕麦/全麦+无糖豆浆；午餐控制精制碳水，优先清蒸/烤/少油炒。",
            priority: 2,
            relativeDueDays: 1,
            parentIndex: 0,
            sortOrder: 3,
          },
          {
            title: "周中补货 · 补充新鲜绿叶菜与低糖水果",
            description: "检查冰箱余量，补买容易损耗的叶菜和酸奶，避免后半周被迫点高油外卖。",
            priority: 2,
            relativeDueDays: 3,
            parentIndex: 0,
            sortOrder: 4,
          },
          {
            title: "后半周执行 · 晚餐控碳与戒夜宵",
            description: "晚餐以鱼虾/豆腐/瘦肉配深色蔬菜为主，睡前 3 小时停止进食，口渴优先喝温水。",
            priority: 2,
            relativeDueDays: 4,
            parentIndex: 0,
            sortOrder: 5,
          },
          {
            title: "周末复盘 · 记录饮食感受与下周微调",
            description: "总结本周最易坚持的 2-3 道快手菜，记录饱腹感与体重趋势，更新下周采购清单。",
            priority: 2,
            relativeDueDays: 6,
            parentIndex: 0,
            sortOrder: 6,
          },
        ],
      },
    ];
  }

  return [
    {
      id: "builtin:fitness_weekly",
      key: "fitness_weekly",
      category: "fitness",
      name: "Weekly Workout Plan (PPL + Cardio)",
      description: "7-day push/pull/legs split with Zone-2 cardio, mobility recovery, and Sunday check-in",
      icon: "dumbbell",
      color: "#ef4444",
      items: [
        {
          title: "Weekly Workout Plan",
          description: "Warm up for 10 min before each session and stretch 10 min after. Log weights and RPE for steady progression.",
          priority: 3,
          relativeDueDays: 6,
          parentIndex: null,
          sortOrder: 0,
        },
        {
          title: "Day 1 · Upper Push (Chest / Shoulders / Triceps)",
          description: "Bench press or push-ups 4×8-12, dumbbell overhead press 3×10-12, lateral raises 3×15, triceps pushdowns 3×12.",
          priority: 3,
          relativeDueDays: 0,
          parentIndex: 0,
          sortOrder: 1,
        },
        {
          title: "Day 2 · Zone-2 Cardio & Core Stability",
          description: "30 min brisk walk, jog, or cycling at conversational pace, plus 3 sets of planks and dead bugs.",
          priority: 2,
          relativeDueDays: 1,
          parentIndex: 0,
          sortOrder: 2,
        },
        {
          title: "Day 3 · Upper Pull (Back / Biceps / Rear Delts)",
          description: "Lat pulldowns or pull-ups 4×8-12, rows 4×10-12, face pulls 3×15, dumbbell curls 3×12.",
          priority: 3,
          relativeDueDays: 2,
          parentIndex: 0,
          sortOrder: 3,
        },
        {
          title: "Day 4 · Active Recovery & Mobility",
          description: "15 min foam rolling and hip/thoracic mobility, prioritize 7–8 hours of sleep and hydration.",
          priority: 1,
          relativeDueDays: 3,
          parentIndex: 0,
          sortOrder: 4,
        },
        {
          title: "Day 5 · Lower Body & Core (Glutes / Legs / Abs)",
          description: "Squats or leg press 4×8-10, Romanian deadlifts 4×10, lunges 3×12/side, hanging leg raises or crunches 3×15.",
          priority: 3,
          relativeDueDays: 4,
          parentIndex: 0,
          sortOrder: 5,
        },
        {
          title: "Day 6 · Endurance Cardio (35–45 min)",
          description: "Easy run, swim, bike ride, or incline walk at a steady aerobic effort.",
          priority: 2,
          relativeDueDays: 5,
          parentIndex: 0,
          sortOrder: 6,
        },
        {
          title: "Day 7 · Weekly Review & Body Metrics",
          description: "Log morning weight/measurements, review completed sessions, and adjust next week's targets.",
          priority: 2,
          relativeDueDays: 6,
          parentIndex: 0,
          sortOrder: 7,
        },
      ],
    },
    {
      id: "builtin:diet_weekly",
      key: "diet_weekly",
      category: "diet",
      name: "Weekly Healthy Meal & Prep Plan",
      description: "Covers grocery shopping, batch meal prep, weekday balanced meals, and weekend review",
      icon: "utensils",
      color: "#06b6d4",
      items: [
        {
          title: "Weekly Healthy Meal & Prep Plan",
          description: "Core rule: lean protein + complex carbs + generous vegetables at each meal, 2L water daily, minimal added sugar.",
          priority: 3,
          relativeDueDays: 6,
          parentIndex: null,
          sortOrder: 0,
        },
        {
          title: "Shop Weekly Groceries",
          description: "Protein: eggs, chicken, fish/shrimp, tofu, Greek yogurt. Carbs: oats, brown rice, sweet potatoes, whole-grain bread. Produce: broccoli, spinach, tomatoes, berries.",
          priority: 3,
          relativeDueDays: 0,
          parentIndex: 0,
          sortOrder: 1,
        },
        {
          title: "Batch Meal Prep (First 2–3 Days)",
          description: "Wash/chop vegetables, marinate proteins in portioned boxes, and cook whole grains ahead of busy workdays.",
          priority: 3,
          relativeDueDays: 0,
          parentIndex: 0,
          sortOrder: 2,
        },
        {
          title: "Early Week · High-Protein Breakfast & Clean Lunch",
          description: "Pair eggs/yogurt with oats or whole grains for breakfast; favor steamed, baked, or lightly sautéed lunches.",
          priority: 2,
          relativeDueDays: 1,
          parentIndex: 0,
          sortOrder: 3,
        },
        {
          title: "Mid-Week Restock · Fresh Greens & Snacks",
          description: "Refill perishable leafy greens, fruit, and yogurt to stay consistent through Friday.",
          priority: 2,
          relativeDueDays: 3,
          parentIndex: 0,
          sortOrder: 4,
        },
        {
          title: "Late Week · Lighter Dinners & No Late Snacking",
          description: "Focus dinner on lean protein and fiber-rich vegetables; finish eating 3 hours before bedtime.",
          priority: 2,
          relativeDueDays: 4,
          parentIndex: 0,
          sortOrder: 5,
        },
        {
          title: "Weekend Review · Refine Next Week's Menu",
          description: "Keep your 2–3 easiest go-to meals, note energy levels and hunger cues, and update next week's grocery list.",
          priority: 2,
          relativeDueDays: 6,
          parentIndex: 0,
          sortOrder: 6,
        },
      ],
    },
  ];
}

export async function applyBuiltinTaskTemplate(
  template: BuiltinTaskTemplate,
  options: {
    projectId?: string | null;
    parentId?: string | null;
    baseDate?: string | null;
  },
  createTask: (data: Partial<Task>) => Promise<Task>,
): Promise<{ createdTasks: Task[]; count: number }> {
  const createdByIndex = new Map<number, string>();
  const createdTasks: Task[] = [];
  const indexed = template.items
    .map((item, originalIndex) => ({ item, originalIndex }))
    .sort((a, b) => a.item.sortOrder - b.item.sortOrder || a.originalIndex - b.originalIndex);

  for (const { item, originalIndex } of indexed) {
    const parentId =
      item.parentIndex != null && createdByIndex.has(item.parentIndex)
        ? createdByIndex.get(item.parentIndex)!
        : options.parentId || null;
    const dueDate =
      options.baseDate && typeof item.relativeDueDays === "number"
        ? addLocalDays(options.baseDate, item.relativeDueDays)
        : null;

    const created = await createTask({
      title: item.title,
      description: item.description || "",
      priority: item.priority === 1 || item.priority === 3 ? item.priority : 2,
      dueDate,
      dueAt: null,
      parentId,
      projectId: options.projectId || null,
      sortOrder: item.sortOrder,
    });
    createdByIndex.set(originalIndex, created.id);
    createdTasks.push(created);
  }

  return { createdTasks, count: createdTasks.length };
}
