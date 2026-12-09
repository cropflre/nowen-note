import { LibraryBig, Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import CharacterSection from "./CharacterSection";
import ContextSection from "./ContextSection";
import ForeshadowingSection from "./ForeshadowingSection";
import { useNovelStudio, type BibleSection } from "./novelStudioContext";
import { EmptyHint, Tabs } from "./novelStudioUi";
import StyleAnchorSection from "./StyleAnchorSection";

/** 作品设定库：与 MCP 读写同一份数据 */
export default function BibleTab({ hidden }: { hidden: boolean }) {
  const { t } = useTranslation();
  const { project, bibleSection, openBible } = useNovelStudio();
  const { detail } = project;
  const section = (name: BibleSection) => ({ hidden: bibleSection !== name });

  return (
    <div
      role="tabpanel"
      aria-label={t("novelStudio.tabs.bible")}
      hidden={hidden}
      className={cn("min-h-0 flex-1 flex-col", !hidden && "flex")}
    >
      {!detail ? (
        <EmptyHint icon={project.loading ? <Loader2 size={20} className="animate-spin" /> : <LibraryBig size={20} />}>
          {t(project.loading ? "novelStudio.loading" : project.unavailable ? "novelStudio.project.unavailable" : "novelStudio.bible.empty")}
        </EmptyHint>
      ) : (
        <>
          <Tabs<BibleSection>
            className="mx-3 mb-2 shrink-0 bg-transparent p-0"
            label={t("novelStudio.tabs.bible")}
            value={bibleSection}
            onChange={openBible}
            items={[
              { value: "characters", label: t("novelStudio.bible.characters") },
              { value: "foreshadowings", label: t("novelStudio.bible.foreshadowings") },
              { value: "style-anchors", label: t("novelStudio.bible.styleAnchors") },
              { value: "context", label: t("novelStudio.bible.context") },
            ]}
          />
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-4">
            <div {...section("characters")}><CharacterSection detail={detail} /></div>
            <div {...section("foreshadowings")}><ForeshadowingSection detail={detail} /></div>
            <div {...section("style-anchors")}><StyleAnchorSection detail={detail} /></div>
            <div {...section("context")}><ContextSection detail={detail} /></div>
          </div>
        </>
      )}
    </div>
  );
}
