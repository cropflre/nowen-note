import { IndexeddbPersistence } from "y-indexeddb";
import * as Y from "yjs";
import { api } from "@/lib/api";
import { markdownToPlainText } from "@/lib/contentFormat";
import { enqueue } from "@/lib/offlineQueue";
import { isCurrentlyOffline } from "@/lib/offlineRead";
import { realtime } from "@/lib/realtime";
import { getServerNote } from "@/lib/serverNote";
import { syncNow } from "@/lib/syncEngine";
import { getYjsPersistenceScope } from "@/lib/yjsPersistenceName";
import { isCollabNoteOpen, NowenYjsProvider, type ProviderUser } from "@/lib/yjsProvider";
import { forgetUnsentCollab, hasUnsentCollab, listUnsentCollab, type UnsentCollabNote } from "@/lib/yjsUnsentNotes";
import type { useAppActions } from "@/store/AppContext";

type UpdateList = ReturnType<typeof useAppActions>["updateNoteInList"];

const AT_ONCE = 3;
const ANSWER_LIMIT_MS = 20_000;
const REFUSALS = new Set(["forbidden", "too_large", "invalid"]);
const delivering = new Set<string>();

/**
 * 把协同写下、上次没来得及送出的修改补送给服务器，不必等用户再打开那篇笔记；送到以后列表和离线副本也跟着换。
 * 服务器上那篇已经收不了时，整篇转进普通的待同步队列，由它保留两份或说明原因。
 */
export async function deliverUnsentCollab(user: ProviderUser, updateList?: UpdateList): Promise<void> {
  const waiting = listUnsentCollab(getYjsPersistenceScope(user.userId))
    .filter((note) => !isCollabNoteOpen(note.noteId) && !delivering.has(note.name));
  const work = async () => {
    for (let note = waiting.shift(); note && realtime.isOpen(); note = waiting.shift()) {
      delivering.add(note.name);
      try {
        await deliver(note, user, updateList);
      } catch (error) {
        console.warn("[yjs] 补送没有完成，下次再试:", error);
      } finally {
        delivering.delete(note.name);
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
}

async function deliver({ name, noteId }: UnsentCollabNote, user: ProviderUser, updateList?: UpdateList): Promise<void> {
  let accepted = false;
  try {
    accepted = (await api.getNoteSlim(noteId)).contentFormat === "markdown";
  } catch (error) {
    const { status, code } = error as { status?: number; code?: string };
    // 连不上、登录过期、文件夹还锁着：留着，下次再送。
    if ((status !== 403 && status !== 404) || code === "FOLDER_UNLOCK_REQUIRED") return;
  }
  if (isCollabNoteOpen(noteId)) return;
  const outcome = accepted ? await send(noteId, user) : "refused";
  if (outcome === "delivered") await settle(name, noteId, updateList);
  // 登记已经撤掉：等回音的时候，这篇在本机移入了回收站。
  else if (outcome === "refused" && hasUnsentCollab(name)) await handOverToQueue(name, noteId);
}

/** waiting：没连上或没等到回音，留着下次再送。 */
async function send(noteId: string, user: ProviderUser): Promise<"delivered" | "refused" | "waiting"> {
  const doc = new Y.Doc();
  const provider = new NowenYjsProvider(noteId, user, doc, { inBackground: true });
  const delivered = await provider.deliver(ANSWER_LIMIT_MS);
  const { errorCode } = provider.getDurabilityState();
  provider.destroy();
  doc.destroy();
  if (delivered) return "delivered";
  return errorCode && REFUSALS.has(errorCode) ? "refused" : "waiting";
}

/** 读一次就把离线副本换成服务器上的最新一版。没换成就不撤登记，断网再打开时还能从协同副本里看到。 */
async function settle(name: string, noteId: string, updateList?: UpdateList): Promise<void> {
  const { id, title, contentText, updatedAt, version } = await getServerNote(noteId);
  if (isCurrentlyOffline() || isCollabNoteOpen(noteId)) return;
  forgetUnsentCollab(name);
  updateList?.({ id, title, contentText, updatedAt, version });
}

async function openLocalCopy(name: string) {
  const doc = new Y.Doc();
  const local = new IndexeddbPersistence(name, doc);
  await local.whenSynced;
  return { doc, local, content: doc.getText("content").toString() };
}

/** 本机协同副本里的正文，导出时用。 */
export async function readUnsentText(name: string): Promise<string> {
  const { doc, local, content } = await openLocalCopy(name);
  await local.destroy();
  doc.destroy();
  return content;
}

async function handOverToQueue(name: string, noteId: string): Promise<void> {
  const { doc, local, content } = await openLocalCopy(name);
  if (content) {
    enqueue({
      type: "updateNote",
      noteId,
      url: `/notes/${noteId}`,
      method: "PUT",
      // 版本号不可能对得上：服务器要么拒绝并说明原因，要么判为冲突，两份都留下。
      body: { content, contentText: markdownToPlainText(content), contentFormat: "markdown", version: 0 },
    });
    void syncNow();
  }
  forgetUnsentCollab(name);
  await local.clearData();
  doc.destroy();
}
