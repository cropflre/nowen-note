import { useTranslation } from "react-i18next";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { pluginTiptapRevision, useEditorPluginsStarting, usePluginTiptapRevision } from "@/lib/editorPluginRegistry";

/**
 * Builds the rich-text editor (`children`) with the editor extensions of API V4 plugins. An editor gets the extensions
 * of the moment it is built, so while plugins are starting it waits for them (bounded, see beginEditorPluginStartup):
 * a note opened at once shows their blocks instead of placeholders. A later change, such as a plugin turned on or off,
 * is offered as a reload, and the editor is rebuilt only when `canRebuild` agrees that nothing would be lost.
 */
export function PluginRichTextGate({ canRebuild, onRebuilt, children }: {
  canRebuild: () => Promise<boolean>;
  /** After a build that did not come with the first render: a reload, or the first build after waiting. */
  onRebuilt?: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const revision = usePluginTiptapRevision();
  const starting = useEditorPluginsStarting();
  const [built, setBuilt] = useState<number | null>(starting ? null : revision);
  // The first build, once the plugins are in: decided while rendering, so no editor without them is ever mounted.
  if (built === null && !starting) setBuilt(revision);
  const first = useRef(built);
  const onRebuiltRef = useRef(onRebuilt);
  onRebuiltRef.current = onRebuilt;
  useEffect(() => {
    if (built !== null && built !== first.current) onRebuiltRef.current?.();
  }, [built]);

  if (built === null) return <div className="flex-1" aria-busy="true" data-plugin-editor-waiting="" />;
  const reload = async () => {
    if (await canRebuild()) setBuilt(pluginTiptapRevision());
  };
  return (
    <>
      {revision !== built && (
        <div role="status" className="mx-3 mt-2 flex items-center gap-2 rounded-lg border border-app-border bg-app-hover/60 px-3 py-1.5 text-xs text-tx-secondary" data-plugin-editor-reload="">
          <span className="min-w-0 flex-1">{t("remainingAiUi.reloadHint")}</span>
          <button type="button" className="shrink-0 rounded border border-app-border px-2 py-0.5 hover:bg-app-hover" onClick={() => { void reload(); }}>{t("remainingAiUi.reloadEditor")}</button>
        </div>
      )}
      <Fragment key={built}>{children}</Fragment>
    </>
  );
}
