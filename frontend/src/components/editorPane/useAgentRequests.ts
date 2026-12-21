import type { EditorCopilotAction, ExternalCopilotRequest } from "@/lib/editorCopilot";
import { useState, useEffect } from "react";
import type { Setter } from "./types";

interface AgentRequestsOptions {
  aiAvailable: boolean;
  setShowAgent: Setter<boolean>;
  canEditActiveNote: boolean;
  effectiveLocked: boolean;
  isTrashed: boolean;
}

export function useAgentRequests({
  aiAvailable,
  setShowAgent,
  canEditActiveNote,
  effectiveLocked,
  isTrashed,
}: AgentRequestsOptions) {
  const [pendingAgentRequest, setPendingAgentRequest] = useState<ExternalCopilotRequest | null>(null);
  useEffect(() => {
    if (!aiAvailable) {
      setShowAgent(false);
      setPendingAgentRequest(null);
      return;
    }
    const open = (event: Event) => {
      const detail = (event as CustomEvent<{ quickAction?: EditorCopilotAction; prompt?: string; focusInput?: boolean }>)?.detail;
      setShowAgent(true);
      if (detail && (detail.quickAction || detail.prompt || detail.focusInput)) {
        setPendingAgentRequest({
          id: Date.now() + Math.random(),
          quickAction: detail.quickAction,
          prompt: detail.prompt,
          focusInput: detail.focusInput,
        });
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "j") {
        if (!canEditActiveNote || effectiveLocked || isTrashed) return;
        event.preventDefault();
        setShowAgent((prev) => {
          const next = !prev;
          if (next) {
            setPendingAgentRequest({ id: Date.now() + Math.random(), focusInput: true });
          }
          return next;
        });
      }
    };
    window.addEventListener("nowen:open-editor-agent", open);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("nowen:open-editor-agent", open);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [aiAvailable, canEditActiveNote, effectiveLocked, isTrashed, setShowAgent]);

  return { pendingAgentRequest, setPendingAgentRequest };
}
