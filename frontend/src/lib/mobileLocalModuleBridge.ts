import { isTaskCompletedToday } from "@/components/tasks/taskLifecycle";
import { getTaskComposerContext, isTaskComposerContextCurrent, registerTaskComposerCache, TaskComposerApiError, updateRepeatingTaskOnline } from "./taskComposerApi";
import i18n from "@/i18n";
import { cacheConfirmedNativeTasks } from "./nativeTaskComposerCache";
import { NATIVE_TASK_REPEAT_FIELDS, nativeTaskRepeatRuleJson, nativeTaskRepeatValues } from "./nativeTaskFields";
import type {
  Diary,
  DiaryStats,
  DiaryTimeline,
  FileDetail,
  FileItem,
  FileListResponse,
  FileStats,
  MindMap,
  MindMapFolder,
  MindMapListItem,
  Task,
  TaskFilter,
  TaskStats,
} from "@/types";
import { api } from "./api";
import { getCurrentWorkspace } from "./api.impl";
import { isFlowchartData } from "./diagram/flowData";
import { assertNativeAttachmentSize } from "./attachmentUploadPolicy";
import { parseServerTime } from "./dateTime";
import { assetFileKind } from "./fileExplorerModel";
import { knowledgeTreeApi } from "./knowledgeTreeApi";
import { hideLockedFolderDescendants } from "./knowledgeTreePassword";
import { newLocalId } from "./localRepository";
import { replaceNativeAttachmentUrls } from "./nativeAttachmentPath";
import { parseMindMapDocument } from "./mindMapAppearance";
import { isMobileLocalMode } from "./mobileLocalMode";
import { notifyMobileTaskWidgetChanged } from "./mobileTaskWidgetEvents";
import {
  deleteMobileLocalTaskProject,
  listMobileLocalTaskProjects,
  upsertMobileLocalTaskProject,
} from "./mobileLocalAdvancedTaskBridge";
import { ensureMobileLocalMindMapTree } from "./mobileLocalMindMapTree";
import type { NativeDatabase } from "./nativeDatabase";
import type { NativeLocalRepository } from "./nativeLocalRepository";

type SyncEntityType = "task" | "task_reminder" | "diary" | "mindmap" | "attachment";

function now(): string {
  return new Date().toISOString();
}

function dateKey(value: string): string {
  return value.slice(0, 10);
}

function parseArray<T>(value: unknown): T[] {
  if (Array.isArray(value)) return value as T[];
  if (typeof value !== "string") return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed as T[] : [];
  } catch {
    return [];
  }
}

/** 文件库里的文件挂在一篇归档的「本地文件」笔记名下；没有就先建好，返回它的编号。 */
export async function ensureFileLibraryNote(repository: NativeLocalRepository): Promise<string> {
  const holder = (await repository.notes.list({ includeArchived: true, includeTrashed: true })).find((note) => note.title === "本地文件");
  if (holder) return holder.id;
  let notebookId = (await repository.notebooks.list())[0]?.id;
  if (!notebookId) {
    notebookId = newLocalId();
    await repository.notebooks.create({ id: notebookId, name: "本地文件", icon: "📁" });
  }
  const id = newLocalId();
  await repository.notes.create({ id, notebookId, title: "本地文件", isArchived: 1 });
  return id;
}

export function installMobileLocalModuleBridge(
  repository: NativeLocalRepository,
  db: NativeDatabase,
  userId: string,
): () => void {
  const removeComposerCache = registerTaskComposerCache((tasks, projects) => cacheConfirmedNativeTasks(db, userId, tasks, projects));
  const target = api as unknown as Omit<typeof api, "updateTask" | "toggleTask" | "updateTaskReminder" | "dataFile"> & {
    updateTask: (id: string, patch: Partial<Task>) => Promise<{ task: Task }>;
    toggleTask: (id: string) => Promise<{ task: Task }>;
    updateTaskReminder: (id: string, patch: Record<string, unknown>) => Promise<Record<string, unknown>>;
    dataFile: Omit<typeof api.dataFile, "cleanupOrphans"> & {
      cleanupOrphans: () => Promise<Partial<Awaited<ReturnType<typeof api.dataFile.cleanupOrphans>>>>;
    };
    dataFileCleanupOrphans?: unknown;
  };
  const originals = {
    getTasks: target.getTasks,
    archiveTask: target.archiveTask,
    saveTaskAsNote: target.saveTaskAsNote,
    getTask: target.getTask,
    createTask: target.createTask,
    updateTask: target.updateTask,
    reorderTasks: target.reorderTasks,
    toggleTask: target.toggleTask,
    deleteTask: target.deleteTask,
    stopTaskRecurrence: target.stopTaskRecurrence,
    batchTasks: target.batchTasks,
    getTaskStats: target.getTaskStats,
    getTaskProjects: target.getTaskProjects,
    createTaskProject: target.createTaskProject,
    updateTaskProject: target.updateTaskProject,
    deleteTaskProject: target.deleteTaskProject,
    getTaskTemplates: target.getTaskTemplates,
    getTaskDependencies: target.getTaskDependencies,
    getReminderOverview: target.getReminderOverview,
    getTaskReminders: target.getTaskReminders,
    createTaskReminder: target.createTaskReminder,
    updateTaskReminder: target.updateTaskReminder,
    deleteTaskReminder: target.deleteTaskReminder,
    getHabits: target.getHabits,
    getHabitStats: target.getHabitStats,
    getHabitCheckinLog: target.getHabitCheckinLog,
    getMindMaps: target.getMindMaps,
    getMindMap: target.getMindMap,
    createMindMap: target.createMindMap,
    updateMindMap: target.updateMindMap,
    deleteMindMap: target.deleteMindMap,
    deleteMindMapPermanently: target.deleteMindMapPermanently,
    toggleStarMindMap: target.toggleStarMindMap,
    getMindMapFolders: target.getMindMapFolders,
    createMindMapFolder: target.createMindMapFolder,
    updateMindMapFolder: target.updateMindMapFolder,
    deleteMindMapFolder: target.deleteMindMapFolder,
    moveMindMap: target.moveMindMap,
    postDiary: target.postDiary,
    getDiaryTimeline: target.getDiaryTimeline,
    getDiaryStats: target.getDiaryStats,
    updateDiary: target.updateDiary,
    deleteDiary: target.deleteDiary,
    files: { ...target.files },
    mindMapFiles: target.mindMapFiles,
    mindMapTasks: target.mindMapTasks,
    attachmentFolders: { ...target.attachmentFolders },
    dataFileCleanupOrphans: target.dataFile.cleanupOrphans,
  };

  const enqueue = async (
    entityType: SyncEntityType,
    entityId: string,
    operation: "upsert" | "delete",
    payload?: Record<string, unknown>,
    baseVersion?: string | null,
  ) => {
    if (entityType === "task") notifyMobileTaskWidgetChanged();
    const sync = (await db.query<{ profileId: string; deviceId: string }>(`
      SELECT p.id AS profileId,d.deviceId FROM sync_profiles p
      JOIN sync_devices d ON d.profileId=p.id
      WHERE p.remoteUserId=? ORDER BY p.enabled DESC,p.updatedAt DESC,d.createdAt LIMIT 1
    `,[userId]))[0];
    if (!sync) return;
    const body = payload ? { ...payload, ...(baseVersion ? { baseUpdatedAt: baseVersion } : {}) } : undefined;
    await db.run(`INSERT INTO sync_outbox (
      id,mutationId,profileId,deviceId,scopeKey,entityType,entityId,operation,payload,status,retryCount,createdAt
    ) VALUES (?,?,?,?,?,?,?,?,?,'pending',0,?)`, [
      newLocalId(),newLocalId(),sync.profileId,sync.deviceId,"personal",entityType,entityId,operation,
      body ? JSON.stringify(body) : null,now(),
    ]);
    await repository.sync.requestSync();
  };

  const readTask = async (id: string): Promise<Task | null> => (
    await db.query<Task>("SELECT * FROM tasks WHERE scopeKey='personal' AND id=?", [id])
  )[0] || null;

  const isLocalTaskOverdue = (task: Task, todayKey: string, nowMs: number): boolean => {
    if (task.isCompleted) return false;
    if (task.dueAt) {
      const normalized = task.dueAt.trim().replace(" ", "T");
      if (normalized.includes("T")) {
        const dueMs = new Date(normalized).getTime();
        if (Number.isFinite(dueMs)) return dueMs < nowMs;
      }
    }
    const key = dateKey(task.dueAt || task.dueDate || "");
    return !!key && key < todayKey;
  };

  target.getTasks = async (filter: TaskFilter = "all", noteId?: string, projectId?: string): Promise<Task[]> => {
    const rows = await db.query<Task>("SELECT * FROM tasks WHERE scopeKey='personal' ORDER BY sortOrder,createdAt DESC");
    const nowMs = Date.now();
    const today = dateKey(now());
    const weekEnd = new Date();
    weekEnd.setDate(weekEnd.getDate() + 7);
    const parentTitles = new Map(rows.map((task) => [task.id,task.title]));
    return rows.map((task) => ({...task,parentTitle:(task.parentId ? parentTitles.get(task.parentId) : null) || null})).filter((task) => {
      if (noteId && task.noteId !== noteId) return false;
      if (projectId && task.projectId !== projectId) return false;
      if (filter === "archived") return !!task.archivedAt;
      if (filter === "completed-today") return isTaskCompletedToday(task);
      if (filter !== "history" && task.archivedAt) return false;
      if (filter === "completed") return task.isCompleted === 1;
      if (filter === "today") return !task.isCompleted && dateKey(task.dueAt || task.dueDate || "") === today;
      if (filter === "overdue") return isLocalTaskOverdue(task, today, nowMs);
      if (filter === "week") {
        const due = task.dueAt || task.dueDate;
        return !task.isCompleted && !!due && new Date(due) <= weekEnd;
      }
      return true;
    });
  };
  target.archiveTask = async (id, archived = true) => {
    const result = await repository.archiveTaskTree(id, archived);
    notifyMobileTaskWidgetChanged();
    return result;
  };
  target.saveTaskAsNote = async (id, data) => repository.saveTaskNoteSnapshot(id,data);
  target.getTask = async (id: string) => {
    const task = await readTask(id);
    if (!task) throw new Error("任务不存在");
    return task;
  };
  const createLocalTask = async (data: Partial<Task>, requestId?: string): Promise<Task> => {
    const existing = requestId && await readTask(requestId);
    if (existing) return existing;
    if (requestId && (await db.query("SELECT id FROM task_deletion_tombstones WHERE id=?", [requestId])).length) {
      throw Object.assign(new Error("任务已删除"), { status: 409, code: "TASK_DELETED" });
    }
    if (data.parentId && (await readTask(data.parentId))?.archivedAt) throw new Error("请先恢复已归档任务");
    const createdAt = now();
    const done = data.status === "done" || !!data.isCompleted;
    const task: Task = {
      id:requestId || newLocalId(),userId,workspaceId:null,title:data.title?.trim() || "新任务",
      description:data.description || "",isCompleted:done ? 1 : 0,
      completedAt:done ? (Object.prototype.hasOwnProperty.call(data,"completedAt") ? data.completedAt || null : createdAt) : null,
      priority:data.priority || 2,dueDate:data.dueDate || null,dueAt:data.dueAt || null,startDate:data.startDate || null,
      noteId:data.noteId || null,parentId:data.parentId || null,sortOrder:data.sortOrder || 0,projectId:data.projectId || null,
      status:data.status || (done ? "done" : "todo"),createdAt,updatedAt:createdAt,
      ...Object.fromEntries(NATIVE_TASK_REPEAT_FIELDS.map((field, index) => [field, nativeTaskRepeatValues(data)[index]])),
    };
    await db.run(`INSERT INTO tasks (
      id,scopeKey,workspaceId,userId,title,description,isCompleted,completedAt,priority,dueDate,dueAt,startDate,
      noteId,parentId,sortOrder,projectId,status,createdAt,updatedAt,${NATIVE_TASK_REPEAT_FIELDS.join(",")}
    ) VALUES (?,'personal',NULL,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,${NATIVE_TASK_REPEAT_FIELDS.map(() => "?").join(",")})`, [
      task.id,userId,task.title,task.description,task.isCompleted,task.completedAt,task.priority,task.dueDate,task.dueAt,
      task.startDate,task.noteId,task.parentId,task.sortOrder,task.projectId,task.status,task.createdAt,task.updatedAt,...nativeTaskRepeatValues(task),
    ]);
    await enqueue("task",task.id,"upsert",task as unknown as Record<string, unknown>);
    return task;
  };
  target.createTask = (data) => createLocalTask(data);
  // 个人任务存在本机再同步；团队空间的任务只在服务端，手机上的任务中心显示不了。
  target.mindMapTasks = {
    list: (map) => map.workspaceId ? originals.mindMapTasks.list(map) : target.getTasks("history"),
    create: (map, data) => map.workspaceId ? originals.mindMapTasks.create(map, data) : createLocalTask(data, data.requestId),
    canOpen: (map) => !map.workspaceId,
  };
  target.updateTask = async (id: string, patch: Partial<Task>) => {
    const current = await target.getTask(id) as Task;
    const recurrence = (await db.query<{ action: string }>("SELECT action FROM task_recurrence_state WHERE groupId=? AND scopeKey=?",[current.repeatGroupId || id,`personal:${userId}`]))[0];
    if (recurrence && patch.repeatRule && patch.repeatRule !== "none") throw new Error(i18n.t("taskRemoval.stopped"));
    if (current.archivedAt) throw new Error("请先恢复已归档任务");
    if (patch.parentId && (await readTask(patch.parentId))?.archivedAt) throw new Error("不能移动到已归档任务");
    if (current.repeatRule && current.repeatRule !== "none" && patch.isCompleted !== undefined) {
      const context = getTaskComposerContext();
      if (isMobileLocalMode() || navigator.onLine === false) throw new Error(i18n.t("taskComposer.repeatNeedsOnline"));
      const pending = await db.query("SELECT id FROM sync_outbox WHERE entityType='task' AND entityId=? AND status IN ('pending','inflight','failed') LIMIT 1", [id]);
      if (pending.length) throw new Error(i18n.t("taskComposer.repeatNeedsSync"));
      const result = await updateRepeatingTaskOnline(id, patch);
      let visibleTask = result.task;
      await db.transaction(async tx => {
        const concurrent = await tx.query("SELECT id FROM sync_outbox WHERE entityType='task' AND entityId=? AND status IN ('pending','inflight','failed') LIMIT 1", [id]);
        if (!concurrent.length) await tx.run("UPDATE tasks SET isCompleted=?,status=?,completedAt=?,repeatNextGeneratedId=?,updatedAt=? WHERE scopeKey='personal' AND id=?", [result.task.isCompleted,result.task.status,result.task.completedAt || null,result.task.repeatNextGeneratedId || null,result.task.updatedAt,id]);
        else visibleTask = (await tx.query<Task>("SELECT * FROM tasks WHERE scopeKey='personal' AND id=?", [id]))[0] || result.task;
      });
      if (result.generatedTask) await cacheConfirmedNativeTasks(db, userId, [result.generatedTask]);
      if (!isTaskComposerContextCurrent(context)) throw new TaskComposerApiError("CONTEXT_CHANGED");
      notifyMobileTaskWidgetChanged();
      return { ...result, task: visibleTask };
    }
    const updatedAt = now();
    const task = {
      ...current, ...patch, id, userId, workspaceId: null, updatedAt,
      repeatRuleJson: nativeTaskRepeatRuleJson(patch.repeatRuleJson === undefined ? current.repeatRuleJson : patch.repeatRuleJson),
    };
    if (patch.isCompleted !== undefined && patch.status === undefined) task.status = patch.isCompleted ? "done" : "todo";
    if (patch.status !== undefined && patch.isCompleted === undefined) task.isCompleted = patch.status === "done" ? 1 : 0;
    if (patch.isCompleted !== undefined || patch.status !== undefined) task.completedAt = task.isCompleted ? (current.isCompleted ? current.completedAt || now() : now()) : null;
    await db.run(`UPDATE tasks SET title=?,description=?,isCompleted=?,completedAt=?,priority=?,dueDate=?,dueAt=?,startDate=?,
      noteId=?,parentId=?,sortOrder=?,projectId=?,status=?,updatedAt=?,${NATIVE_TASK_REPEAT_FIELDS.map(field => `${field}=?`).join(",")} WHERE scopeKey='personal' AND id=?`, [
      task.title,task.description,task.isCompleted,task.completedAt,task.priority,task.dueDate,task.dueAt,task.startDate,
      task.noteId,task.parentId,task.sortOrder,task.projectId,task.status,updatedAt,...nativeTaskRepeatValues(task),id,
    ]);
    await enqueue("task",id,"upsert",{...task,recurrenceAction:recurrence?.action} as unknown as Record<string, unknown>,current.updatedAt);
    return { task };
  };
  target.toggleTask = async (id: string) => {
    const current = await target.getTask(id) as Task;
    return target.updateTask(id,{
      isCompleted:current.isCompleted ? 0 : 1,
      status:current.isCompleted ? "todo" : "done",
      completedAt:current.isCompleted ? null : now(),
    });
  };
  target.deleteTask = async (id: string, mode = "single") => {
    const result = await repository.removeTaskOccurrences(id, mode);
    notifyMobileTaskWidgetChanged();
    return result;
  };
  target.stopTaskRecurrence = async (id: string) => {
    const result = await repository.removeTaskOccurrences(id, "stop");
    notifyMobileTaskWidgetChanged();
    return result;
  };
  target.reorderTasks = async (items: Array<{ id: string; sortOrder: number }>) => {
    for (const item of items) await target.updateTask(item.id,{ sortOrder:item.sortOrder });
    return { success:true,affected:items.length };
  };
  target.batchTasks = async (ids: string[], action: "complete" | "delete") => {
    for (const id of ids) {
      if (action === "delete") await target.deleteTask(id);
      else await target.updateTask(id,{ isCompleted:1,status:"done",completedAt:now() });
    }
    return { success:true,affected:ids.length };
  };
  target.getTaskStats = async (): Promise<TaskStats> => {
    const history = await target.getTasks("history") as Task[];
    const tasks = history.filter((task) => !task.archivedAt);
    const nowMs = Date.now();
    const today = dateKey(now());
    return {
      completedToday:history.filter((task) => isTaskCompletedToday(task)).length,archived:history.filter((task) => task.archivedAt).length,
      total:tasks.length,completed:tasks.filter((item) => item.isCompleted).length,
      pending:tasks.filter((item) => !item.isCompleted).length,
      today:tasks.filter((item) => !item.isCompleted && dateKey(item.dueAt || item.dueDate || "") === today).length,
      overdue:tasks.filter((item) => isLocalTaskOverdue(item, today, nowMs)).length,
      week:(await target.getTasks("week") as Task[]).length,
    };
  };
  target.getTaskProjects = async () => {
    if (!isMobileLocalMode() && getCurrentWorkspace() !== "personal") return originals.getTaskProjects();
    return listMobileLocalTaskProjects(db);
  };
  target.createTaskProject = async (data) => {
    const project = await originals.createTaskProject(data);
    if (!project.workspaceId) await upsertMobileLocalTaskProject(db, userId, project);
    return project;
  };
  target.updateTaskProject = async (id, patch) => {
    const project = await originals.updateTaskProject(id, patch);
    if (!project.workspaceId) await upsertMobileLocalTaskProject(db, userId, project);
    return project;
  };
  target.deleteTaskProject = async (id) => {
    const result = await originals.deleteTaskProject(id);
    if (getCurrentWorkspace() === "personal") await deleteMobileLocalTaskProject(db, id);
    return result;
  };
  target.getTaskTemplates = async () => [];
  target.getTaskDependencies = async () => [];
  target.getHabits = async () => [];
  target.getHabitStats = async () => ({ totalCheckins:0,checkinDays:0,currentStreak:0,successCount:0,partialCount:0,failureCount:0,habitCount:0 });
  target.getHabitCheckinLog = async () => [];
  target.getReminderOverview = async () => ({ missed:[],today:[],upcoming:[],disabled:[] });
  target.getTaskReminders = async (taskId: string) => db.query("SELECT * FROM task_reminders WHERE taskId=? ORDER BY offsetMinutes",[taskId]);
  target.createTaskReminder = async (taskId: string, offsetMinutes: number) => {
    const id = newLocalId();const createdAt = now();
    const reminder = { id,taskId,userId,offsetMinutes,enabled:1,lastNotifiedAt:null,snoozedUntil:null,createdAt,updatedAt:createdAt };
    await db.run(`INSERT INTO task_reminders (id,taskId,userId,offsetMinutes,enabled,lastNotifiedAt,snoozedUntil,createdAt,updatedAt)
      VALUES (?,?,?,?,1,NULL,NULL,?,?)`,[id,taskId,userId,offsetMinutes,createdAt,createdAt]);
    await enqueue("task_reminder",id,"upsert",reminder);
    return reminder;
  };
  target.updateTaskReminder = async (id: string, patch: Record<string, unknown>) => {
    const current = (await db.query<Record<string, unknown>>("SELECT * FROM task_reminders WHERE id=?",[id]))[0];
    if (!current) throw new Error("提醒不存在");
    const reminder: Record<string, unknown> = { ...current,...patch,updatedAt:now() };
    await db.run("UPDATE task_reminders SET offsetMinutes=?,enabled=?,snoozedUntil=?,updatedAt=? WHERE id=?",[
      reminder.offsetMinutes,reminder.enabled,reminder.snoozedUntil,reminder.updatedAt,id,
    ]);
    await enqueue("task_reminder",id,"upsert",reminder);
    return reminder;
  };
  target.deleteTaskReminder = async (id: string) => {
    await db.run("DELETE FROM task_reminders WHERE id=?",[id]);await enqueue("task_reminder",id,"delete");return {success:true};
  };

  target.getDiaryTimeline = async (_cursor?: string, limit = 20, range?: Record<string, string>): Promise<DiaryTimeline> => {
    let rows = await db.query<Record<string, unknown>>("SELECT * FROM diaries WHERE scopeKey='personal' ORDER BY createdAt DESC");
    if (range?.from) rows = rows.filter((row) => String(row.createdAt) >= range.from!);
    if (range?.to) rows = rows.filter((row) => String(row.createdAt) <= `${range.to}T23:59:59.999Z`);
    if (range?.mood) rows = rows.filter((row) => row.mood === range.mood);
    if (range?.q) rows = rows.filter((row) => String(row.contentText).toLowerCase().includes(range.q!.toLowerCase()));
    const items = rows.slice(0,limit).map((row) => ({ ...row,images:parseArray<string>(row.images),media:parseArray(row.media),attachments:parseArray(row.attachments) })) as unknown as Diary[];
    // 本地时间线没有接口随附的签名地址，联网时换取；离线时图片本来也加载不了。
    const attachmentIds = items.flatMap((item) => [...item.images, ...item.media.map((m) => m.id), ...(item.attachments || []).map((a) => a.id)]);
    await Promise.race([
      Promise.resolve(api.diaryImages?.sign?.([...new Set(attachmentIds)])).catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, 3000)),
    ]);
    return { items,hasMore:rows.length > items.length,nextCursor:null };
  };
  target.getDiaryStats = async (): Promise<DiaryStats> => {
    const rows = await db.query<{ createdAt: string }>("SELECT createdAt FROM diaries WHERE scopeKey='personal'");
    const today = dateKey(now());return {total:rows.length,todayCount:rows.filter((row) => dateKey(row.createdAt) === today).length};
  };
  target.postDiary = async (data: Partial<Diary>): Promise<Diary> => {
    const diary: Diary = { id:newLocalId(),userId,workspaceId:null,contentText:data.contentText || "",mood:data.mood || "",images:data.images || [],media:data.media || [],attachments:data.attachments || [],createdAt:data.createdAt || now() };
    await db.run("INSERT INTO diaries (id,scopeKey,workspaceId,userId,contentText,mood,images,media,attachments,createdAt) VALUES (?,'personal',NULL,?,?,?,?,?,?,?)",[
      diary.id,userId,diary.contentText,diary.mood,JSON.stringify(diary.images),JSON.stringify(diary.media),JSON.stringify(diary.attachments),diary.createdAt,
    ]);
    await enqueue("diary",diary.id,"upsert",diary as unknown as Record<string, unknown>);return diary;
  };
  target.updateDiary = async (id: string, patch: Partial<Diary>): Promise<Diary> => {
    const row = (await db.query<Record<string, unknown>>("SELECT * FROM diaries WHERE id=?",[id]))[0];
    if (!row) throw new Error("记录不存在");
    const diary = { ...row,...patch,id,userId,workspaceId:null,images:patch.images || parseArray(row.images),media:patch.media || parseArray(row.media),attachments:patch.attachments || parseArray(row.attachments) } as unknown as Diary;
    await db.run("UPDATE diaries SET contentText=?,mood=?,images=?,media=?,attachments=?,createdAt=? WHERE id=?",[
      diary.contentText,diary.mood,JSON.stringify(diary.images),JSON.stringify(diary.media),JSON.stringify(diary.attachments),diary.createdAt,id,
    ]);
    await enqueue("diary",id,"upsert",diary as unknown as Record<string, unknown>);return diary;
  };
  target.deleteDiary = async (id: string) => { await db.run("DELETE FROM diaries WHERE id=?",[id]);await enqueue("diary",id,"delete");return {success:true}; };

  // Signed-in tree creation is server-side, so online reads and writes use the same authority.
  const shouldUseRemoteMindMaps = () => !isMobileLocalMode() && navigator.onLine;
  const assertLocalMindMapScope = (workspaceId: string | null = getCurrentWorkspace()) => {
    if (workspaceId && workspaceId !== "personal") throw new Error("本地脑图暂不支持工作区");
  };
  const readMindMap = async (id: string): Promise<MindMap> => {
    const deviceOnly = isMobileLocalMode();
    if (deviceOnly) await ensureMobileLocalMindMapTree(db);
    const map = (await db.query<MindMap>(deviceOnly
      ? `SELECT m.* FROM mindmaps m LEFT JOIN mobile_local_mindmap_tree t ON t.mindmapId=m.id
         WHERE m.scopeKey='personal' AND m.id=? AND COALESCE(t.isDeleted,0)=0`
      : "SELECT * FROM mindmaps WHERE scopeKey='personal' AND id=?",[id]))[0];
    if (!map) throw new Error("思维导图不存在");return map;
  };
  // 手机自带的 SQLite 不一定有 JSON 函数：先用 instr 筛出可能的行，再在 JS 里判断图类型和模板标记。
  const mindMapFlagSource = `CASE WHEN instr(data,'"flowchart"')>0 OR instr(data,'"isTemplate"')>0 THEN data END AS flagSource`;
  const listMindMaps = async (sql: string): Promise<MindMapListItem[]> => (
    await db.query<MindMapListItem & { flagSource?: string | null }>(sql)
  ).map(({ flagSource, ...item }) => {
    const data = parseMindMapDocument(flagSource);
    if (isFlowchartData(data)) item.kind = "flowchart";
    if (data?.isTemplate === true) item.isTemplate = 1;
    return item;
  });
  const listUnsentLocalMindMapIds = async (): Promise<Set<string>> => {
    const rows = await db.query<{ entityId: string; payload?: string | null }>(
      "SELECT entityId, payload FROM sync_outbox WHERE scopeKey='personal' AND entityType='mindmap' AND operation='upsert'",
    );
    const created = new Set<string>();
    for (const row of rows) {
      if (!row.entityId) continue;
      if (!row.payload) {
        created.add(row.entityId);
        continue;
      }
      try {
        const parsed = JSON.parse(row.payload) as { baseUpdatedAt?: unknown };
        if (!parsed || typeof parsed !== "object" || !parsed.baseUpdatedAt) {
          created.add(row.entityId);
        }
      } catch {
        // 无法解析载荷时不放行。
      }
    }
    return created;
  };
  const createOfflineMindMapAccessChecker = async () => {
    const [treeNodes, unsentCreatedIds] = await Promise.all([
      knowledgeTreeApi.listForWorkspace("personal", true).then((res) => res.nodes).catch(() => null),
      listUnsentLocalMindMapIds(),
    ]);
    const byId = treeNodes ? new Map(treeNodes.map((node) => [node.id, node])) : null;
    const byResourceId = treeNodes
      ? new Map(
        treeNodes
          .filter((node) => node.resourceType === "mindmap" && node.isDeleted !== 1)
          .map((node) => [node.resourceId, node]),
      )
      : null;
    const visibleNodeIds = treeNodes
      ? new Set(hideLockedFolderDescendants(treeNodes, new Set()).map((node) => node.id))
      : null;

    return (mindmapId: string): "allowed" | "locked" | "unknown" => {
      if (!treeNodes || !byId || !byResourceId || !visibleNodeIds) {
        return unsentCreatedIds.has(mindmapId) ? "allowed" : "unknown";
      }
      const node = byResourceId.get(mindmapId);
      if (!node) return unsentCreatedIds.has(mindmapId) ? "allowed" : "unknown";
      const visited = new Set<string>([node.id]);
      let parentId = node.parentId;
      while (parentId) {
        if (visited.has(parentId)) return "unknown";
        visited.add(parentId);
        const parent = byId.get(parentId);
        if (!parent) return "unknown";
        if ((parent.resourceType === "notebook" || parent.nodeType === "folder")
          && parent.isPasswordProtected !== 0 && parent.isPasswordProtected !== 1) {
          return "unknown";
        }
        parentId = parent.parentId;
      }
      return visibleNodeIds.has(node.id) ? "allowed" : "locked";
    };
  };
  target.getMindMaps = async (workspaceId?: string | null): Promise<MindMapListItem[]> => {
    if (shouldUseRemoteMindMaps()) return originals.getMindMaps(workspaceId);
    assertLocalMindMapScope(workspaceId);
    if (isMobileLocalMode()) {
      await ensureMobileLocalMindMapTree(db);
      return listMindMaps(`SELECT m.id,m.userId,m.workspaceId,m.title,m.starred,m.folderId,m.createdAt,m.updatedAt,
        ${mindMapFlagSource}
        FROM mindmaps m LEFT JOIN mobile_local_mindmap_tree t ON t.mindmapId=m.id
        WHERE m.scopeKey='personal' AND COALESCE(t.isDeleted,0)=0 ORDER BY m.starred DESC,m.updatedAt DESC`);
    }
    const [maps, checkAccess] = await Promise.all([
      listMindMaps(`SELECT id,userId,workspaceId,title,starred,folderId,createdAt,updatedAt,
        ${mindMapFlagSource}
        FROM mindmaps WHERE scopeKey='personal' ORDER BY starred DESC,updatedAt DESC`),
      createOfflineMindMapAccessChecker(),
    ]);
    return maps.filter((item) => checkAccess(item.id) === "allowed");
  };
  target.getMindMap = async (id) => {
    if (shouldUseRemoteMindMaps()) return originals.getMindMap(id);
    const map = await readMindMap(id);
    if (isMobileLocalMode()) return map;
    const checkAccess = await createOfflineMindMapAccessChecker();
    const verdict = checkAccess(id);
    if (verdict === "locked") {
      throw Object.assign(new Error("请先联网并在目录中解锁思维导图所在的密码文件夹"), {
        status: 403,
        code: "FOLDER_UNLOCK_REQUIRED",
      });
    }
    if (verdict === "unknown") {
      throw new Error("目录密码状态无法确认，请联网刷新目录后重试");
    }
    return map;
  };
  target.createMindMap = async (data: { title?: string; data?: string }, workspaceId?: string | null): Promise<MindMap> => {
    if (shouldUseRemoteMindMaps()) return originals.createMindMap(data, workspaceId);
    assertLocalMindMapScope(workspaceId);
    const createdAt=now();const map:MindMap={id:newLocalId(),userId,workspaceId:null,title:data.title||"无标题导图",data:data.data||JSON.stringify({root:{id:"root",text:"中心主题",children:[]}}),createdAt,updatedAt:createdAt};
    await db.run("INSERT INTO mindmaps (id,scopeKey,workspaceId,userId,title,data,starred,folderId,createdAt,updatedAt) VALUES (?,'personal',NULL,?,?,?,0,NULL,?,?)",[map.id,userId,map.title,map.data,createdAt,createdAt]);
    await enqueue("mindmap",map.id,"upsert",map as unknown as Record<string, unknown>);return map;
  };
  target.updateMindMap = async (id, patch): Promise<MindMap> => {
    if (shouldUseRemoteMindMaps()) return originals.updateMindMap(id, patch);
    const {expectedUpdatedAt,...changes}=patch;
    const current=await readMindMap(id);
    // 和服务端同样的版本检查：编辑期间后台同步可能已经写入了别的设备的修改。
    if (expectedUpdatedAt && expectedUpdatedAt !== current.updatedAt) {
      throw Object.assign(new Error("思维导图已在其他窗口更新，请重新加载后再保存"), { status: 409, code: "MINDMAP_CONFLICT" });
    }
    const map={...current,...changes,id,userId,workspaceId:null,updatedAt:now()};
    await db.run("UPDATE mindmaps SET title=?,data=?,updatedAt=? WHERE id=?",[map.title,map.data,map.updatedAt,id]);
    await enqueue("mindmap",id,"upsert",map as unknown as Record<string, unknown>,current.updatedAt);return map;
  };
  target.deleteMindMap = async (id:string)=>{
    if (shouldUseRemoteMindMaps()) return originals.deleteMindMap(id);
    if (isMobileLocalMode()) {
      await readMindMap(id);
      await db.run(`INSERT INTO mobile_local_mindmap_tree (mindmapId,isDeleted) VALUES (?,1)
        ON CONFLICT(mindmapId) DO UPDATE SET isDeleted=1`,[id]);
      return {success:true};
    }
    await db.run("DELETE FROM mindmaps WHERE id=?",[id]);await enqueue("mindmap",id,"delete");return {success:true};
  };
  target.deleteMindMapPermanently = async (id:string)=>{
    if (!isMobileLocalMode()) return originals.deleteMindMapPermanently(id);
    await ensureMobileLocalMindMapTree(db);
    const deleted = (await db.query<{ isDeleted: number }>(
      "SELECT isDeleted FROM mobile_local_mindmap_tree WHERE mindmapId=?", [id],
    ))[0];
    if (!deleted?.isDeleted) throw new Error("请先将脑图移入回收站");
    await db.transaction(async (tx) => {
      await tx.run("DELETE FROM mindmaps WHERE id=? AND userId=? AND scopeKey='personal'", [id,userId]);
      await tx.run("DELETE FROM mobile_local_mindmap_tree WHERE mindmapId=?", [id]);
    });
    return {success:true};
  };
  target.toggleStarMindMap = async (id: string) => {
    if (shouldUseRemoteMindMaps()) return originals.toggleStarMindMap(id);
    const current = await readMindMap(id);
    await db.run("UPDATE mindmaps SET starred=CASE starred WHEN 1 THEN 0 ELSE 1 END WHERE id=?", [id]);
    return { ...current, starred: (current as MindMap & { starred?: number }).starred ? 0 : 1 };
  };
  target.getMindMapFolders = async ():Promise<MindMapFolder[]> => db.query("SELECT *,0 AS mindmapCount FROM mindmap_folders WHERE scopeKey='personal' ORDER BY sortOrder,createdAt");
  target.createMindMapFolder = async (data:Partial<MindMapFolder>)=>{const createdAt=now();const folder={id:newLocalId(),userId,workspaceId:null,parentId:data.parentId||null,name:data.name||"新建文件夹",sortOrder:data.sortOrder||0,createdAt,updatedAt:createdAt};await db.run("INSERT INTO mindmap_folders (id,scopeKey,workspaceId,userId,parentId,name,sortOrder,createdAt,updatedAt) VALUES (?,'personal',NULL,?,?,?,?,?,?)",[folder.id,userId,folder.parentId,folder.name,folder.sortOrder,createdAt,createdAt]);return folder;};
  target.updateMindMapFolder = async (id:string,patch:Partial<MindMapFolder>)=>{const current=(await db.query<MindMapFolder>("SELECT * FROM mindmap_folders WHERE id=?",[id]))[0];const folder={...current,...patch,updatedAt:now()};await db.run("UPDATE mindmap_folders SET parentId=?,name=?,sortOrder=?,updatedAt=? WHERE id=?",[folder.parentId,folder.name,folder.sortOrder,folder.updatedAt,id]);return folder;};
  target.deleteMindMapFolder = async (id:string)=>{await db.run("UPDATE mindmaps SET folderId=NULL WHERE folderId=?",[id]);await db.run("DELETE FROM mindmap_folders WHERE id=?",[id]);return {success:true};};
  target.moveMindMap = async (id:string,folderId:string|null)=>{await db.run("UPDATE mindmaps SET folderId=?,updatedAt=? WHERE id=?",[folderId,now(),id]);return readMindMap(id);};

  const assertPersonalFileScope = () => {
    if (getCurrentWorkspace() !== "personal") throw Object.assign(new Error("Native 文件中心暂不支持工作区文件，请切回个人空间或在网页端操作"), { code: "MOBILE_WORKSPACE_FILES_UNSUPPORTED" });
  };
  /** 默认只列手机上有内容的；includeMissing 时带上还没下载到手机的。 */
  const fileRows = async (includeMissing = false): Promise<Array<Record<string, unknown>>> => {
    assertPersonalFileScope();
    return db.query(`SELECT a.*,n.title AS noteTitle,n.notebookId,n.isTrashed,n.isArchived AS noteIsArchived,b.name AS notebookName,b.icon AS notebookIcon
    FROM attachments a LEFT JOIN notes n ON n.scopeKey=a.scopeKey AND n.id=a.noteId
    LEFT JOIN notebooks b ON b.scopeKey=n.scopeKey AND b.id=n.notebookId
    WHERE a.scopeKey='personal' ${includeMissing ? "" : "AND a.available=1 "}AND a.assetTrashedAt IS NULL`);
  };
  /** 从文件页上传的：服务器都挂在「文件管理（自动）/未归档文件」下，手机挂在归档的「本地文件」下。 */
  const isManualUpload = (row: Record<string, unknown>) => row.noteTitle === "未归档文件"
    ? row.notebookName === "文件管理（自动）" : row.noteTitle === "本地文件" && Boolean(row.noteIsArchived);
  /** 与服务器的“未引用”同一口径：笔记（含回收站）和脑图都没用到，并且放了一天以上。 */
  const unreferencedRows = async (rows: Array<Record<string, unknown>>) => {
    const ids = new Set((await db.query<{ id: string }>(`SELECT a.id FROM attachments a WHERE a.scopeKey='personal'
      AND NOT EXISTS (SELECT 1 FROM notes n WHERE n.scopeKey='personal' AND n.id=a.noteId AND n.content LIKE '%'||a.id||'%')
      AND NOT EXISTS (SELECT 1 FROM mindmaps m WHERE m.scopeKey='personal' AND m.data LIKE '%'||a.id||'%')`)).map(({ id }) => id));
    // 所属笔记没用到的，可能被别的笔记用到。分批在库里截出附件地址后面那一段，正文不必传到网页里，也不会一直占着数据库。
    // 先用 LIKE 筛：长正文里没有要找的字时，它比 instr 快好几倍。
    const last = (await db.query<{ last: number | null }>("SELECT max(rowid) AS last FROM notes"))[0]?.last ?? 0;
    for (let from = 0; ids.size && from < last; from += 200) {
      const tails = await db.query<{ tail: string }>(`WITH RECURSIVE rest(t) AS (
        SELECT substr(content,instr(content,'/attachments/')+13) FROM notes
          WHERE rowid>? AND rowid<=? AND scopeKey='personal' AND content LIKE '%/attachments/%'
        UNION ALL SELECT substr(t,instr(t,'/attachments/')+13) FROM rest WHERE t LIKE '%/attachments/%'
      ) SELECT DISTINCT substr(t,1,53) AS tail FROM rest`, [from, from + 200]);
      // 旧版写进正文的本机路径，编号前面多一段 16 位的账号标识。
      for (const { tail } of tails) for (const id of ids) if (tail.startsWith(id) || tail.startsWith(id, 17)) ids.delete(id);
    }
    const dayAgo = Date.now() - 86_400_000;
    return rows.filter((row) => ids.has(String(row.id)) && (parseServerTime(String(row.createdAt))?.getTime() ?? 0) <= dayAgo);
  };
  const noteReferences = async (noteId: string): Promise<Set<string>> => {
    const note = (await db.query<{ content: string | null }>("SELECT content FROM notes WHERE scopeKey='personal' AND id=?", [noteId]))[0];
    return new Set(Array.from(replaceNativeAttachmentUrls(note?.content || "").matchAll(/\/(?:api|publicapi)\/attachments\/([\w-]+)/g), (match) => match[1].toLowerCase()));
  };
  const toFileItem = async (row:Record<string,unknown>):Promise<FileItem> => ({
    id:String(row.id),filename:String(row.filename),mimeType:String(row.mimeType),size:Number(row.size)||0,createdAt:String(row.createdAt),
    category:String(row.mimeType).startsWith("image/")?"image":"file",url:await repository.attachments.resolveUrl(String(row.id)) || (Number(row.available) === 0 ? `/api/attachments/${row.id}` : "about:blank"),
    hash:typeof row.hash === "string"?row.hash:null,folderId:null,folderName:null,
    primaryNote:row.noteId?{id:String(row.noteId),title:String(row.noteTitle||""),notebookId:row.notebookId?String(row.notebookId):null,notebookName:row.notebookName?String(row.notebookName):null,notebookIcon:row.notebookIcon?String(row.notebookIcon):null,isTrashed:Number(row.isTrashed)||0}:null,
  });
  const unsupportedOrganization = async () => { throw Object.assign(new Error("File tags and smart folders are not available in Native mode yet."), { code: "MOBILE_ASSET_ORGANIZATION_UNSUPPORTED" }); };
  const unsupportedVisualTools = async () => {
    assertPersonalFileScope();
    throw Object.assign(new Error("Similar-image search and batch rename are unavailable in Native mode. Use the web or desktop file center."), { code: "MOBILE_ASSET_TOOLS_UNSUPPORTED" });
  };
  target.files.tools = { similar: unsupportedVisualTools, batchRename: unsupportedVisualTools };
  target.files.organization = {
    aiPreview: unsupportedOrganization, aiConfirm: unsupportedOrganization, aiSearch: unsupportedOrganization, description: unsupportedOrganization,
    list: async () => ({ supported: false, canManageTags: false, tags: [], smartFolders: [] }),
    get: unsupportedOrganization, createTag: unsupportedOrganization, renameTag: unsupportedOrganization,
    deleteTag: unsupportedOrganization, tagFiles: unsupportedOrganization, saveSmartFolder: unsupportedOrganization, deleteSmartFolder: unsupportedOrganization,
  };
  const unsupportedTrash = async () => {
    assertPersonalFileScope();
    throw Object.assign(new Error("File recycle bin is unavailable in Native mode."), { code: "MOBILE_ASSET_TRASH_UNSUPPORTED" });
  };
  target.files.trash = { list: async () => ({ supported: false, entries: [], total: 0 }), restore: unsupportedTrash, purge: unsupportedTrash, empty: unsupportedTrash };
  target.files.prepareInsert = async (id: string, noteId: string) => {
    assertPersonalFileScope();
    const note = await target.getNote(noteId);
    const row = (await fileRows()).find((item) => item.id === id);
    if (!row || row.userId !== userId || note.userId !== userId || note.workspaceId || note.isTrashed) {
      throw Object.assign(new Error("文件与笔记不属于同一个可编辑空间"), { code: "FILE_SCOPE_MISMATCH" });
    }
    // Keep persisted content portable; the attachment bridge resolves this ID locally.
    return { ...await toFileItem(row), url: `/api/attachments/${id}` };
  };
  target.files.stats = async ():Promise<FileStats>=>{const rows=await fileRows();const uploads=rows.filter(isManualUpload).length;const images=rows.filter((row)=>String(row.mimeType).startsWith("image/"));const files=rows.filter((row)=>!String(row.mimeType).startsWith("image/"));const sum=(items:Array<Record<string,unknown>>)=>items.reduce((total,row)=>total+(Number(row.size)||0),0);const byMime=[...new Set(rows.map((row)=>String(row.mimeType)))].map((mime)=>{const items=rows.filter((row)=>row.mimeType===mime);return {mime,count:items.length,bytes:sum(items)};});return {total:rows.length,totalBytes:sum(rows),images:{count:images.length,bytes:sum(images)},files:{count:files.length,bytes:sum(files)},unreferenced:{count:0,bytes:0},myUploads:{total:uploads,referenced:uploads,unreferenced:0},storage:{mode:"local",driver:"local",source:"default"},byMime};};
  target.files.list = async (params:Record<string,unknown>={}):Promise<FileListResponse>=>{
    if (["tagIds", "minSize", "maxSize", "createdBefore", "referenceState", "duplicateOnly"].some((key) => params[key] !== undefined)) await unsupportedOrganization();
    let rows=await fileRows(!!params.noteId);
    if(params.noteId){const noteId=String(params.noteId),referenced=await noteReferences(noteId);rows=rows.filter((row)=>row.noteId===noteId||referenced.has(String(row.id).toLowerCase()));}
    if(params.filter==="myUploads")rows=rows.filter(isManualUpload);
    if(params.filter==="unreferenced")rows=await unreferencedRows(rows);
    if(params.category)rows=rows.filter((row)=>(String(row.mimeType).startsWith("image/")?"image":"file")===params.category);
    if(params.fileKind)rows=rows.filter((row)=>assetFileKind(String(row.mimeType))===params.fileKind);
    if(params.q)rows=rows.filter((row)=>String(row.filename).toLowerCase().includes(String(params.q).toLowerCase()));
    if(params.folderId)rows=rows.filter((row)=>params.folderId==="__unarchived"?!row.folderId:row.folderId===params.folderId);
    if(params.createdAfter)rows=rows.filter((row)=>Date.parse(String(row.createdAt))>=Date.parse(String(params.createdAfter)));
    if(params.recentDays)rows=rows.filter((row)=>Date.parse(String(row.createdAt))>=Date.now()-Number(params.recentDays)*86400000);
    const sort=String(params.sort||"created_desc");
    rows.sort((left,right)=>{
      const compare=sort.startsWith("size")?Number(left.size)-Number(right.size)
        :sort.startsWith("name")?String(left.filename).localeCompare(String(right.filename))
        :String(left.createdAt).localeCompare(String(right.createdAt));
      return sort.endsWith("_asc")?compare:-compare;
    });
    const page=Math.max(1,Number(params.page)||1),pageSize=Math.min(200,Math.max(1,Number(params.pageSize)||50)),start=(page-1)*pageSize;
    // Resolve Native binary URLs only for this page, never for the complete library.
    const items=await Promise.all(rows.slice(start,start+pageSize).map(toFileItem));
    return {items,total:rows.length,page,pageSize};
  };
  target.files.get = async (id:string):Promise<FileDetail>=>{const row=(await fileRows(true)).find((item)=>item.id===id);if(!row)throw new Error("文件不存在");const item=await toFileItem(row);return {...item,references:item.primaryNote?[{...item.primaryNote,updatedAt:String(row.updatedAt),isPrimary:true}]:[]};};
  target.files.upload = async (file:File):Promise<FileItem>=>{assertPersonalFileScope();if(!isMobileLocalMode())await assertNativeAttachmentSize(file.size);const noteId=await ensureFileLibraryNote(repository);const id=newLocalId();await repository.attachments.save({id,noteId,filename:file.name,mimeType:file.type||"application/octet-stream",blob:file,uploadSource:"file_manager"});return target.files.get(id);};
  // 图在服务端时附件也走服务端；离线或只在本机使用时走本机文件库。
  // 换个名字调用，是因为 lint 会把 use 开头的普通函数当成 React Hook。
  const diagramOnServer = shouldUseRemoteMindMaps;
  const attachLocalFile = async (map: Pick<MindMap, "workspaceId">, id: string): Promise<FileItem> => {
    assertLocalMindMapScope(map.workspaceId);
    const row = (await fileRows()).find((item) => item.id === id && item.userId === userId);
    if (!row) throw Object.assign(new Error("文件不存在"), { code: "FILE_NOT_FOUND" });
    return toFileItem(row);
  };
  target.mindMapFiles = {
    list: (map, params) => diagramOnServer()
      ? originals.files.list({ ...params, workspaceId: map.workspaceId || "personal" })
      : target.files.list(params),
    get: (id) => diagramOnServer() ? originals.files.get(encodeURIComponent(id)) : target.files.get(id),
    upload: async (map, file) => {
      if (!diagramOnServer()) return attachLocalFile(map, (await target.files.upload(file)).id);
      const { id } = await originals.files.upload(file, { workspaceId: map.workspaceId || "personal" });
      return originals.mindMapFiles.attach(map, id);
    },
    attach: (map, id) => diagramOnServer() ? originals.mindMapFiles.attach(map, id) : attachLocalFile(map, id),
  };
  const assertSafeFileDeletion = async (id: string) => {
    assertPersonalFileScope();
    if (!isMobileLocalMode()) throw Object.assign(new Error("同步模式暂不支持文件永久删除，请在服务端文件中心检查引用后操作"), { code: "MOBILE_SYNC_FILE_DELETE_UNSUPPORTED" });
    const references = await db.query("SELECT id FROM notes WHERE content LIKE ? LIMIT 1", [`%${id}%`]);
    if (references.length) throw Object.assign(new Error("文件仍被笔记使用，请先移除引用（包括回收站中的笔记）"), { code: "FILE_IN_USE" });
  };
  target.files.remove = async (id:string)=>{await assertSafeFileDeletion(id);await repository.attachments.remove(id);return {success:true};};
  target.files.batchRemove = async (ids:string[])=>{const failed:Array<{id:string;reason:string}>=[];let deleted=0;for(const id of ids){try{await target.files.remove(id);deleted+=1;}catch(error){failed.push({id,reason:error instanceof Error?error.message:"删除失败"});}}return {success:failed.length===0,deleted,failed};};
  target.files.rename = async (id:string,filename:string)=>{assertPersonalFileScope();await db.run("UPDATE attachments SET filename=?,updatedAt=? WHERE id=?",[filename,now(),id]);const row=(await db.query<Record<string,unknown>>("SELECT * FROM attachments WHERE id=?",[id]))[0];if(row)await enqueue("attachment",id,"upsert",row);return {success:true,filename};};
  target.files.remove = unsupportedTrash;
  target.files.batchRemove = unsupportedTrash;
  target.attachmentFolders.list = async()=>({folders:[]});
  target.dataFile.cleanupOrphans = async()=>({totalRemovedItems:0,totalFreedBytes:0,removed:{databaseRows:0,contentReferences:0,diskFiles:0}});

  return () => {
    removeComposerCache();
    Object.assign(target, originals);
    target.files = originals.files;
    target.attachmentFolders = originals.attachmentFolders;
    delete target.dataFileCleanupOrphans;
    target.dataFile.cleanupOrphans = originals.dataFileCleanupOrphans;
  };
}
