import { useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";

export type AttachmentTranslator = (key: string, options?: Record<string, string | number>) => string;

/** Stable callback for active previews, so language switches never refetch or reopen attachments. */
export function useAttachmentTranslator(): AttachmentTranslator {
  const { t } = useTranslation();
  const ref = useRef(t);
  ref.current = t;
  return useCallback((key, options) => ref.current(key, options), []);
}
