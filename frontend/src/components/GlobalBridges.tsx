import { lazy } from "react";
import { SilentLazyMount } from "./SilentChunkBoundary";
import NoteIconBridge from "./NoteIconBridge";
import EmbedPasswordBridge from "./EmbedPasswordBridge";
import MediaExperienceBridge from "./MediaExperienceBridge";
import CameraCaptureBridge from "./CameraCaptureBridge";
import VoiceRecorderSheet from "./VoiceRecorderSheet";
import EditorImageTransformBridge from "./EditorImageTransformBridge";
import ImageClipboardBridge from "./ImageClipboardBridge";
import MarkdownMobileViewControlsBridge from "./MarkdownMobileViewControlsBridge";
import DockerUpdateCenter from "./DockerUpdateCenter";
import TwoFactorLoginChallengeCenter from "./TwoFactorLoginChallengeCenter";
import DeferredGlobalFeatureCentersMount from "./DeferredGlobalFeatureCentersMount";
import SiyuanRichTextCalloutBridge from "./SiyuanRichTextCalloutBridge";
import InlineCommentBridge from "./InlineCommentBridge";
import { isDesktop } from "@/lib/desktopBridge";
import { isAndroidNativeRuntime, isMobileLocalMode } from "@/lib/mobileLocalMode";
import { isHarmonyNative } from "@/lib/nativeImageSave";

const DesktopUpdateCenter = lazy(() => import("./DesktopUpdateCenter"));
const AndroidHotUpdateCenter = lazy(() => import("./AndroidHotUpdateCenter"));
const AndroidShareImportCenter = lazy(() => import("./AndroidShareImportCenter"));
const HarmonyImageExportCenter = lazy(() => import("./NoteImageExportCenter"));

/**
 * Global event and media bridges are loaded as a separate startup chunk.
 * They stay mounted for the app lifetime, but no longer inflate the login entry bundle.
 * Platform-only centers (Desktop/Android/Harmony) stay lazy so web startups never fetch them.
 */
export default function GlobalBridges() {
  const desktop = isDesktop();
  const androidNative = isAndroidNativeRuntime();
  return (
    <>
      <NoteIconBridge />
      <EmbedPasswordBridge />
      <CameraCaptureBridge />
      <VoiceRecorderSheet />
      <MediaExperienceBridge />
      <EditorImageTransformBridge />
      <ImageClipboardBridge />
      <MarkdownMobileViewControlsBridge />
      {desktop && <SilentLazyMount module="desktop-update-center" Component={DesktopUpdateCenter} />}
      <DockerUpdateCenter />
      {androidNative && <SilentLazyMount module="android-hot-update" Component={AndroidHotUpdateCenter} />}
      <TwoFactorLoginChallengeCenter />
      {androidNative && <SilentLazyMount module="android-share-import" Component={AndroidShareImportCenter} />}
      <DeferredGlobalFeatureCentersMount />
      {isHarmonyNative() && <SilentLazyMount module="harmony-image-export" Component={HarmonyImageExportCenter} />}
      <SiyuanRichTextCalloutBridge />
      {!isMobileLocalMode() && <InlineCommentBridge />}
    </>
  );
}
