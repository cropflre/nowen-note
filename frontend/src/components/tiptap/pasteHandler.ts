import React from "react";
import { sanitizeForPaste } from "@/lib/sanitizeHtml";
import { preparePastedImages } from "@/lib/pastedImages";
import { Editor } from "@tiptap/react";
import { DOMParser as ProseMirrorDOMParser } from "@tiptap/pm/model";
import { markdownToSimpleHtml } from "@/lib/importService";
import { api } from "@/lib/api";
import { uploadAndInsertImage } from "@/lib/imageUploadService";
import { isVideoFile, uploadMediaAttachment, type MediaUploadResult } from "@/lib/mediaUploadService";
import { uploadFailureText } from "@/lib/deviceStorage";
import { extractRtfImagesAsync } from "@/lib/rtfImageWorkerClient";
import { mergeRtfImagesIntoHtml } from "@/lib/rtfPastedImages";
import { replaceDataUrlImagesWithAttachments } from "@/lib/rtfImageUploader";
import {
  extractRemoteImageUrls,
  extractRemoteImageUrlsFromMarkdown,
  localizeRemoteImages,
  replaceRemoteUrlsInHtml,
  replaceRemoteUrlsInMarkdown,
} from "@/lib/remoteImageLocalizer";
import { normalizeLegacyFontColors } from "@/lib/pasteForegroundColor";
import { shouldHandleAsMarkdownPaste } from "@/lib/pasteRouting";
import { choose } from "@/components/ui/confirm";
import { Note } from "@/types";
import { createVideoFileAttrs } from "@/components/VideoExtension";
import { insertPlainTextPreservingParagraphs } from "@/lib/tiptapEditorCommands";
import {
  advanceAsyncInsertAnchor,
  captureAsyncInsertAnchor,
  releaseAsyncInsertAnchor,
  restoreAsyncInsertAnchor,
  type AsyncInsertAnchor,
} from "@/lib/asyncEditorInsert";
import type { TFunction } from "i18next";
import type { EditorProps } from "@tiptap/pm/view";
import type { RemoteImagePasteMode } from "@/lib/userPreferenceAccountCache";
import {
  parsePastedWikiNoteLinks,
  isWordLikeHtml,
  extractImagesFromRtf,
  normalizePastedHtmlForBlocks,
  looksLikeCode,
  looksLikeMarkdown,
} from "./pasteHtml";
import { buildAttachmentLinkHtml } from "./attachmentLink";
import { closeTables, pasteIntoCells } from "./pasteTable";
import type { Setter } from "./bubbleTypes";

export type NoteLinkMenuState = {
  open: boolean;
  position: { top: number; left: number };
  query: string;
  triggerFrom: number; // [[ 或 ![[ 的起始位置，用于替换
  embed: boolean;
};

interface PasteOptions {
  noteRef: React.MutableRefObject<Note>;
  asyncInsertAnchorsRef: React.MutableRefObject<Set<AsyncInsertAnchor>>;
  enqueueMediaInsert: (task: () => Promise<void>) => Promise<void>;
  showPasteToast: (type: "converting" | "success" | "error", message: string, duration?: number) => void;
  t: TFunction;
  remoteImagePasteModeRef: React.MutableRefObject<RemoteImagePasteMode>;
  pasteNoteScopeRef: React.MutableRefObject<{ id: string; revision: number }>;
  setNoteLinkMenu: Setter<NoteLinkMenuState>;
  dismissPasteToast: () => void;
  getEditor: () => Editor | null;
  showPasteConfirmToast: (message: string, actionLabel: string, onAction: () => void, duration?: number) => void;
}

export function createPasteHandler({
  noteRef,
  asyncInsertAnchorsRef,
  enqueueMediaInsert,
  showPasteToast,
  t,
  remoteImagePasteModeRef,
  pasteNoteScopeRef,
  setNoteLinkMenu,
  dismissPasteToast,
  getEditor,
  showPasteConfirmToast,
}: PasteOptions): NonNullable<EditorProps["handlePaste"]> {
  return (view, event) => {
    // 始终阻止浏览器默认粘贴行为，防止页面跳转到空白页
    event.preventDefault();
    // --- [DIAG] 入口全局探针：确认路径和各通道数据 ---
    try {
      const cd = event.clipboardData;
      const probeHtml = cd?.getData("text/html") || "";
      const probeText = cd?.getData("text/plain") || "";
      const probeRtf = cd?.getData("text/rtf") || "";
      const itemList = cd ? Array.from(cd.items).map((it) => it.kind + "/" + it.type) : [];
      const fileList = cd ? Array.from(cd.files).map((f) => f.name + "/" + f.type + "/" + f.size) : [];
      console.log("[paste-diag] ENTRY",
        " text.len=", probeText.length,
        " html.len=", probeHtml.length,
        " rtf.len=", probeRtf.length,
        " pngblip=", (probeRtf.match(/\\pngblip/g) || []).length,
        " items=", itemList,
        " files=", fileList);
    } catch {}
    try {
      // 1) 处理剪贴板中的图片文件（如截图粘贴）
      //    走 /api/attachments 上传接口：写磁盘 + 落 attachments 行，
      //    编辑器插入的 <img> 引用服务端 URL，避免内联 base64 把文档体积撑大。
      //
      //    ⚠️ 关键：Word / 腾讯文档 等富文本源全选复制时，clipboardData 里
      //    同时存在 text/html（内联 base64 的多张 <img>）和 image/png（通常
      //    只是首张图或缩略合成图）。若直接遍历 items 看到 image/* 就 return，
      //    会"只上传一张图 + 丢掉 HTML 里其余所有图 + 丢掉正文文字"。
      //    因此：当剪贴板同时带有含 <img> 的 HTML 时，让 HTML 分支接管；
      //    只有纯截图场景（HTML 为空 / HTML 不含图）才走上传。
      const items = event.clipboardData?.items;
      const htmlForProbe = event.clipboardData?.getData("text/html") || "";
      const htmlHasImg = htmlForProbe.length > 0 && /<img\b/i.test(htmlForProbe);
      if (items && !htmlHasImg) {
        for (let i = 0; i < items.length; i++) {
          if (items[i].type.startsWith("image/")) {
            console.log("[paste-diag] PATH=items image/* (will upload as screenshot)");
            const file = items[i].getAsFile();
            if (file) {
              const currentNote = noteRef.current;
              const targetNoteId = currentNote?.id;
              const pasteImageAnchor = captureAsyncInsertAnchor(view);
              asyncInsertAnchorsRef.current.add(pasteImageAnchor);
              const insertAtSrc = (src: string) => {
                if (view.isDestroyed || (targetNoteId && noteRef.current?.id !== targetNoteId)) return;
                if (!restoreAsyncInsertAnchor(view, pasteImageAnchor)) return;
                const { state: editorState, dispatch } = view;
                const node = editorState.schema.nodes.image?.create({ src });
                if (node) {
                  const tr = editorState.tr.replaceSelectionWith(node);
                  dispatch(tr);
                  advanceAsyncInsertAnchor(view, pasteImageAnchor);
                }
              };
              const insertFallbackBase64 = () => new Promise<void>((resolve) => {
                const reader = new FileReader();
                reader.onload = (e) => {
                  const src = e.target?.result as string;
                  if (src) insertAtSrc(src);
                  resolve();
                };
                reader.onerror = () => resolve();
                reader.readAsDataURL(file);
              });
              void enqueueMediaInsert(async () => {
                try {
                  if (targetNoteId) {
                    showPasteToast("converting", t("tiptap.imageUploading"));
                    try {
                      await uploadAndInsertImage(
                        file,
                        file.name || "image.png",
                        targetNoteId,
                        (url) => {
                          insertAtSrc(url);
                          showPasteToast("success", t("tiptap.imageUploadSuccess"));
                        },
                        "paste",
                      );
                    } catch (err) {
                      console.error("Image upload failed, falling back to base64:", err);
                      showPasteToast("error", t("tiptap.imageUploadFailed"));
                      await insertFallbackBase64();
                    }
                  } else {
                    await insertFallbackBase64();
                  }
                } finally {
                  releaseAsyncInsertAnchor(asyncInsertAnchorsRef.current, pasteImageAnchor);
                }
              });
            }
            return true;
          }
        }
      }

      // 1b) 非图片文件粘贴（剪贴板里来自资源管理器的复制）：当作附件上传
      //     用 clipboardData.files 比 items 更直观；它已剔除 string 类型项。
      const pastedFiles = Array.from(event.clipboardData?.files || []);
      if (pastedFiles.length > 0) {
        console.log("[paste-diag] PATH=files (attachments upload)");
        const currentNote = noteRef.current;
        if (currentNote?.id) {
          const targetNoteId = currentNote.id;
          const pasteFilesAnchor = captureAsyncInsertAnchor(view);
          asyncInsertAnchorsRef.current.add(pasteFilesAnchor);
          showPasteToast("converting", t("tiptap.attachmentUploading"));
          const insertAttachmentToView = (filename: string, url: string, size: number) => {
            if (view.isDestroyed || noteRef.current?.id !== targetNoteId) return;
            if (!restoreAsyncInsertAnchor(view, pasteFilesAnchor)) return;
            const html = buildAttachmentLinkHtml(filename, url, size);
            const dom = document.createElement("div");
            dom.innerHTML = html;
            const slice = ProseMirrorDOMParser
              .fromSchema(view.state.schema)
              .parseSlice(dom);
            view.dispatch(view.state.tr.replaceSelection(slice));
            advanceAsyncInsertAnchor(view, pasteFilesAnchor);
          };
          const insertImageToView = (src: string) => {
            if (view.isDestroyed || noteRef.current?.id !== targetNoteId) return;
            if (!restoreAsyncInsertAnchor(view, pasteFilesAnchor)) return;
            const node = view.state.schema.nodes.image?.create({ src });
            if (node) {
              view.dispatch(view.state.tr.replaceSelectionWith(node));
              advanceAsyncInsertAnchor(view, pasteFilesAnchor);
            }
          };
          const insertVideoToView = (result: MediaUploadResult) => {
            if (view.isDestroyed || noteRef.current?.id !== targetNoteId) return;
            if (!restoreAsyncInsertAnchor(view, pasteFilesAnchor)) return;
            const node = view.state.schema.nodes.video?.create(
              createVideoFileAttrs({
                previewUrl: result.previewUrl,
                url: result.url,
                attachmentId: result.attachmentId,
                filename: result.filename,
                mimeType: result.mimeType,
                size: result.size,
              }),
            );
            if (node) {
              view.dispatch(view.state.tr.replaceSelectionWith(node));
              advanceAsyncInsertAnchor(view, pasteFilesAnchor);
            }
          };
          void enqueueMediaInsert(async () => {
            try {
              let failed = false;
              let failure: unknown;
              for (const file of pastedFiles) {
                if (view.isDestroyed || noteRef.current?.id !== targetNoteId) break;
                try {
                  if (isVideoFile(file)) {
                    const res = await uploadMediaAttachment({ noteId: targetNoteId, file, source: "paste" });
                    insertVideoToView(res);
                  } else {
                    const res = await api.attachments.upload(targetNoteId, file);
                    if (res.category === "image") {
                      insertImageToView(res.url);
                    } else {
                      insertAttachmentToView(res.filename, res.url, res.size);
                    }
                  }
                } catch (err) {
                  failed = true;
                  failure = err;
                  console.error("Paste attachment upload failed:", err);
                }
              }
              if (failed) showPasteToast("error", uploadFailureText(failure, t("tiptap.attachmentUploadFailed")));
              else if (pastedFiles.every((file) => !isVideoFile(file))) showPasteToast("success", t("tiptap.attachmentUploaded"));
            } finally {
              releaseAsyncInsertAnchor(asyncInsertAnchorsRef.current, pasteFilesAnchor);
            }
          });
          return true;
        }
      }

      const text = event.clipboardData?.getData("text/plain") || "";
      // 先把旧式 <font color> 转为 span style，再进入统一 XSS 清洗，
      // 保留原始视觉颜色并由 TextStyleKit 承载。
      const rawHtml = event.clipboardData?.getData("text/html") || "";
      const rawRtf = event.clipboardData?.getData("text/rtf") || "";
      const pastedHtmlIsWordSource = isWordLikeHtml(rawHtml);
      const pastedImages = preparePastedImages(normalizeLegacyFontColors(rawHtml));
      const html = pastedImages.html;
      const prepareRemoteImages = async (content: string, format: "html" | "markdown", scope: { id: string; revision: number }): Promise<string | null> => {
        const images = format === "html" ? extractRemoteImageUrls(content) : extractRemoteImageUrlsFromMarkdown(content);
        const mode = remoteImagePasteModeRef.current;
        if (images.length === 0 || mode === "keep-remote") return content;
        if (mode === "ask") {
          const choice = await choose({
            title: t("settings.remoteImagePasteAskTitle", { count: images.length }),
            description: t("settings.remoteImagePasteAskDesc"),
            choices: [
              { value: "localize", label: t("settings.remoteImagePasteSave") },
              { value: "keep-remote", label: t("settings.remoteImagePasteKeep"), variant: "outline" },
            ],
          });
          if (choice === null) return null;
          if (choice === "keep-remote") return content;
        }
        if (pasteNoteScopeRef.current !== scope) return null;
        showPasteToast("converting", t("settings.remoteImagePasteProgress", { done: 0, total: images.length }));
        const results = await localizeRemoteImages(
          images.map((image) => image.originalUrl),
          scope.id,
          "paste",
          (done, total) => {
            if (pasteNoteScopeRef.current === scope) {
              showPasteToast("converting", t("settings.remoteImagePasteProgress", { done, total }));
            }
          },
        );
        if (pasteNoteScopeRef.current !== scope) return null;
        const saved = results.filter((result) => result.success).length;
        showPasteToast(
          saved === results.length ? "success" : "error",
          t("settings.remoteImagePasteResult", { saved, failed: results.length - saved }),
        );
        const replacements = new Map(results.filter((result) => result.success).map((result) => [result.originalUrl, result.localUrl]));
        return format === "html"
          ? replaceRemoteUrlsInHtml(content, replacements)
          : replaceRemoteUrlsInMarkdown(content, replacements);
      };

      // 2) 若当前光标在代码块内：不管来源是 html 还是 text，始终保留原始文本 + 换行
      const { state: stCode } = view;
      const $pasteFrom = stCode.selection.$from;
      let inCodeBlock = false;
      for (let d = $pasteFrom.depth; d >= 0; d--) {
        if ($pasteFrom.node(d).type.name === "codeBlock") {
          inCodeBlock = true;
          break;
        }
      }
      if (inCodeBlock) {
        console.log("[paste-diag] PATH=inCodeBlock (insertText)");
        if (!text) return true;
        const tr = stCode.tr.insertText(text);
        view.dispatch(tr);
        return true;
      }

      const wikiNoteLinks = text
        ? parsePastedWikiNoteLinks(text, t("editorTabs.noTitle", { defaultValue: "无标题笔记" }))
        : null;
      if (wikiNoteLinks) {
        console.log("[paste-diag] PATH=wiki-note-links");
        const { state, dispatch } = view;
        const parser = ProseMirrorDOMParser.fromSchema(state.schema);
        const slice = parser.parseSlice(wikiNoteLinks);
        dispatch(state.tr.replaceSelection(slice).scrollIntoView());
        setNoteLinkMenu(prev => (prev.open ? { ...prev, open: false } : prev));
        return true;
      }

      // 2.5) RTF 图片恢复分支（Word / WPS 全选粘贴核心路径）——必须早于
      //      looksLikeCode / looksLikeMarkdown 判断，否则 Word 的纯文本
      //      会被它们误判为代码/Markdown 从而 return true 抢走事件，
      //      RTF 通道里的 42 张 \pngblip 图就再也恢复不出来。
      //
      // Word/WPS 复制时的典型剪贴板形态：
      //   - text/plain ：可见文字（数 KB）
      //   - text/html  ：富文本标记；<img src> 多为 "file:///C:/..." 本地路径，
      //                  浏览器无法加载。Chromium 在超大剪贴板（RTF 百 MB 级）
      //                  下首次 getData("text/html") 偶尔返回空字符串，需第二
      //                  次才能读到，用户体感就是"第一次粘贴没反应"。
      //   - text/rtf   ：含所有图片字节，格式为 \pngblip / \jpegblip + 十六进制。
      //
      // 因此只要 RTF 里检测到 \pngblip/\jpegblip，就一律在这里兜底：
      //   a) 若 html 非空：把 RTF 里的图按顺序回填到 <img src=file://> 占位
      //   b) 若 html 为空：用 text/plain 按行拼成简化 HTML，再把 RTF 图片全部
      //                    追加到正文末尾；至少保证"文字 + 图片都不丢"。
      {
        const rtfForImg = rawRtf;
        // 先做廉价探测：只数 \pngblip / \jpegblip 的出现次数，不做解码。
        // 这样能在阻塞主线程做重活之前，立刻决定是否需要弹 loading。
        const blipMatches = rtfForImg.length > 0
          ? rtfForImg.match(/\\(pngblip|jpegblip)/g)
          : null;
        const blipCount = blipMatches ? blipMatches.length : 0;
        if (blipCount > 0) {
          console.log("[paste-diag] PATH=rtf-image-rescue (html.len=", html.length,
            " blipCount=", blipCount, ")");

          // 1) 立刻弹 loading toast。真正的重活（hex→base64）已经挪到
          //    Web Worker 里，主线程完全不会阻塞，toast 和 UI 动画都能
          //    正常刷新。
          showPasteToast(
            "converting",
            t("tiptap.rtfRescueProcessing", { count: blipCount })
          );

          // 2) 保存入口时可见的值到闭包局部，异步流程继续使用。
          const htmlSnapshot = html;
          const textSnapshot = text;
          const noteAtPaste = noteRef.current;
          const scope = pasteNoteScopeRef.current;
          const isCurrentPaste = () => !view.isDestroyed && pasteNoteScopeRef.current === scope;
          const anchor = captureAsyncInsertAnchor(view);
          asyncInsertAnchorsRef.current.add(anchor);

          // 3) 丢给 worker。Worker 通信失败/不可用时 client 内部会自动
          //    降级为主线程同步实现（只会卡，不会错）。
          extractRtfImagesAsync(rtfForImg)
            .then((rtfImages) => {
              if (!isCurrentPaste()) return;
              console.log("[paste-diag] RTF images extracted (worker)=", rtfImages.length);
              if (rtfImages.length === 0) {
                dismissPasteToast();
                return;
              }

              let htmlForParse: string;
              if (htmlSnapshot && htmlSnapshot.trim().length > 0) {
                // 情况 a：HTML 已就绪，按位置回填
                htmlForParse = mergeRtfImagesIntoHtml(htmlSnapshot, rtfImages);
              } else {
                // 情况 b：HTML 为空（Chromium 大剪贴板首次读），用 text 构造最简 HTML
                const lines = (textSnapshot || "").split(/\r?\n/);
                const textHtml = lines
                  .map((l) => {
                    const trimmed = l.trim();
                    if (!trimmed) return "";
                    const safe = trimmed
                      .replace(/&/g, "&amp;")
                      .replace(/</g, "&lt;")
                      .replace(/>/g, "&gt;");
                    return `<p>${safe}</p>`;
                  })
                  .filter(Boolean)
                  .join("");
                const imgHtml = rtfImages
                  .map((src) => `<p><img src="${src}"/></p>`)
                  .join("");
                htmlForParse = textHtml + imgHtml;
              }

              if (!restoreAsyncInsertAnchor(view, anchor)) {
                dismissPasteToast();
                return;
              }
              const { state, dispatch } = view;
              const parser = ProseMirrorDOMParser.fromSchema(state.schema);
              const tempDiv = document.createElement("div");
              const normalized = normalizePastedHtmlForBlocks(htmlForParse);
              tempDiv.innerHTML = normalized.html;
              try {
                const finalImgs = tempDiv.querySelectorAll("img").length;
                console.log("[paste-diag] rtf-rescue normalized <img>=", finalImgs,
                  " stats=", normalized.imageStats);
              } catch {}
              const slice = closeTables(parser.parseSlice(tempDiv));
              try {
                let cnt = 0;
                slice.content.descendants((n) => {
                  if (n.type.name === "image") cnt += 1;
                });
                console.log("[paste-diag] rtf-rescue PM slice image nodes=", cnt);
              } catch {}
              if (!pasteIntoCells(view, event, slice)) dispatch(view.state.tr.replaceSelection(slice));

              // 4) 插入已完成 —— 此刻先告诉用户"图片已粘贴"，随后
              //    进入后台上传阶段。分两条 toast 比挤在一条里流畅。
              showPasteToast(
                "success",
                t("tiptap.rtfRescueDone", { count: rtfImages.length }),
                1500
              );

              // 5) 后台异步：把文档里所有 data:image/* 替换成
              //    /api/attachments/<id>。避免笔记 JSON 膨胀到几十 MB、
              //    滚动/搜索/同步全部被拖慢，服务端也更好做去重/清理。
              //
              //    没有 noteId 时不做（比如未登录或临时编辑器实例）；
              //    用户失焦保存时本来也走不了 /api/attachments，只能
              //    保持 base64——功能不会坏，只是体积大。
              const editor = getEditor();
              if (editor && noteAtPaste?.id) {
                const noteId = noteAtPaste.id;
                // 稍作延迟让渲染先落地，避免上传 HTTP 请求和大图解码抢资源
                setTimeout(() => {
                  if (editor.isDestroyed || !isCurrentPaste()) return;
                  replaceDataUrlImagesWithAttachments(editor, noteId, {
                    isCurrent: isCurrentPaste,
                    onProgress: (done, total) => {
                      showPasteToast(
                        "converting",
                        t("tiptap.rtfRescueUploading", { done, total })
                      );
                    },
                  })
                    .then(({ total, uploaded, failed }) => {
                      if (editor.isDestroyed || !isCurrentPaste()) return;
                      if (total === 0) {
                        dismissPasteToast();
                        return;
                      }
                      if (failed === 0) {
                        showPasteToast(
                          "success",
                          t("tiptap.rtfRescueUploadDone", {
                            uploaded,
                            total,
                          })
                        );
                      } else {
                        showPasteToast(
                          "error",
                          t("tiptap.rtfRescueUploadPartial", {
                            uploaded,
                            total,
                            failed,
                          }),
                          4000
                        );
                      }
                    })
                    .catch((err) => {
                      console.error(
                        "[paste-diag] background upload failed:",
                        err
                      );
                      if (isCurrentPaste()) showPasteToast("error", t("tiptap.imageUploadFailed"));
                    });
                }, 200);
              }
            })
            .catch((err) => {
              console.error("[paste-diag] rtf-rescue failed:", err);
              if (isCurrentPaste()) showPasteToast("error", t("tiptap.imageUploadFailed"));
            })
            .finally(() => releaseAsyncInsertAnchor(asyncInsertAnchorsRef.current, anchor));

          // 6) 同步返回 true：event.preventDefault 已调，PM 不会再插入
          //    原始剪贴板内容；真正的插入由上面的异步任务完成。
          return true;
        }
      }

      // 3) 多行纯文本（非 Markdown）且看起来像代码：整段包进单一 codeBlock。
      //    注意：必须优先于 HTML 分支，因为 VS Code / 浏览器复制代码时
      //    通常同时带 text/html（每行一个 <div> 或 <pre><br>），
      //    若走 HTML 解析会被拆成多块，导致"每行一个代码块"。
      //    增加 looksLikeCode 判断：含大量中文自然语言的多行文本不应被包成 codeBlock。
      if (text && text.includes("\n") && !looksLikeMarkdown(text) && looksLikeCode(text)) {
        console.log("[paste-diag] PATH=codeBlock (looksLikeCode)");
        // 把纯文本包在 <pre><code> 中，通过 PM 的 DOMParser.parseSlice → replaceSelection
        // 让 PM 自己处理块级节点（codeBlock）的嵌套与光标定位。
        // 之前的做法是手动 codeBlockType.create() + replaceSelectionWith()，
        // 但在光标位于段落内等场景下 PM 无法正确 fit 块级节点到行内位置，
        // 导致文档结构损坏 → 后续 DOM mutation 时 resolveSelection 报
        // "Position -12 out of range"。
        const { state, dispatch } = view;
        const parser = ProseMirrorDOMParser.fromSchema(state.schema);
        const wrapper = document.createElement("div");
        const pre = document.createElement("pre");
        const code = document.createElement("code");
        code.textContent = text;
        pre.appendChild(code);
        wrapper.appendChild(pre);
        const slice = parser.parseSlice(wrapper);
        const tr = state.tr.replaceSelection(slice).scrollIntoView();
        dispatch(tr);
        return true;
      }

      // 4) Markdown 纯文本：不自动转换，先原样插入纯文本并弹 confirm toast，
      //    用户点击"立即转换样式"时再用原始文本替换刚插入的那段范围。
      const remoteMarkdownImages = extractRemoteImageUrlsFromMarkdown(text);
      if (text && (
        shouldHandleAsMarkdownPaste(html, looksLikeMarkdown(text)) ||
        (remoteMarkdownImages.length > 0 && shouldHandleAsMarkdownPaste({
          text, html, rtf: event.clipboardData?.getData("text/rtf") || "", markdownLike: true,
        }))
      )) {
        console.log("[paste-diag] PATH=markdown (insertText + confirm toast)");
        const insertMarkdownText = (preparedText: string) => {
          const insertScope = pasteNoteScopeRef.current;
          const insertFrom = view.state.selection.from;
          insertPlainTextPreservingParagraphs(view, preparedText);
          const insertTo = view.state.selection.to;
          showPasteConfirmToast(t("tiptap.markdownDetected"), t("tiptap.markdownConvertNow"), () => {
            try {
              if (view.isDestroyed || pasteNoteScopeRef.current !== insertScope) return;
              const convertedHtml = sanitizeForPaste(markdownToSimpleHtml(preparedText));
              const parser = ProseMirrorDOMParser.fromSchema(view.state.schema);
              const tempDiv = document.createElement("div");
              tempDiv.innerHTML = convertedHtml;
              const slice = closeTables(parser.parseSlice(tempDiv));
              const docSize = view.state.doc.content.size;
              view.dispatch(view.state.tr.replaceRange(Math.min(insertFrom, docSize), Math.min(insertTo, docSize), slice).scrollIntoView());
              showPasteToast("success", t("tiptap.markdownConvertSuccess"));
            } catch (err) {
              console.error("Markdown paste conversion failed:", err);
              showPasteToast("error", t("tiptap.markdownConvertError"));
            }
          });
        };
        if (remoteMarkdownImages.length > 0 && remoteImagePasteModeRef.current !== "keep-remote") {
          const scope = pasteNoteScopeRef.current;
          const anchor = captureAsyncInsertAnchor(view);
          asyncInsertAnchorsRef.current.add(anchor);
          void prepareRemoteImages(text, "markdown", scope).then((preparedText) => {
            if (preparedText === null || view.isDestroyed || pasteNoteScopeRef.current !== scope) return;
            if (restoreAsyncInsertAnchor(view, anchor)) insertMarkdownText(preparedText);
          }).catch(() => {
            if (!view.isDestroyed && pasteNoteScopeRef.current === scope && restoreAsyncInsertAnchor(view, anchor)) insertMarkdownText(text);
          }).finally(() => releaseAsyncInsertAnchor(asyncInsertAnchorsRef.current, anchor));
        } else {
          insertMarkdownText(text);
        }
        return true;
      }

      // 5) 存在可用 HTML（如从网页或办公文档复制的富文本片段）：解析插入
      //    先归一化：把 <div>/<br> 伪多行段落拆成真正的多个 <p>，
      //    避免后续块级操作（toggleHeading 等）误把整段转换。
      if (html && html.trim().length > 0) {
        console.log("[paste-diag] PATH=html (normalize + parseSlice)");
        let htmlForParse = html;
        try {
          const rtf = rawRtf;
          if (rtf.length > 0 && /\\(pngblip|jpegblip)/.test(rtf)) {
            const rtfImages = extractImagesFromRtf(rtf);
            if (rtfImages.length > 0) {
              htmlForParse = mergeRtfImagesIntoHtml(html, rtfImages);
              console.log("[paste-diag] RTF images extracted=", rtfImages.length);
            }
          }
        } catch (err) {
          console.warn("[paste-diag] RTF image extraction failed:", err);
        }

        const insertPreparedHtml = (preparedHtml: string) => {
          if (view.isDestroyed) return;
          const parser = ProseMirrorDOMParser.fromSchema(view.state.schema);
          const tempDiv = document.createElement("div");
          const normalized = normalizePastedHtmlForBlocks(preparedHtml);
          tempDiv.innerHTML = normalized.html;
          try {
            const rawImgs = (preparedHtml.match(/<img[^>]*>/gi) || []).length;
            const normalizedImgs = tempDiv.querySelectorAll("img").length;
            const firstSrc = tempDiv.querySelector("img")?.getAttribute("src") || "";
            console.log("[paste-diag] raw html <img>=", rawImgs,
              " normalized <img>=", normalizedImgs,
              " isWord=", normalized.isWordSource,
              " stats=", normalized.imageStats,
              " firstSrcHead=", firstSrc.slice(0, 80));
          } catch {}
          const slice = closeTables(parser.parseSlice(tempDiv));
          try {
            let imgCountInSlice = 0;
            slice.content.descendants((node) => {
              if (node.type.name === "image") imgCountInSlice += 1;
            });
            console.log("[paste-diag] PM slice image nodes=", imgCountInSlice);
          } catch {}
          if (!pasteIntoCells(view, event, slice)) view.dispatch(view.state.tr.replaceSelection(slice).scrollIntoView());
          const failedImages = normalized.imageStats.failed;
          if (failedImages > 0) {
            const msgKey = pastedHtmlIsWordSource || normalized.isWordSource
              ? "tiptap.wordImagesNotPastable"
              : "tiptap.imagesNotLoaded";
            showPasteToast("error", t(msgKey, { count: failedImages }), 6000);
          }
        };

        if (extractRemoteImageUrls(htmlForParse).length > 0 && remoteImagePasteModeRef.current !== "keep-remote") {
          const scope = pasteNoteScopeRef.current;
          const anchor = captureAsyncInsertAnchor(view);
          asyncInsertAnchorsRef.current.add(anchor);
          void prepareRemoteImages(htmlForParse, "html", scope).then((preparedHtml) => {
            if (preparedHtml === null || view.isDestroyed || pasteNoteScopeRef.current !== scope) return;
            if (restoreAsyncInsertAnchor(view, anchor)) insertPreparedHtml(preparedHtml);
          }).catch(() => {
            if (!view.isDestroyed && pasteNoteScopeRef.current === scope && restoreAsyncInsertAnchor(view, anchor)) insertPreparedHtml(htmlForParse);
          }).finally(() => releaseAsyncInsertAnchor(asyncInsertAnchorsRef.current, anchor));
        } else {
          insertPreparedHtml(htmlForParse);
        }
        return true;
      }

      // 6) 单行纯文本或其他：直接插入
      if (text) {
        insertPlainTextPreservingParagraphs(view, text);
      }
      return true;
    } catch (err) {
      console.error("Paste handling error:", err);
      // 出错时尝试插入纯文本，避免页面崩溃
      try {
        const fallbackText = event.clipboardData?.getData("text/plain") || "";
        if (fallbackText) {
          insertPlainTextPreservingParagraphs(view, fallbackText);
        }
      } catch {}
      return true;
    }
  };
}
