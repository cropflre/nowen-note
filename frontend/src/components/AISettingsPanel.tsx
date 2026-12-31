import { isConnectionTimeout } from "@/lib/aiConnectionTimeout";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { motion } from "framer-motion";
import {
  AlertCircle,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  Eye,
  EyeOff,
  Globe,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Share2,
  Sparkles,
  Trash2,
  Users,
  Zap,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { getNonChatModelKind } from "@/lib/chatModelType";
import { rememberAIProfileConnection, useAIConnectionAvailable } from "@/lib/aiConnection";
import PluginPromptPackSettingsSection from "@/components/settings/PluginPromptPackSettingsSection";
import SpeechSettingsPanel from "@/components/SpeechSettingsPanel";
import {
  aiProfiles,
  emitAIProfilesChanged,
  type AIModelOption,
  type AIProfile,
  type AIProfileDraft,
  type OllamaOptions,
  type AIProxyStatus,
  getAIProfilesScope,
  type AvailableAIProfiles,
  type ManagedSharedAIProfile,
  type AIProfileMember,
} from "@/lib/aiProfiles";
import { MobileBackClose } from "@/hooks/useMobileBackClose";

interface ProviderPreset {
  id: string;
  name: string;
  desc: string;
  url: string;
  defaultModel: string;
  needsKey: boolean;
  color: string;
}

const apiKeyConsoles: Record<string, string> = {
  qwen: "https://bailian.console.aliyun.com/cn-beijing/model/settings/api-key",
  doubao: "https://ark.volcengine.com/region:cn-beijing/apikey",
};

export const PROVIDER_PRESETS: ProviderPreset[] = [
  { id: "qwen", name: "通义千问", desc: "DashScope OpenAI 兼容接口", url: "https://dashscope.aliyuncs.com/compatible-mode/v1", defaultModel: "qwen-plus", needsKey: true, color: "from-violet-500 to-blue-500" },
  { id: "openai", name: "OpenAI", desc: "OpenAI 官方接口", url: "https://api.openai.com/v1", defaultModel: "gpt-4o-mini", needsKey: true, color: "from-emerald-500 to-teal-500" },
  { id: "anthropic", name: "Anthropic", desc: "Anthropic Messages 原生接口", url: "https://api.anthropic.com/v1", defaultModel: "", needsKey: true, color: "from-orange-500 to-amber-500" },
  { id: "gemini", name: "Google Gemini", desc: "Gemini OpenAI 兼容接口", url: "https://generativelanguage.googleapis.com/v1beta/openai", defaultModel: "gemini-2.0-flash", needsKey: true, color: "from-blue-500 to-cyan-500" },
  { id: "deepseek", name: "DeepSeek", desc: "DeepSeek 官方接口", url: "https://api.deepseek.com/v1", defaultModel: "deepseek-chat", needsKey: true, color: "from-sky-500 to-indigo-500" },
  { id: "doubao", name: "豆包（火山引擎）", desc: "火山方舟 OpenAI 兼容接口", url: "https://ark.cn-beijing.volces.com/api/v3", defaultModel: "doubao-1.5-pro-32k", needsKey: true, color: "from-orange-500 to-pink-500" },
  { id: "lmstudio", name: "LM Studio", desc: "本地或局域网 OpenAI 兼容服务", url: "http://127.0.0.1:1234/v1", defaultModel: "", needsKey: false, color: "from-cyan-500 to-blue-600" },
  { id: "ollama", name: "Ollama", desc: "本地或局域网模型", url: "http://localhost:11434/v1", defaultModel: "qwen2.5:7b", needsKey: false, color: "from-zinc-500 to-zinc-700" },
  { id: "custom", name: "自定义 API", desc: "任意 OpenAI 兼容服务", url: "", defaultModel: "", needsKey: true, color: "from-purple-500 to-indigo-500" },
];

const DEFAULT_OLLAMA: OllamaOptions = { thinking: "default", timeoutSeconds: 120 };

const EMPTY_DRAFT: AIProfileDraft = {
  name: "",
  provider: "openai",
  apiUrl: "https://api.openai.com/v1",
  apiKey: "",
  customHeaders: {},
  model: "gpt-4o-mini",
};

function getCopy(t: TFunction) {
  return {
    managementHint: t("aiSettingsI18n.profiles.managementHint"),
    disabledMember: t("aiSettingsI18n.profiles.disabledMember"),
    personal: t("aiSettingsI18n.profiles.personal"),
    shared: t("aiSettingsI18n.profiles.shared"),
    manageShared: t("aiSettingsI18n.profiles.manageShared"),
    publish: t("aiSettingsI18n.profiles.publish"),
    provided: t("aiSettingsI18n.profiles.provided"),
    unavailable: t("aiSettingsI18n.profiles.unavailable"),
    sharedHint: t("aiSettingsI18n.profiles.sharedHint"),
    enabled: t("aiSettingsI18n.profiles.enabled"),
    members: t("aiSettingsI18n.profiles.members"),
    noShared: t("aiSettingsI18n.profiles.noShared"),
    noMembers: t("aiSettingsI18n.profiles.noMembers"),
    sharedTest: t("aiSettingsI18n.profiles.sharedTest"),
    sharedDelete: t("aiSettingsI18n.profiles.sharedDelete"),
    publishHint: t("aiSettingsI18n.profiles.publishHint"),
    unsupported: t("aiSettingsI18n.profiles.unsupported"),
    title: t("aiSettingsI18n.profiles.title"),
    description: t("aiSettingsI18n.profiles.description"),
    profiles: t("aiSettingsI18n.profiles.profiles"),
    newProfile: t("aiSettingsI18n.profiles.newProfile"),
    profileName: t("aiSettingsI18n.profiles.profileName"),
    provider: t("aiSettingsI18n.profiles.provider"),
    apiUrl: t("aiSettingsI18n.profiles.apiUrl"),
    apiKey: t("aiSettingsI18n.profiles.apiKey"),
    advancedHeaders: t("aiSettingsI18n.profiles.advancedHeaders"),
    headerName: t("aiSettingsI18n.profiles.headerName"),
    headerValue: t("aiSettingsI18n.profiles.headerValue"),
    addHeader: t("aiSettingsI18n.profiles.addHeader"),
    removeHeader: t("aiSettingsI18n.profiles.removeHeader"),
    duplicateHeader: t("aiSettingsI18n.profiles.duplicateHeader"),
    headerHint: t("aiSettingsI18n.profiles.headerHint"),
    apiUrlHint: t("aiSettingsI18n.profiles.apiUrlHint"),
    model: t("aiSettingsI18n.profiles.model"),
    active: t("aiSettingsI18n.profiles.active"),
    activate: t("aiSettingsI18n.profiles.activate"),
    save: t("aiSettingsI18n.profiles.save"),
    test: t("aiSettingsI18n.profiles.test"),
    delete: t("aiSettingsI18n.profiles.delete"),
    autoModels: t("aiSettingsI18n.profiles.autoModels"),
    fetching: t("aiSettingsI18n.profiles.fetching"),
    fetchModels: t("aiSettingsI18n.profiles.fetchModels"),
    noModels: t("aiSettingsI18n.profiles.noModels"),
    onlyNonChatModels: t("aiSettingsI18n.profiles.onlyNonChatModels"),
    saved: t("aiSettingsI18n.profiles.saved"),
    activated: t("aiSettingsI18n.profiles.activated"),
    testSuccess: t("aiSettingsI18n.profiles.testSuccess"),
    deleteConfirm: t("aiSettingsI18n.profiles.deleteConfirm"),
    atLeastOne: t("aiSettingsI18n.profiles.atLeastOne"),
    loadFailed: t("aiSettingsI18n.profiles.loadFailed"),
    nameRequired: t("aiSettingsI18n.profiles.nameRequired"),
    keyConfigured: t("aiSettingsI18n.profiles.keyConfigured"),
    customModel: t("aiSettingsI18n.profiles.customModel"),
    embeddingHint: t("aiSettingsI18n.profiles.embeddingHint"),
    rerankHint: t("aiSettingsI18n.profiles.rerankHint"),
    goToEmbedding: t("aiSettingsI18n.profiles.goToEmbedding"),
  };
}

function profileToDraft(profile: AIProfile): AIProfileDraft {
  return {
    name: profile.name,
    provider: profile.provider,
    ollama: profile.ollama,
    apiUrl: profile.apiUrl,
    apiKey: profile.apiKey,
    customHeaders: profile.customHeaders || {},
    model: profile.model,
  };
}

export default function AISettingsPanel() {
  const { t } = useTranslation();
  const copy = useMemo(() => getCopy(t), [t]);
  // Keep locale changes from reloading profiles and discarding an unsaved draft.
  const loadFailedCopy = useRef(copy.loadFailed);
  loadFailedCopy.current = copy.loadFailed;
  const aiAvailable = useAIConnectionAvailable();
  const [available, setAvailable] = useState<AvailableAIProfiles | null>(null);
  const [manageShared, setManageShared] = useState(false);
  const [managedProfiles, setManagedProfiles] = useState<ManagedSharedAIProfile[]>([]);
  const [members, setMembers] = useState<AIProfileMember[]>([]);
  const [memberIds, setMemberIds] = useState<string[]>([]);
  const [sharedEnabled, setSharedEnabled] = useState(true);
  const loadSeq = useRef(0);
  const [profiles, setProfiles] = useState<AIProfile[]>([]);
  const [activeProfileId, setActiveProfileId] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<AIProfileDraft>(EMPTY_DRAFT);
  const [models, setModels] = useState<AIModelOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [proxyStatus, setProxyStatus] = useState<AIProxyStatus | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [activating, setActivating] = useState(false);
  const [loadingModels, setLoadingModels] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [modelError, setModelError] = useState("");
  const discoverySeq = useRef(0);

  const selectedProfile = profiles.find((profile) => profile.id === selectedId) || null;
  const providerName = (item: ProviderPreset) => ["qwen", "doubao", "custom"].includes(item.id)
    ? t(`aiSettingsI18n.${item.id}Name`)
    : item.name;
  const preset = PROVIDER_PRESETS.find((item) => item.id === draft.provider) || PROVIDER_PRESETS[PROVIDER_PRESETS.length - 1];
  const needsKey = preset.needsKey;
  const ollama = draft.ollama ?? DEFAULT_OLLAMA;
  const nonChatKind = getNonChatModelKind(draft.model);
  const nonChatHint = nonChatKind === "embedding" ? copy.embeddingHint : nonChatKind === "rerank" ? copy.rerankHint : "";

  const identity = useRef(getAIProfilesScope());
  const preferredSelection = useRef<string | undefined>(undefined);
  const readAvailable = useCallback(() => aiProfiles.available(), []);

  const loadProfiles = useCallback(async (preferredId?: string, shared = manageShared) => {
    preferredId ||= preferredSelection.current;
    const seq = ++loadSeq.current;
    discoverySeq.current++;
    setModels([]); setModelError(""); setModelOpen(false); setLoadingModels(false);
    const scope = getAIProfilesScope();
    setLoading(true);
    try {
      const result = await readAvailable();
      const managed = shared && result.isAdmin ? await aiProfiles.shared.list() : null;
      if (seq !== loadSeq.current || scope !== getAIProfilesScope()) return;
      setAvailable(result);
      if (!result.isAdmin) setManageShared(false);
      if (managed) { setManagedProfiles(managed.profiles); setMembers(managed.members); }
      const rows = managed ? managed.profiles : result.personalProfiles;
      const activeId = result.active.scope === (managed ? "shared" : "personal") ? result.active.id : "";
      setProfiles(rows);
      setActiveProfileId(activeId);
      const target = rows.find((item) => item.id === preferredId) || rows.find((item) => item.id === activeId) || rows[0];
      preferredSelection.current = undefined;
      setSelectedId(target?.id || null);
      setDraft(target ? profileToDraft(target) : { ...EMPTY_DRAFT });
      const sharedTarget = managed?.profiles.find((item) => item.id === target?.id);
      setMemberIds(sharedTarget?.memberIds || []);
      setSharedEnabled(sharedTarget?.enabled ?? true);
    } catch (error) {
      if (seq === loadSeq.current && scope === getAIProfilesScope()) setMessage({ type: "error", text: (error as Error)?.message || loadFailedCopy.current });
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [manageShared, readAvailable]);

  useEffect(() => { void loadProfiles(); return () => { loadSeq.current++; }; }, [loadProfiles]);
  useEffect(() => {
    const refresh = () => {
      const scope = getAIProfilesScope();
      void readAvailable().then((result) => {
        if (scope !== getAIProfilesScope()) return;
        setAvailable(result);
        setActiveProfileId(result.active.scope === (manageShared ? "shared" : "personal") ? result.active.id : "");
      }).catch((error: Error) => { if (scope === getAIProfilesScope()) setMessage({ type: "error", text: error.message }); });
    };
    const reset = () => {
      if (identity.current === getAIProfilesScope()) return;
      identity.current = getAIProfilesScope();
      loadSeq.current++;
      discoverySeq.current++;
      setProxyStatus(null); setAvailable(null); setProfiles([]); setManagedProfiles([]); setMembers([]); setMemberIds([]); setDraft({ ...EMPTY_DRAFT }); setSelectedId(null); setActiveProfileId(""); setMessage(null);
      void loadProfiles();
    };
    window.addEventListener("focus", refresh);
    window.addEventListener("nowen:ai-profiles-changed", refresh);
    window.addEventListener("nowen:token-changed", reset);
    window.addEventListener("nowen:server-url-changed", reset);
    window.addEventListener("nowen:mobile-local-mode-changed", reset);
    window.addEventListener("storage", reset);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("nowen:ai-profiles-changed", refresh);
      window.removeEventListener("nowen:token-changed", reset);
      window.removeEventListener("nowen:server-url-changed", reset);
      window.removeEventListener("nowen:mobile-local-mode-changed", reset);
      window.removeEventListener("storage", reset);
    };
  }, [loadProfiles, manageShared, readAvailable]);
  useEffect(() => {
    let alive = true;
    void aiProfiles.proxyStatus?.().then((status) => {
      if (alive) setProxyStatus(status);
    }).catch(() => {
      // Older versions may not implement this endpoint yet.
      if (alive) setProxyStatus(null);
    });
    return () => { alive = false; };
  }, []);

  const discoverModels = useCallback(async (silent = false) => {
    const seq = ++discoverySeq.current;
    if (manageShared) return;
    if (!draft.apiUrl.trim()) {
      setModels([]);
      setModelError("");
      return;
    }
    if (needsKey && !draft.apiKey.trim() && !selectedProfile?.apiKeySet && !Object.values(draft.customHeaders || {}).some(Boolean)) {
      setModels([]);
      setModelError("");
      return;
    }

    setLoadingModels(true);
    if (!silent) setModelError("");
    try {
      const result = await aiProfiles.discoverModels(draft, selectedId || undefined);
      if (seq !== discoverySeq.current) return;
      const chatModels = result.models.filter((model) => !getNonChatModelKind(model.id));
      setModels(chatModels);
      setModelError(chatModels.length === 0
        ? (result.filteredNonChatCount ? copy.onlyNonChatModels : copy.noModels)
        : "");
      if (chatModels.length > 0 && !draft.model) {
        setDraft((current) => ({ ...current, model: chatModels[0].id }));
      }
    } catch (error) {
      if (seq !== discoverySeq.current) return;
      setModels([]);
      setModelError((error as Error)?.message || copy.noModels);
    } finally {
      if (seq === discoverySeq.current) setLoadingModels(false);
    }
  }, [copy.noModels, draft, needsKey, selectedId, selectedProfile?.apiKeySet, manageShared]);

  useEffect(() => {
    const timer = window.setTimeout(() => void discoverModels(true), 700);
    return () => window.clearTimeout(timer);
  }, [draft.provider, draft.apiUrl, draft.apiKey, draft.customHeaders, selectedId]); // eslint-disable-line react-hooks/exhaustive-deps

  const selectProfile = (profile: AIProfile) => {
    setSelectedId(profile.id);
    setDraft(profileToDraft(profile));
    const shared = managedProfiles.find((item) => item.id === profile.id);
    setMemberIds(shared?.memberIds || []);
    setSharedEnabled(shared?.enabled ?? true);
    setModels([]);
    setModelError("");
    setMessage(null);
    setModelOpen(false);
  };

  const startNew = () => {
    setSelectedId(null);
    setMemberIds([]); setSharedEnabled(true);
    setDraft({ ...EMPTY_DRAFT, name: profiles.length ? `AI ${profiles.length + 1}` : t("aiSettingsI18n.defaultProfile") });
    setModels([]);
    setModelError("");
    setMessage(null);
  };

  const changeProvider = (providerId: string) => {
    const next = PROVIDER_PRESETS.find((item) => item.id === providerId);
    if (!next) return;
    setDraft((current) => ({
      ...current,
      provider: providerId,
      ollama: providerId === "ollama" ? DEFAULT_OLLAMA : undefined,
      apiUrl: next.url,
      apiKey: "",
      customHeaders: {},
      model: next.defaultModel,
    }));
    setModels([]);
    setModelError("");
  };

  const updateHeader = (index: number, name: string, value: string) => {
    const entries = Object.entries(draft.customHeaders || {});
    if (entries.some(([key], i) => i !== index && key.trim().toLowerCase() === name.trim().toLowerCase())) {
      setMessage({ type: "error", text: copy.duplicateHeader });
      return;
    }
    entries[index] = [name, value];
    setDraft((current) => ({ ...current, customHeaders: Object.fromEntries(entries) }));
  };

  const persistDraft = useCallback(async (activateNew = true) => {
    if (!draft.name.trim()) throw new Error(copy.nameRequired);
    if (manageShared) {
      const payload = { ...draft, enabled: sharedEnabled, memberIds, revision: managedProfiles.find((item) => item.id === selectedId)?.revision };
      const result = selectedId ? await aiProfiles.shared.update(selectedId, payload) : await aiProfiles.shared.create(payload);
      return { ...result, activeProfileId };
    }
    return selectedId
      ? aiProfiles.update(selectedId, draft)
      : aiProfiles.create(draft, activateNew);
  }, [copy.nameRequired, draft, selectedId, manageShared, sharedEnabled, memberIds, managedProfiles, activeProfileId]);

  const saveProfile = async () => {
    const operationScope = getAIProfilesScope();
    if (nonChatKind) {
      setMessage({ type: "error", text: nonChatHint });
      return;
    }
    setSaving(true);
    setMessage(null);
    try {
      const result = await persistDraft(false);
      if (operationScope !== getAIProfilesScope()) return;
      await loadProfiles(result.profile.id);
      if (operationScope !== getAIProfilesScope()) return;
      emitAIProfilesChanged(result.activeProfileId);
      setMessage({ type: "success", text: copy.saved });
    } catch (error) {
      if (operationScope !== getAIProfilesScope()) return;
      setMessage({ type: "error", text: (error as Error)?.message || copy.loadFailed });
    } finally {
      setSaving(false);
    }
  };

  const testConnection = async () => {
    const operationScope = getAIProfilesScope();
    if (nonChatKind) {
      setMessage({ type: "error", text: nonChatHint });
      return;
    }
    if (!draft.name.trim()) {
      setMessage({ type: "error", text: copy.nameRequired });
      return;
    }
    setTesting(true);
    setMessage(null);
    try {
      if (manageShared) {
        const saved = await persistDraft(false);
        if (operationScope !== getAIProfilesScope()) return;
        let timeout = false;
        const tested = await aiProfiles.shared.test(saved.profile.id).catch((error: Error) => {
          timeout = saved.profile.provider === "ollama" && isConnectionTimeout(error);
          return { success: false, error: timeout ? t("aiSettingsI18n.profiles.ollamaTestTimeout") : error.message, message: undefined };
        });
        if (operationScope !== getAIProfilesScope()) return;
        await loadProfiles(saved.profile.id);
        if (operationScope !== getAIProfilesScope()) return;
        if ("enabled" in saved.profile) rememberAIProfileConnection(saved.profile, timeout ? "timeout" : tested.success);
        emitAIProfilesChanged();
        setMessage({ type: tested.success ? "success" : "error", text: tested.message || tested.error || copy.testSuccess });
        return;
      }
      // Never mutate the active profile on a failed connectivity test.
      const reportFailedActiveTest = (timeout = false) => {
        if (!selectedProfile || selectedProfile.id !== activeProfileId) return;
        const savedHeaders = selectedProfile.customHeaders || {};
        const draftHeaders = Object.entries(draft.customHeaders || {});
        const unchanged = draft.provider === selectedProfile.provider
          && draft.apiUrl.trim().replace(/\/+$/, "") === selectedProfile.apiUrl
          && draft.apiKey === selectedProfile.apiKey
          && draft.model.trim() === selectedProfile.model
          && ollama.thinking === (selectedProfile.ollama ?? DEFAULT_OLLAMA).thinking
          && ollama.timeoutSeconds === (selectedProfile.ollama ?? DEFAULT_OLLAMA).timeoutSeconds
          && Object.keys(savedHeaders).length === draftHeaders.length
          && draftHeaders.every(([name, value]) => savedHeaders[name] === value);
        if (!unchanged) return;
        rememberAIProfileConnection(selectedProfile, timeout ? "timeout" : false);
        emitAIProfilesChanged(selectedProfile.id);
      };
      const tested = await aiProfiles.testDraft(draft, selectedId || undefined).catch((error) => {
        const timeout = draft.provider === "ollama" && isConnectionTimeout(error);
        if (operationScope === getAIProfilesScope()) reportFailedActiveTest(timeout);
        if (timeout) throw new Error(t("aiSettingsI18n.profiles.ollamaDraftTimeout"));
        throw error;
      });
      if (operationScope !== getAIProfilesScope()) return;
      if (!tested.success) {
        reportFailedActiveTest();
        setMessage({ type: "error", text: tested.error || tested.message || copy.loadFailed });
        return;
      }
      const saved = await persistDraft(true);
      if (operationScope !== getAIProfilesScope()) return;
      let nextActiveId = saved.activeProfileId;
      if (saved.profile.id !== saved.activeProfileId) {
        const activated = await aiProfiles.activate(saved.profile.id);
        nextActiveId = activated.activeProfileId;
      }
      if (operationScope !== getAIProfilesScope()) return;
      await loadProfiles(saved.profile.id);
      if (operationScope !== getAIProfilesScope()) return;
      rememberAIProfileConnection(saved.profile, true);
      emitAIProfilesChanged(nextActiveId);
      setMessage({ type: "success", text: tested.message || copy.testSuccess });
    } catch (error) {
      if (operationScope !== getAIProfilesScope()) return;
      setMessage({ type: "error", text: (error as Error)?.message || copy.loadFailed });
    } finally {
      setTesting(false);
    }
  };

  const activateProfile = async () => {
    const operationScope = getAIProfilesScope();
    if (!selectedId || selectedId === activeProfileId) return;
    setActivating(true);
    setMessage(null);
    try {
      if (manageShared) {
        await aiProfiles.activateSelection({ scope: "shared", id: selectedId });
        if (operationScope !== getAIProfilesScope()) return;
        await loadProfiles(selectedId);
        if (operationScope !== getAIProfilesScope()) return;
        emitAIProfilesChanged();
      } else {
        const result = await aiProfiles.activate(selectedId);
        if (operationScope !== getAIProfilesScope()) return;
        setActiveProfileId(result.activeProfileId);
        emitAIProfilesChanged(result.activeProfileId);
      }
      setMessage({ type: "success", text: copy.activated });
    } catch (error) {
      if (operationScope !== getAIProfilesScope()) return;
      setMessage({ type: "error", text: (error as Error)?.message || copy.loadFailed });
    } finally {
      setActivating(false);
    }
  };

  const deleteProfile = async () => {
    const operationScope = getAIProfilesScope();
    if (!selectedId) return;
    if (!manageShared && profiles.length <= 1) {
      setMessage({ type: "error", text: copy.atLeastOne });
      return;
    }
    if (!window.confirm(manageShared ? copy.sharedDelete : copy.deleteConfirm)) return;
    setSaving(true);
    try {
      if (manageShared) {
        const profile = managedProfiles.find((item) => item.id === selectedId)!;
        await aiProfiles.shared.remove(profile.id, profile.revision);
        if (operationScope !== getAIProfilesScope()) return;
        await loadProfiles();
        if (operationScope !== getAIProfilesScope()) return;
        emitAIProfilesChanged();
      } else {
        const result = await aiProfiles.remove(selectedId);
        if (operationScope !== getAIProfilesScope()) return;
        await loadProfiles(result.activeProfileId);
        if (operationScope !== getAIProfilesScope()) return;
        emitAIProfilesChanged(result.activeProfileId);
      }
    } catch (error) {
      if (operationScope !== getAIProfilesScope()) return;
      setMessage({ type: "error", text: (error as Error)?.message || copy.loadFailed });
    } finally {
      setSaving(false);
    }
  };

  const activateShared = async (id: string) => {
    const operationScope = getAIProfilesScope();
    setActivating(true); setMessage(null);
    try {
      await aiProfiles.activateSelection({ scope: "shared", id });
      if (operationScope !== getAIProfilesScope()) return;
      const result = await readAvailable();
      if (operationScope !== getAIProfilesScope()) return;
      setAvailable(result);
      setActiveProfileId(manageShared ? id : "");
      emitAIProfilesChanged();
    } catch (error) { if (operationScope !== getAIProfilesScope()) return; setMessage({ type: "error", text: (error as Error).message }); }
    finally { setActivating(false); }
  };

  const publishProfile = async () => {
    const operationScope = getAIProfilesScope();
    if (!selectedId) return;
    setSaving(true); setMessage(null);
    try {
      const result = await aiProfiles.shared.create({ sourceProfileId: selectedId, enabled: true, memberIds: [] });
      if (operationScope !== getAIProfilesScope()) return;
      preferredSelection.current = result.profile.id;
      setManageShared(true);
      setMessage({ type: "success", text: copy.publishHint });
    } catch (error) { if (operationScope !== getAIProfilesScope()) return; setMessage({ type: "error", text: (error as Error).message }); }
    finally { setSaving(false); }
  };

  if (loading) {
    return (
      <div className="flex min-h-[320px] items-center justify-center rounded-2xl border border-app-border/70 bg-app-elevated/60 text-tx-tertiary backdrop-blur-sm">
        <Loader2 className="animate-spin text-violet-500" size={22} />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="relative overflow-hidden rounded-2xl border border-app-border/80 bg-gradient-to-br from-fuchsia-500/[0.07] via-app-elevated/85 to-violet-500/[0.07] p-5 shadow-xs backdrop-blur-sm">
        <div className="pointer-events-none absolute -right-10 -top-10 h-32 w-32 rounded-full bg-fuchsia-400/15 blur-2xl" />
        <div className="relative flex flex-wrap items-center gap-3.5">
          <motion.span
            whileHover={{ rotate: [0, -10, 10, 0], scale: 1.08 }}
            transition={{ duration: 0.45 }}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-fuchsia-500/20 via-violet-400/18 to-indigo-500/20 text-fuchsia-600 shadow-xs ring-1 ring-fuchsia-500/25 dark:text-fuchsia-300"
          >
            <Bot size={20} />
          </motion.span>
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-bold tracking-tight text-tx-primary">{copy.title}</h3>
            <p className="mt-0.5 text-xs leading-relaxed text-tx-secondary">{copy.description}</p>
          </div>
          <div className="inline-flex items-center gap-1.5 rounded-full border border-fuchsia-500/20 bg-fuchsia-500/10 px-3 py-1 text-[11px] font-semibold text-fuchsia-700 dark:text-fuchsia-300">
            <Sparkles size={12} />
            <span>{profiles.length}</span>
          </div>
        </div>
      </div>

      <div
        className="rounded-2xl border border-app-border/80 bg-app-elevated/75 px-4 py-3.5 text-xs shadow-xs backdrop-blur-sm"
        aria-label={t("aiSettingsI18n.proxyAria")}
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-lg bg-sky-500/12 text-sky-600 dark:text-sky-300">
            <Globe size={13} />
          </span>
          <span className="font-semibold text-tx-primary">{t("aiSettingsI18n.proxyTitle")}</span>
          <span
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold",
              proxyStatus?.enabled && proxyStatus.valid
                ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                : proxyStatus?.enabled && !proxyStatus.valid
                  ? "bg-rose-500/12 text-rose-600 dark:text-rose-300"
                  : "bg-app-hover/90 text-tx-secondary",
            )}
          >
            <span
              className={cn(
                "h-1.5 w-1.5 rounded-full",
                proxyStatus?.enabled && proxyStatus.valid
                  ? "bg-emerald-500"
                  : proxyStatus?.enabled && !proxyStatus.valid
                    ? "bg-rose-500"
                    : "bg-tx-tertiary",
              )}
            />
            {proxyStatus ? proxyStatus.enabled ? proxyStatus.valid ? t("aiSettingsI18n.proxyEnabled") : t("aiSettingsI18n.proxyInvalid") : t("aiSettingsI18n.proxyDirect") : t("aiSettingsI18n.proxyUnknown")}
          </span>
        </div>
        <p className="mt-2 leading-relaxed text-tx-secondary">
          {proxyStatus ? (proxyStatus.enabled ? (proxyStatus.valid ? t("aiSettingsI18n.proxyEnabledMessage") : t("aiSettingsI18n.proxyInvalidMessage")) : t("aiSettingsI18n.proxyDirectMessage")) : t("aiSettingsI18n.proxyConfig")}
        </p>
        <p className="mt-1 leading-relaxed text-tx-tertiary">
          {t("aiSettingsI18n.proxyScope")}
        </p>
      </div>

      {available && (
        <section
          aria-label={copy.shared}
          className="space-y-3 rounded-2xl border border-app-border/80 bg-app-elevated/80 p-5 shadow-xs backdrop-blur-sm"
        >
          <div className="flex items-start gap-3">
            <motion.span
              whileHover={{ rotate: [0, -10, 10, 0], scale: 1.06 }}
              transition={{ duration: 0.4 }}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-violet-500/18 to-indigo-500/18 text-violet-600 ring-1 ring-violet-500/20 dark:text-violet-300"
            >
              <Share2 size={16} />
            </motion.span>
            <div className="min-w-0">
              <h4 className="text-sm font-bold text-tx-primary">{copy.shared}</h4>
              <p className="mt-0.5 text-xs leading-relaxed text-tx-secondary">{copy.sharedHint}</p>
            </div>
          </div>
          {available.remoteError && (
            <p role="alert" className="rounded-xl border border-amber-400/35 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-700 dark:text-amber-300">
              {available.remoteError}
            </p>
          )}
          {available.unavailable && (
            <p role="alert" className="rounded-xl border border-amber-400/35 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-700 dark:text-amber-300">
              {copy.unavailable}
            </p>
          )}
          {!available.sharedSupported && <p className="text-xs text-tx-tertiary">{copy.unsupported}</p>}
          {available.sharedSupported && !available.remoteError && !available.sharedProfiles.length && (
            <p className="rounded-xl border border-dashed border-app-border/80 bg-app-surface/50 px-3.5 py-2.5 text-xs text-tx-tertiary">
              {copy.noShared}
            </p>
          )}
          {available.sharedProfiles.map((profile) => {
            const isSharedActive = available.active.scope === "shared" && available.active.id === profile.id;
            return (
              <div
                key={profile.id}
                className={cn(
                  "flex flex-wrap items-center justify-between gap-2.5 rounded-xl border px-3.5 py-3 transition-all",
                  isSharedActive
                    ? "border-emerald-400/40 bg-emerald-500/[0.06] shadow-xs"
                    : "border-app-border/70 bg-app-surface/75 hover:border-violet-400/35 hover:shadow-xs",
                )}
              >
                <div className="min-w-0 flex-1">
                  <p className="flex min-w-0 items-center gap-2 text-sm font-semibold text-tx-primary">
                    <span className="truncate">{profile.name}</span>
                    <span className="shrink-0 rounded-full bg-violet-500/12 px-2 py-0.5 text-[10px] font-semibold text-violet-700 dark:text-violet-300">
                      {copy.provided}
                    </span>
                  </p>
                  <p className="mt-0.5 break-all text-xs text-tx-secondary">{profile.model} · {profile.provider}</p>
                </div>
                <button
                  type="button"
                  disabled={activating || isSharedActive}
                  onClick={() => void activateShared(profile.id)}
                  className={cn(
                    "shrink-0 whitespace-nowrap rounded-xl px-3.5 py-1.5 text-xs font-semibold transition-all disabled:opacity-60",
                    isSharedActive
                      ? "border border-emerald-500/30 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                      : "border border-emerald-500/35 bg-app-elevated text-emerald-600 hover:-translate-y-0.5 hover:bg-emerald-500/10 dark:text-emerald-400",
                  )}
                >
                  {isSharedActive ? copy.active : copy.activate}
                </button>
              </div>
            );
          })}
        </section>
      )}
      {available?.isAdmin && (
        <div
          className="inline-flex items-center gap-1 rounded-2xl border border-app-border/80 bg-app-surface/80 p-1 shadow-xs"
          role="group"
          aria-label={copy.profiles}
        >
          <button
            type="button"
            aria-pressed={!manageShared}
            onClick={() => setManageShared(false)}
            className="rounded-xl px-3.5 py-1.5 text-xs font-semibold text-tx-secondary transition-all hover:text-tx-primary aria-pressed:bg-app-elevated aria-pressed:text-fuchsia-600 aria-pressed:shadow-xs dark:aria-pressed:text-fuchsia-300"
          >
            {copy.personal}
          </button>
          <button
            type="button"
            aria-pressed={manageShared}
            onClick={() => setManageShared(true)}
            className="rounded-xl px-3.5 py-1.5 text-xs font-semibold text-tx-secondary transition-all hover:text-tx-primary aria-pressed:bg-app-elevated aria-pressed:text-fuchsia-600 aria-pressed:shadow-xs dark:aria-pressed:text-fuchsia-300"
          >
            {copy.manageShared}
          </button>
        </div>
      )}
      {manageShared && (
        <p className="rounded-xl border border-violet-500/20 bg-violet-500/[0.06] px-3.5 py-2 text-xs leading-5 text-tx-secondary">
          {copy.managementHint}
        </p>
      )}
      {!manageShared && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-tx-secondary">
          <span>{t("aiSettingsI18n.cli.newApi")}</span>
          {PROVIDER_PRESETS.filter(provider => apiKeyConsoles[provider.id]).map(provider => (
            <button key={provider.id} type="button" className="rounded-lg border border-app-border px-3 py-1.5 hover:bg-app-hover"
              onClick={() => {
                startNew();
                changeProvider(provider.id);
                setDraft(current => ({ ...current, name: providerName(provider) }));
              }}>
              + {providerName(provider)}
            </button>
          ))}
        </div>
      )}
      <div className="grid gap-4 lg:grid-cols-[232px_minmax(0,1fr)]">
        <aside className="min-w-0 rounded-2xl border border-app-border/80 bg-app-elevated/75 p-3 shadow-xs backdrop-blur-sm">
          <div className="mb-2.5 flex items-center justify-between px-1">
            <span className="text-xs font-bold text-tx-secondary">{copy.profiles}</span>
            <button
              type="button"
              onClick={startNew}
              className="flex h-7 w-7 items-center justify-center rounded-xl border border-app-border/80 bg-app-surface text-tx-secondary transition-all hover:scale-105 hover:border-fuchsia-400/50 hover:text-fuchsia-600 dark:hover:text-fuchsia-300"
              title={copy.newProfile}
            >
              <Plus size={14} />
            </button>
          </div>
          <div className="max-h-[450px] space-y-1.5 overflow-auto pr-0.5">
            {profiles.map((profile) => {
              const active = profile.id === activeProfileId;
              const selected = profile.id === selectedId;
              return (
                <button
                  key={profile.id}
                  type="button"
                  onClick={() => selectProfile(profile)}
                  className={cn(
                    "w-full rounded-xl border px-3 py-2.5 text-left transition-all",
                    selected
                      ? "border-fuchsia-400/55 bg-gradient-to-br from-fuchsia-500/[0.09] via-app-elevated to-violet-500/[0.08] shadow-xs ring-1 ring-fuchsia-500/15"
                      : "border-transparent bg-app-surface/50 hover:border-app-border/80 hover:bg-app-elevated",
                  )}
                >
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-sm font-semibold text-tx-primary">{profile.name}</span>
                    {active && <CheckCircle2 size={14} className="shrink-0 text-emerald-500" />}
                  </div>
                  <div className="mt-1 truncate text-[11px] text-tx-tertiary">{profile.model || profile.provider}</div>
                </button>
              );
            })}
            {selectedId === null && (
              <div className="rounded-xl border border-dashed border-fuchsia-400/60 bg-fuchsia-500/[0.08] px-3 py-2.5 text-sm font-semibold text-fuchsia-600 dark:text-fuchsia-300">
                {copy.newProfile}
              </div>
            )}
          </div>
        </aside>

        <section className="min-w-0 space-y-4 rounded-2xl border border-app-border/80 bg-app-elevated/85 p-5 shadow-xs backdrop-blur-sm">
          <div className="grid gap-3.5 sm:grid-cols-2">
            <label className="space-y-1.5">
              <span className="text-xs font-semibold text-tx-secondary">{copy.profileName}</span>
              <input
                value={draft.name}
                onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))}
                className="w-full rounded-xl border border-app-border/80 bg-app-surface/90 px-3.5 py-2 text-sm text-tx-primary outline-none transition-all focus:border-fuchsia-400 focus:ring-2 focus:ring-fuchsia-500/15"
              />
            </label>
            <label className="space-y-1.5">
              <span className="text-xs font-semibold text-tx-secondary">{copy.provider}</span>
              <div className="relative">
                <select
                  value={draft.provider}
                  onChange={(event) => changeProvider(event.target.value)}
                  className="w-full appearance-none rounded-xl border border-app-border/80 bg-app-surface/90 px-3.5 py-2 pr-9 text-sm text-tx-primary outline-none transition-all focus:border-fuchsia-400 focus:ring-2 focus:ring-fuchsia-500/15"
                >
                  {PROVIDER_PRESETS.map((item) => <option key={item.id} value={item.id}>{providerName(item)}</option>)}
                </select>
                <ChevronDown size={14} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-tx-tertiary" />
              </div>
            </label>
          </div>

          <div className="flex items-center gap-3 rounded-xl border border-app-border/70 bg-app-surface/75 px-3.5 py-2.5">
            <div className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br text-white shadow-xs", preset.color)}>
              <Zap size={14} />
            </div>
            <div className="min-w-0">
              <div className="text-xs font-bold text-tx-primary">{providerName(preset)}</div>
              <div className="truncate text-[11px] text-tx-tertiary">{t(`aiSettingsI18n.${preset.id}Desc`)}</div>
            </div>
            {selectedId === activeProfileId && selectedId !== null && (
              <span className="ml-auto shrink-0 rounded-full bg-emerald-500/12 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                {copy.active}
              </span>
            )}
          </div>

          <label className="block space-y-1.5">
            <span className="text-xs font-semibold text-tx-secondary">{copy.apiUrl}</span>
            <input
              value={draft.apiUrl}
              onChange={(event) => setDraft((current) => ({ ...current, apiUrl: event.target.value }))}
              placeholder="https://api.example.com/v1"
              className="w-full rounded-xl border border-app-border/80 bg-app-surface/90 px-3.5 py-2 text-sm text-tx-primary outline-none transition-all focus:border-fuchsia-400 focus:ring-2 focus:ring-fuchsia-500/15"
            />
          </label>

          <p className="text-xs leading-relaxed text-tx-tertiary">{copy.apiUrlHint}</p>

          {apiKeyConsoles[preset.id] && draft.apiUrl === preset.url && (
            <div className="rounded-xl bg-app-surface px-3 py-2 text-xs leading-5 text-tx-secondary">
              <a href={apiKeyConsoles[preset.id]} target="_blank" rel="noopener noreferrer"
                className="mr-2 font-medium text-accent-primary underline underline-offset-2">
                {t("aiSettingsI18n.cli.getKey", { provider: providerName(preset) })} ↗
              </a>
              {t("aiSettingsI18n.cli.apiHint")}
            </div>
          )}
          {needsKey && (
            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-tx-secondary">{copy.apiKey}</span>
              <div className="relative">
                <input
                  type={showKey ? "text" : "password"}
                  value={draft.apiKey}
                  onChange={(event) => setDraft((current) => ({ ...current, apiKey: event.target.value }))}
                  placeholder={selectedProfile?.apiKeySet ? copy.keyConfigured : "sk-..."}
                  className="w-full rounded-xl border border-app-border/80 bg-app-surface/90 px-3.5 py-2 pr-10 text-sm text-tx-primary outline-none transition-all focus:border-fuchsia-400 focus:ring-2 focus:ring-fuchsia-500/15"
                />
                <button
                  type="button"
                  onClick={() => setShowKey((value) => !value)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-tx-tertiary transition-colors hover:text-tx-primary"
                >
                  {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
            </label>
          )}

          <details className="rounded-xl border border-app-border/80 bg-app-surface/55 p-3.5">
            <summary className="cursor-pointer text-xs font-semibold text-tx-secondary hover:text-tx-primary">{copy.advancedHeaders}</summary>
            <div className="mt-3 space-y-2.5">
              <p className="text-xs leading-relaxed text-tx-tertiary">{copy.headerHint}</p>
              {Object.entries(draft.customHeaders || {}).map(([name, value], index) => (
                <div key={index} className="flex flex-wrap items-center gap-2">
                  <input
                    aria-label={`${copy.headerName} ${index + 1}`}
                    value={name}
                    onChange={(event) => updateHeader(index, event.target.value, value)}
                    placeholder="x-session"
                    className="min-w-0 flex-1 rounded-xl border border-app-border/80 bg-app-elevated px-3 py-1.5 text-xs text-tx-primary outline-none focus:border-fuchsia-400"
                  />
                  <input
                    aria-label={`${copy.headerValue} ${index + 1}`}
                    type="password"
                    autoComplete="new-password"
                    value={value}
                    onChange={(event) => updateHeader(index, name, event.target.value)}
                    placeholder={copy.headerValue}
                    className="min-w-0 flex-1 rounded-xl border border-app-border/80 bg-app-elevated px-3 py-1.5 text-xs text-tx-primary outline-none focus:border-fuchsia-400"
                  />
                  <button
                    type="button"
                    aria-label={`${copy.removeHeader} ${index + 1}`}
                    onClick={() => setDraft((current) => ({ ...current, customHeaders: Object.fromEntries(Object.entries(current.customHeaders || {}).filter((_, i) => i !== index)) }))}
                    className="rounded-lg p-1.5 text-tx-tertiary transition-colors hover:bg-rose-500/10 hover:text-rose-500"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
              <button
                type="button"
                disabled={Object.hasOwn(draft.customHeaders || {}, "") || Object.keys(draft.customHeaders || {}).length >= 32}
                onClick={() => setDraft((current) => ({ ...current, customHeaders: { ...current.customHeaders, "": "" } }))}
                className="inline-flex items-center gap-1 rounded-lg bg-fuchsia-500/10 px-2.5 py-1 text-xs font-semibold text-fuchsia-600 transition-colors hover:bg-fuchsia-500/15 disabled:opacity-40 dark:text-fuchsia-300"
              >
                <Plus size={12} />{copy.addHeader}
              </button>
            </div>
          </details>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-tx-secondary">{copy.model}</span>
              <button
                type="button"
                onClick={() => void discoverModels(false)}
                disabled={manageShared || loadingModels || !draft.apiUrl}
                className="inline-flex items-center gap-1 rounded-lg bg-fuchsia-500/10 px-2.5 py-1 text-[11px] font-semibold text-fuchsia-600 transition-colors hover:bg-fuchsia-500/15 disabled:opacity-40 dark:text-fuchsia-300"
              >
                {loadingModels ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} />}
                {copy.fetchModels}
              </button>
            </div>
            <div className="relative">
              <input
                value={draft.model}
                onChange={(event) => setDraft((current) => ({ ...current, model: event.target.value }))}
                onFocus={() => models.length > 0 && setModelOpen(true)}
                placeholder={preset.defaultModel || copy.customModel}
                className="w-full rounded-xl border border-app-border/80 bg-app-surface/90 px-3.5 py-2 pr-9 text-sm text-tx-primary outline-none transition-all focus:border-fuchsia-400 focus:ring-2 focus:ring-fuchsia-500/15"
              />
              {models.length > 0 && (
                <button
                  type="button"
                  onClick={() => setModelOpen((value) => !value)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-tx-tertiary hover:text-tx-primary"
                >
                  <ChevronDown size={14} />
                </button>
              )}
              {modelOpen && models.length > 0 && (
                <>
                  <MobileBackClose onBack={() => setModelOpen(false)} />
                  <button type="button" aria-label="close" className="fixed inset-0 z-40 cursor-default" onClick={() => setModelOpen(false)} />
                  <div className="absolute z-50 mt-1.5 max-h-60 w-full overflow-auto rounded-xl border border-app-border bg-app-elevated py-1.5 shadow-xl">
                    {models.map((model) => (
                      <button
                        key={model.id}
                        type="button"
                        onClick={() => { setDraft((current) => ({ ...current, model: model.id })); setModelOpen(false); }}
                        className="flex w-full items-center justify-between px-3.5 py-2 text-left text-sm text-tx-primary transition-colors hover:bg-fuchsia-500/10 hover:text-fuchsia-600 dark:hover:text-fuchsia-300"
                      >
                        <span className="truncate">{model.name}</span>
                        {draft.model === model.id && <Check size={13} className="shrink-0 text-fuchsia-500" />}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
            <div className="min-h-4 text-[11px]">
              {loadingModels ? <span className="text-tx-tertiary">{copy.fetching}</span>
                : modelError ? <span className="text-amber-600 dark:text-amber-400">{modelError}</span>
                : <span className="text-tx-tertiary">{manageShared ? copy.customModel : copy.autoModels}</span>}
            </div>
          </div>

          {draft.provider === "ollama" && (
            <div className="grid gap-3 rounded-xl border border-app-border/70 bg-app-surface/75 p-3 sm:grid-cols-2">
              <label className="space-y-1.5 text-xs font-semibold text-tx-secondary">
                <span>{t("aiSettingsI18n.profiles.ollamaThinking")}</span>
                <select
                  className="w-full rounded-lg border border-app-border bg-app-surface px-3 py-2 text-sm font-normal text-tx-primary"
                  value={ollama.thinking}
                  onChange={(event) => {
                    const thinking = event.target.value as OllamaOptions["thinking"];
                    setDraft(current => ({ ...current, ollama: { ...ollama, thinking } }));
                  }}
                >
                  <option value="default">{t("aiSettingsI18n.profiles.ollamaDefault")}</option>
                  <option value="off">{t("aiSettingsI18n.profiles.ollamaOff")}</option>
                  <option value="on">{t("aiSettingsI18n.profiles.ollamaOn")}</option>
                </select>
              </label>
              <label className="space-y-1.5 text-xs font-semibold text-tx-secondary">
                <span>{t("aiSettingsI18n.profiles.ollamaTimeout")}</span>
                <select
                  className="w-full rounded-lg border border-app-border bg-app-surface px-3 py-2 text-sm font-normal text-tx-primary"
                  value={ollama.timeoutSeconds}
                  onChange={(event) => {
                    const timeoutSeconds = Number(event.target.value);
                    setDraft(current => ({ ...current, ollama: { ...ollama, timeoutSeconds } }));
                  }}
                >
                  {Array.from(new Set([30, 60, 90, 120, 180, 240, 300, ollama.timeoutSeconds])).sort((a, b) => a - b)
                    .map(seconds => <option key={seconds} value={seconds}>{seconds}</option>)}
                </select>
              </label>
              <p className="text-xs leading-relaxed text-tx-tertiary sm:col-span-2">{t("aiSettingsI18n.profiles.ollamaHint")}</p>
            </div>
          )}

          {nonChatKind && (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-200">
              <span className="flex-1">{nonChatHint}</span>
              {nonChatKind === "embedding" && (
                <button
                  type="button"
                  className="shrink-0 rounded-lg border border-amber-400/50 bg-app-elevated/80 px-2.5 py-1.5 font-semibold transition hover:bg-amber-500/15"
                  onClick={() => document.querySelector(".nowen-embedding-settings")?.scrollIntoView({ behavior: "smooth", block: "start" })}
                >
                  {copy.goToEmbedding}
                </button>
              )}
            </div>
          )}

          {manageShared && (
            <fieldset className="space-y-3 rounded-xl border border-app-border/80 bg-app-surface/55 p-3.5">
              <legend className="inline-flex items-center gap-1.5 px-1.5 text-xs font-semibold text-tx-secondary">
                <Users size={12} className="text-violet-500" />
                {copy.members}
              </legend>
              <label className="flex items-center gap-2 text-sm font-medium text-tx-primary">
                <input
                  type="checkbox"
                  checked={sharedEnabled}
                  onChange={(event) => setSharedEnabled(event.target.checked)}
                  className="h-4 w-4 rounded accent-fuchsia-600"
                />
                {copy.enabled}
              </label>
              <div className="grid max-h-48 gap-2 overflow-auto sm:grid-cols-2">
                {members.map((member) => (
                  <label
                    key={member.id}
                    className="flex min-w-0 items-center gap-2 rounded-lg border border-app-border/60 bg-app-elevated/80 px-2.5 py-2 text-xs text-tx-primary"
                  >
                    <input
                      type="checkbox"
                      checked={memberIds.includes(member.id)}
                      disabled={!!member.isDisabled && !memberIds.includes(member.id)}
                      onChange={(event) => setMemberIds((ids) => event.target.checked ? [...ids, member.id] : ids.filter((id) => id !== member.id))}
                      className="h-3.5 w-3.5 rounded accent-fuchsia-600"
                    />
                    <span className="truncate">{member.displayName || member.username}{member.isDisabled ? ` · ${copy.disabledMember}` : ""}</span>
                  </label>
                ))}
                {!members.length && <p className="text-xs text-tx-tertiary">{copy.noMembers}</p>}
              </div>
            </fieldset>
          )}
          <div className="flex flex-wrap items-center gap-2 border-t border-app-border/70 pt-4">
            <button
              type="button"
              onClick={() => void saveProfile()}
              disabled={saving || testing}
              className="inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-xl bg-gradient-to-r from-fuchsia-500 via-violet-500 to-indigo-500 px-4 py-2 text-xs font-semibold text-white shadow-sm shadow-violet-500/20 transition-all hover:-translate-y-0.5 hover:shadow-md disabled:translate-y-0 disabled:opacity-50"
            >
              {saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
              {copy.save}
            </button>
            <button
              type="button"
              onClick={() => void testConnection()}
              disabled={testing || saving || !draft.apiUrl}
              className="inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-xl border border-app-border/80 bg-app-surface px-4 py-2 text-xs font-semibold text-tx-primary transition-all hover:-translate-y-0.5 hover:border-fuchsia-400/50 hover:text-fuchsia-600 disabled:translate-y-0 disabled:opacity-50 dark:hover:text-fuchsia-300"
            >
              {testing ? <Loader2 size={13} className="animate-spin" /> : <Bot size={13} />}
              {manageShared ? copy.sharedTest : copy.test}
            </button>
            {selectedId && selectedId !== activeProfileId && (!manageShared || available?.sharedProfiles.some((item) => item.id === selectedId)) && (
              <button
                type="button"
                onClick={() => void activateProfile()}
                disabled={activating || testing}
                className="inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-2 text-xs font-semibold text-emerald-700 transition-all hover:-translate-y-0.5 hover:bg-emerald-500/15 disabled:translate-y-0 disabled:opacity-50 dark:text-emerald-300"
              >
                {activating ? <Loader2 size={13} className="animate-spin" /> : <CheckCircle2 size={13} />}
                {copy.activate}
              </button>
            )}
            {selectedId && !manageShared && available?.isAdmin && (
              <button
                type="button"
                onClick={() => void publishProfile()}
                disabled={saving || testing}
                className="shrink-0 whitespace-nowrap rounded-xl border border-violet-500/30 bg-violet-500/10 px-3.5 py-2 text-xs font-semibold text-violet-700 transition-all hover:-translate-y-0.5 hover:bg-violet-500/15 disabled:translate-y-0 disabled:opacity-50 dark:text-violet-300"
              >
                {copy.publish}
              </button>
            )}
            {selectedId && (
              <button
                type="button"
                onClick={() => void deleteProfile()}
                disabled={saving || testing}
                className="inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold text-rose-500 transition-colors hover:bg-rose-500/10 disabled:opacity-50"
              >
                <Trash2 size={13} />
                {copy.delete}
              </button>
            )}
            {message && (
              <span
                className={cn(
                  "ml-auto inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium",
                  message.type === "success"
                    ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                    : "bg-rose-500/10 text-rose-600 dark:text-rose-300",
                )}
              >
                {message.type === "success" ? <CheckCircle2 size={13} /> : <AlertCircle size={13} />}
                {message.text}
              </span>
            )}
          </div>
        </section>
      </div>
      {aiAvailable && <PluginPromptPackSettingsSection />}
      <SpeechSettingsPanel />
    </div>
  );
}
