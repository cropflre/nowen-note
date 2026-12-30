import { isConnectionTimeout } from "./aiConnectionTimeout";
import { useSyncExternalStore } from "react";
import { aiProfiles, getAIProfilesScope, type AIProfile, type AvailableAIProfiles, type SharedAIProfile } from "@/lib/aiProfiles";
import { getAccessToken } from "@/lib/authSession";
import { getNonChatModelKind } from "@/lib/chatModelType";
import { isMobileLocalMode } from "@/lib/mobileLocalMode";

export type AIConnectionStatus = "checking" | "available" | "unavailable";

const listeners = new Set<() => void>();
let status: AIConnectionStatus = "checking";
let available = false;
let scope: string | null = null;
let verifiedProfile: string | null = null;
type TestResult = boolean | "timeout";
let slowProfile: string | null = null;
let pendingVerification: { scope: string; profile: string; success: TestResult } | null = null;
let requestVersion = 0;
let checking = false;

function getConnectionScope(): string | null {
  return getAccessToken() && !isMobileLocalMode() ? getAIProfilesScope() : null;
}

function profileKey(profile: AIProfile | SharedAIProfile) {
  const shared = "enabled" in profile;
  return JSON.stringify([
    shared ? "shared" : "personal",
    profile.id,
    profile.provider,
    profile.model,
    shared ? undefined : profile.apiUrl,
    profile.updatedAt,
    "revision" in profile ? profile.revision : undefined,
  ]);
}

function activeChatProfile(directory: AvailableAIProfiles) {
  if (!directory.aiEnabled || directory.unavailable) return null;
  if (directory.active.scope === "shared") {
    const profile = directory.sharedProfiles.find(({ id }) => id === directory.active.id);
    return profile?.enabled && profile.model && !getNonChatModelKind(profile.model) ? profile : null;
  }
  const profile = directory.personalProfiles.find(({ id }) => id === directory.active.id);
  if (!profile?.apiUrl || !profile.model || getNonChatModelKind(profile.model)) return null;
  const hasAuth = profile.apiKeySet || Object.values(profile.customHeaders || {}).some(Boolean)
    || profile.provider === "ollama" || profile.provider === "lmstudio";
  return hasAuth ? profile : null;
}

function publish(next: AIConnectionStatus) {
  const nextAvailable = next === "available";
  if (status === next && available === nextAvailable) return;
  status = next;
  available = nextAvailable;
  listeners.forEach(listener => listener());
}

async function refresh(restart = false) {
  const nextScope = getConnectionScope();
  if (scope !== nextScope) {
    scope = nextScope;
    slowProfile = null;
    verifiedProfile = null;
    if (pendingVerification?.scope !== nextScope) pendingVerification = null;
    requestVersion++;
    checking = false;
    publish(nextScope ? "checking" : "unavailable");
  }
  if (!nextScope) {
    publish("unavailable");
    return;
  }
  if (!restart && checking) return;
  if (restart && status !== "available") {
    publish("checking");
  }

  const version = ++requestVersion;
  checking = true;
  const isCurrent = () => version === requestVersion && nextScope === getConnectionScope();
  const controller = new AbortController();
  const abort = () => controller.abort();
  let timeout = setTimeout(abort, 12_000);
  let probingOllama: string | null = null;

  try {
    const directory = await aiProfiles.available({ activeOnly: true, signal: controller.signal });
    if (!isCurrent()) return;
    if (directory.aiEnabled && directory.localCli?.enabled) {
      // Paid CLI probes are explicit. Never require a valid API profile for a CLI session.
      pendingVerification = null;
      verifiedProfile = null;
      slowProfile = null;
      publish("available");
      return;
    }
    const profile = activeChatProfile(directory);
    const key = profile ? profileKey(profile) : null;
    const explicitResult = pendingVerification?.scope === nextScope && pendingVerification.profile === key
      ? pendingVerification.success
      : undefined;
    pendingVerification = null;
    const alreadyVerified = key !== null && (explicitResult === true || (explicitResult === undefined && key === verifiedProfile));
    if (key !== slowProfile || explicitResult !== undefined) slowProfile = null;
    verifiedProfile = alreadyVerified ? key : null;
    if (alreadyVerified) {
      publish("available");
      return;
    }
    if (!key || explicitResult === false) {
      publish("unavailable");
      return;
    }
    if (profile?.provider === "ollama") {
      probingOllama = key;
      if (explicitResult === "timeout") {
        slowProfile = key;
        publish("available");
        return;
      }
    }
    if (key !== slowProfile) publish("checking");

    clearTimeout(timeout);
    timeout = setTimeout(abort, probingOllama ? 70_000 : 20_000);
    const result = await aiProfiles.testActive(controller.signal);
    if (!isCurrent()) return;
    if (result.success !== true) {
      slowProfile = null;
      verifiedProfile = null;
      publish("unavailable");
      return;
    }
    slowProfile = null;
    verifiedProfile = key;
    publish("available");
  } catch (error) {
    if (isCurrent()) {
      // Allow a configured Ollama profile to be tried without caching a timeout as a successful probe.
      if (probingOllama && (controller.signal.aborted || isConnectionTimeout(error))) {
        slowProfile = probingOllama;
        publish("available");
        return;
      }
      slowProfile = null;
      if (restart || navigator.onLine !== false) {
        verifiedProfile = null;
        publish("unavailable");
      } else if (status === "checking") {
        publish("unavailable");
      }
    }
  } finally {
    clearTimeout(timeout);
    if (version === requestVersion) checking = false;
  }
}

/** Reuse the Settings test when it describes the current saved profile. */
export function rememberAIProfileConnection(profile: AIProfile | SharedAIProfile, success: TestResult) {
  const currentScope = getConnectionScope();
  if (!currentScope) return;
  const key = profileKey(profile);
  pendingVerification = { scope: currentScope, profile: key, success };
  if (!success && currentScope === scope && key === verifiedProfile) {
    verifiedProfile = null;
    publish("unavailable");
  }
}

const recheck = () => void refresh();
const onScopeChanged = () => {
  if (scope !== getConnectionScope()) recheck();
};
const invalidateAndRecheck = () => {
  verifiedProfile = null;
  publish(getConnectionScope() ? "checking" : "unavailable");
  void refresh(true);
};
const onProfilesChanged = () => void refresh(true);
const events = {
  focus: recheck,
  online: recheck,
  storage: onScopeChanged,
  "nowen:token-changed": onScopeChanged,
  "nowen:server-url-changed": onScopeChanged,
  "nowen:mobile-local-mode-changed": onScopeChanged,
  "nowen:ai-manual-enabled-changed": invalidateAndRecheck,
  "nowen:ai-profiles-changed": onProfilesChanged,
};

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    Object.entries(events).forEach(([event, callback]) => window.addEventListener(event, callback));
    recheck();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    Object.entries(events).forEach(([event, callback]) => window.removeEventListener(event, callback));
    scope = null;
    slowProfile = null;
    verifiedProfile = null;
    pendingVerification = null;
    requestVersion++;
    checking = false;
    status = "checking";
    available = false;
  };
}

export function useAIConnectionStatus(): AIConnectionStatus {
  return useSyncExternalStore(subscribe, () => status, () => "unavailable");
}

export function useAIConnectionAvailable(): boolean {
  return useSyncExternalStore(subscribe, () => available, () => false);
}
