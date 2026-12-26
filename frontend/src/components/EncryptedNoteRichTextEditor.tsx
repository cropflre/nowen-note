import { useTranslation } from "react-i18next";
import { AiProvenanceMark } from "@/components/extensions/AiProvenanceMark";
import { SoftKeyboardExtension } from "@/components/extensions/SoftKeyboardExtension";
import { useEffect } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { readEncryptedRichTextContent } from "@/lib/encryptedNotes/noteDocument";

/** Deliberately independent of normal note editors, uploads, Yjs and diagnostic snapshots. */
export default function EncryptedNoteRichTextEditor({ initialContent, editable, onChange }: {
  initialContent: string; editable: boolean; onChange: (content: string) => void;
}) {
  const { t } = useTranslation();
  const editor = useEditor({
    extensions: [AiProvenanceMark, SoftKeyboardExtension, StarterKit.configure({ link: false, underline: false })],
    content: readEncryptedRichTextContent(initialContent),
    editable,
    onUpdate: ({ editor }) => onChange(JSON.stringify(editor.getJSON())),
    editorProps: {
      attributes: { class: "prose dark:prose-invert max-w-none min-h-64 p-4 outline-none", "aria-label": t("platformUi.encryptedBody") },
      handleDrop: (_view, event) => { if (event.dataTransfer?.files.length) { event.preventDefault(); return true; } return false; },
      handlePaste: (_view, event) => { if (event.clipboardData?.files.length) { event.preventDefault(); return true; } return false; },
    },
  });
  useEffect(() => { editor?.view.dom.setAttribute("aria-label", t("platformUi.encryptedBody")); }, [editor, t]);
  useEffect(() => { editor?.setEditable(editable, false); }, [editor, editable]);
  return <div className="flex-1 overflow-auto">
    <div className="flex gap-2 border-b border-app-border px-4 py-2">
      <button type="button" disabled={!editable} onClick={() => editor?.chain().focus().toggleBold().run()}>{t("platformUi.bold")}</button>
      <button type="button" disabled={!editable} onClick={() => editor?.chain().focus().toggleItalic().run()}>{t("platformUi.italic")}</button>
      <button type="button" disabled={!editable} onClick={() => editor?.chain().focus().toggleBulletList().run()}>{t("platformUi.list")}</button>
    </div>
    <EditorContent editor={editor} />
  </div>;
}
