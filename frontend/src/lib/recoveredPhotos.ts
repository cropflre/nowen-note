import { Capacitor, registerPlugin } from "@capacitor/core";
import { getAccessToken } from "./authSession";
import { tokenUserId } from "./authTokenIdentity";

/** 打开系统相机后应用被系统回收，已经拍好却没有交回来的照片。 */
export interface RecoveredPhoto {
  name: string;
  path: string;
  size: number;
}

interface CaptureRecoveryPlugin {
  getPending(): Promise<{ photos: RecoveredPhoto[] }>;
  finish(options: { name: string }): Promise<void>;
}

const CaptureRecovery = registerPlugin<CaptureRecoveryPlugin>("CaptureRecovery");
const OWNER_KEY = "nowen-capture-owner";

/** 打开相机前记下是谁在拍，换了账号就不再把照片拿出来。 */
export function rememberCaptureOwner(): void {
  try { localStorage.setItem(OWNER_KEY, tokenUserId(getAccessToken()) ?? ""); } catch { /* 存不下时只是不能恢复 */ }
}

export async function readRecoveredPhotos(): Promise<RecoveredPhoto[]> {
  if (!Capacitor.isNativePlatform() || !Capacitor.isPluginAvailable("CaptureRecovery")) return [];
  const { photos } = await CaptureRecovery.getPending();
  return photos.length && localStorage.getItem(OWNER_KEY) === (tokenUserId(getAccessToken()) ?? "") ? photos : [];
}

export const recoveredPhotoUrl = (photo: RecoveredPhoto): string => Capacitor.convertFileSrc(`file://${photo.path}`);

export async function loadRecoveredPhoto(photo: RecoveredPhoto): Promise<File> {
  const response = await fetch(recoveredPhotoUrl(photo));
  const blob = await response.blob();
  if (blob.size !== photo.size) throw new Error("PHOTO_UNREADABLE");
  return new File([blob], photo.name, { type: "image/jpeg" });
}

export const RECOVERED_PHOTO_EVENT = "nowen:recovered-photo";

/** 正在写说说时由说说的输入框接收，返回 true；否则应插入当前笔记。 */
export const offerRecoveredPhotoToDiary = (file: File): boolean =>
  !window.dispatchEvent(new CustomEvent<File>(RECOVERED_PHOTO_EVENT, { detail: file, cancelable: true }));

/** 已插入或用户删除后调用；手机里的临时照片随之删除。 */
export const finishRecoveredPhoto = (photo: RecoveredPhoto): Promise<void> => CaptureRecovery.finish({ name: photo.name });
