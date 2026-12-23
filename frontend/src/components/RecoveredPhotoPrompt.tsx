import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Trash2, Upload, X } from "lucide-react";
import { confirm } from "@/components/ui/confirm";
import { findActiveEditorDropTarget } from "@/lib/mediaExperience";
import { listenMediaUploadLifecycle } from "@/lib/mediaUploadLifecycle";
import {
  finishRecoveredPhoto, loadRecoveredPhoto, offerRecoveredPhotoToDiary, readRecoveredPhotos, recoveredPhotoUrl, type RecoveredPhoto,
} from "@/lib/recoveredPhotos";
import { toast } from "@/lib/toast";

/** 拍照时应用被系统关闭后，提供恢复插入的入口。照片插入成功之前一直保留。 */
export default function RecoveredPhotoPrompt({ onInsert }: { onInsert: (file: File) => void }) {
  const { t } = useTranslation();
  const [photos, setPhotos] = useState<RecoveredPhoto[]>([]);
  const inserting = useRef(new Map<File | Blob, RecoveredPhoto>());
  const dismissed = useRef(false);

  useEffect(() => {
    const read = () => void readRecoveredPhotos().then((found) => setPhotos(dismissed.current ? [] : found)).catch(() => undefined);
    read();
    // 应用重新打开后才登录或换账号时，再看一次有没有这个账号的照片。
    window.addEventListener("nowen:token-changed", read);
    return () => window.removeEventListener("nowen:token-changed", read);
  }, []);

  const finish = async (photo: RecoveredPhoto) => {
    await finishRecoveredPhoto(photo);
    setPhotos((previous) => previous.filter((item) => item.name !== photo.name));
  };

  useEffect(() => listenMediaUploadLifecycle((detail) => {
    const photo = inserting.current.get(detail.file);
    if (!photo || detail.phase !== "success") return;
    inserting.current.delete(detail.file);
    void finish(photo).catch(() => undefined);
  }), []);

  const photo = photos[0];
  if (!photo) return null;

  const insert = async () => {
    try {
      const file = await loadRecoveredPhoto(photo);
      inserting.current.set(file, photo);
      if (offerRecoveredPhotoToDiary(file)) return;
      if (findActiveEditorDropTarget(document)) onInsert(file);
      else toast.info(t("mediaSheet.recoverOpenNote"));
    } catch { toast.error(t("mediaSheet.recoverFailed")); }
  };
  const remove = async () => {
    if (await confirm({ title: t("mediaSheet.recoverDelete"), description: t("mediaSheet.recoverDeleteHint"), danger: true })) {
      await finish(photo).catch(() => toast.error(t("mediaSheet.recoverFailed")));
    }
  };

  return (
    <section
      role="status"
      data-nowen-media-sheet="recovered-photo"
      className="fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+4.5rem)] z-[180] mx-auto max-w-md rounded-2xl border border-app-border bg-app-elevated p-3 shadow-2xl"
    >
      <div className="flex items-start gap-3">
        <img src={recoveredPhotoUrl(photo)} alt="" className="h-14 w-14 shrink-0 rounded-lg bg-app-hover object-cover" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-tx-primary">{t("mediaSheet.recoverTitle", { count: photos.length })}</p>
          <p className="mt-0.5 text-xs text-tx-secondary">{t("mediaSheet.recoverHint")}</p>
        </div>
        <button type="button" onClick={() => { dismissed.current = true; setPhotos([]); }} aria-label={t("common.close")} className="rounded-lg p-2 text-tx-secondary active:bg-app-hover"><X size={18} /></button>
      </div>
      <div className="mt-3 flex gap-2">
        <button type="button" onClick={() => void remove()} className="flex h-11 flex-1 items-center justify-center gap-2 rounded-xl border border-app-border text-sm text-tx-secondary active:bg-app-hover"><Trash2 size={16} /> {t("mediaSheet.recoverDelete")}</button>
        <button type="button" onClick={() => void insert()} className="flex h-11 flex-[1.5] items-center justify-center gap-2 rounded-xl bg-accent-primary text-sm font-medium text-white"><Upload size={16} /> {t("mediaSheet.recoverInsert")}</button>
      </div>
    </section>
  );
}
