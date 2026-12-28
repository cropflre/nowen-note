import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Image from "@tiptap/extension-image";
import { NodeSelection } from "@tiptap/pm/state";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@/lib/imageNodeTransformBootstrap";
import {
  allowImageResizeThroughMobileBackdrop,
  applyImageTransformLayout,
  findImageTransformWrapper,
  updateImageAttributesAt,
} from "@/components/EditorImageTransformBridge";

describe("EditorImageTransformBridge", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("finds the inline-block image wrapper inside a React NodeView", () => {
    document.body.innerHTML = `
      <span class="react-renderer node-image">
        <span class="resizable-image-wrapper" style="display: inline-block">
          <img src="/image.png">
        </span>
      </span>
    `;
    const nodeView = document.querySelector<HTMLElement>(".react-renderer")!;
    const wrapper = document.querySelector<HTMLElement>(".resizable-image-wrapper")!;

    expect(findImageTransformWrapper(nodeView)).toBe(wrapper);
    expect(findImageTransformWrapper(nodeView)).not.toBe(nodeView);
  });

  it("keeps supporting a DOM node nested inside the image wrapper", () => {
    document.body.innerHTML = `
      <span class="resizable-image-wrapper"><img src="/image.png"></span>
    `;
    const image = document.querySelector<HTMLElement>("img")!;

    expect(findImageTransformWrapper(image)).toBe(
      document.querySelector(".resizable-image-wrapper"),
    );
  });

  it("reserves the rotated visual bounds while keeping handles and the px badge upright", () => {
    document.body.innerHTML = `
      <p id="parent">
        <span class="resizable-image-wrapper" style="transform: rotate(90deg); margin: 0">
          <img src="/image.png" width="600" style="width: 600px; height: auto; max-width: 100%">
          <span data-controls style="position:absolute;inset:0">
            <span data-handle style="cursor:nwse-resize"></span>
            <span data-size>600px</span>
          </span>
        </span>
      </p>
    `;
    const parent = document.querySelector<HTMLElement>("#parent")!;
    const wrapper = document.querySelector<HTMLElement>(".resizable-image-wrapper")!;
    const image = wrapper.querySelector<HTMLImageElement>("img")!;
    const handle = wrapper.querySelector<HTMLElement>("[data-handle]")!;
    const badge = wrapper.querySelector<HTMLElement>("[data-size]")!;
    Object.defineProperty(parent, "clientWidth", { value: 800, configurable: true });
    Object.defineProperties(image, {
      naturalWidth: { value: 1200, configurable: true },
      naturalHeight: { value: 600, configurable: true },
      offsetWidth: { value: 600, configurable: true },
      offsetHeight: { value: 300, configurable: true },
    });

    expect(applyImageTransformLayout(wrapper, 90, true)).toBe(true);
    expect(wrapper.style.transform).toBe("none");
    expect(wrapper.style.width).toBe("300px");
    expect(wrapper.style.height).toBe("600px");
    expect(image.style.position).toBe("absolute");
    expect(image.style.transform).toContain("translate(-50%, -50%)");
    expect(image.style.transform).toContain("rotate(90deg)");
    expect(image.style.transform).toContain("scaleX(-1)");
    expect(handle.style.cursor).toBe("nwse-resize");
    expect(badge.style.transform).toBe("");

    const observer = new MutationObserver(() => {});
    observer.observe(wrapper, { attributes: true, subtree: true });
    expect(applyImageTransformLayout(wrapper, 90, true)).toBe(true);
    expect(observer.takeRecords().map((event) => event.attributeName)).toEqual([]);
    observer.disconnect();
  });

  it("keeps quarter-turn images on their own line and restores inline flow after reset", () => {
    document.body.innerHTML = `
      <p id="parent">
        before
        <span class="react-renderer node-image">
          <span class="resizable-image-wrapper" style="margin: 0">
            <img src="/image.png" width="600">
          </span>
        </span>
        after
      </p>
    `;
    const parent = document.querySelector<HTMLElement>("#parent")!;
    const nodeView = document.querySelector<HTMLElement>(".react-renderer.node-image")!;
    const wrapper = document.querySelector<HTMLElement>(".resizable-image-wrapper")!;
    const image = wrapper.querySelector<HTMLImageElement>("img")!;
    Object.defineProperty(parent, "clientWidth", { value: 800, configurable: true });
    Object.defineProperties(image, {
      naturalWidth: { value: 1200, configurable: true },
      naturalHeight: { value: 600, configurable: true },
      offsetWidth: { value: 600, configurable: true },
      offsetHeight: { value: 300, configurable: true },
    });

    expect(applyImageTransformLayout(wrapper, 90, false)).toBe(true);
    expect(nodeView.style.display).toBe("block");

    expect(applyImageTransformLayout(wrapper, 0, false)).toBe(true);
    expect(nodeView.style.display).toBe("inline");
  });

  it("reflows automatic image widths after the editor column expands (DCC-002)", () => {
    document.body.innerHTML = `
      <div class="ProseMirror">
        <p>
          <span class="react-renderer node-image">
            <span class="resizable-image-wrapper" style="margin: 0"><img></span>
          </span>
        </p>
      </div>
    `;
    const column = document.querySelector("p")!;
    const wrapper = document.querySelector<HTMLElement>(".resizable-image-wrapper")!;
    const image = wrapper.querySelector("img")!;
    let columnWidth = 180;
    Object.defineProperty(column, "clientWidth", { get: () => columnWidth });
    Object.defineProperty(column.parentElement!, "clientWidth", { get: () => columnWidth });
    Object.defineProperties(image, {
      naturalWidth: { value: 1200 },
      naturalHeight: { value: 600 },
      offsetWidth: { value: 180 },
    });

    expect(applyImageTransformLayout(wrapper, 0, false)).toBe(true);
    expect(wrapper.style.width).toBe("180px");
    columnWidth = 800;
    expect(applyImageTransformLayout(wrapper, 0, false)).toBe(true);
    expect(wrapper.style.width).toBe("800px");
    expect(image.style.height).toBe("400px");
    expect(image.hasAttribute("width")).toBe(false);
  });

  it("fits automatic and explicitly resized images to their own text column", () => {
    document.body.innerHTML = `
      <div class="ProseMirror">
        <blockquote><p>
          <span class="react-renderer node-image">
            <span class="resizable-image-wrapper" style="margin: 0"><img></span>
          </span>
        </p></blockquote>
      </div>
    `;
    const column = document.querySelector("p")!;
    const flowHost = column.querySelector<HTMLElement>(".react-renderer")!;
    const wrapper = column.querySelector<HTMLElement>(".resizable-image-wrapper")!;
    const image = wrapper.querySelector("img")!;
    Object.defineProperty(document.querySelector(".ProseMirror")!, "clientWidth", { value: 900 });
    Object.defineProperty(column, "clientWidth", { value: 420 });
    Object.defineProperty(flowHost, "clientWidth", { value: 180 });
    Object.defineProperties(image, {
      naturalWidth: { value: 1000 },
      naturalHeight: { value: 500 },
      offsetWidth: { value: 180 },
    });

    expect(applyImageTransformLayout(wrapper, 90, false)).toBe(true);
    expect(image.style.width).toBe("420px");
    expect(wrapper.style.width).toBe("210px");
    image.setAttribute("width", "320");
    expect(applyImageTransformLayout(wrapper, 0, false)).toBe(true);
    expect(wrapper.style.width).toBe("320px");
    expect(image.getAttribute("width")).toBe("320");
  });

  it("waits for decoded dimensions rather than freezing an imported stretched ratio", () => {
    document.body.innerHTML = '<p><span class="resizable-image-wrapper"><img width="600" height="600"></span></p>';
    const wrapper = document.querySelector<HTMLElement>(".resizable-image-wrapper")!;
    const image = wrapper.querySelector("img")!;
    Object.defineProperties(image, {
      offsetWidth: { value: 600, configurable: true },
      offsetHeight: { value: 600, configurable: true },
    });
    expect(applyImageTransformLayout(wrapper, 0, false)).toBe(false);
    Object.defineProperties(image, {
      naturalWidth: { value: 1200, configurable: true },
      naturalHeight: { value: 600, configurable: true },
    });
    const frame = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => { callback(0); return 1; });
    image.dispatchEvent(new Event("load"));
    expect(image.style.width).toBe("600px");
    expect(image.style.height).toBe("300px");
    expect(image.getAttribute("width")).toBe("600");
    frame.mockRestore();
  });

  it("lets the first resize gesture pass through the compact mobile sheet backdrop", () => {
    document.body.innerHTML = `
      <button aria-label="关闭图片操作" style="pointer-events:auto"></button>
      <button aria-label="Close image actions"></button>
    `;

    expect(allowImageResizeThroughMobileBackdrop()).toBe(2);
    document.querySelectorAll<HTMLButtonElement>("button").forEach((button) => {
      expect(button.style.pointerEvents).toBe("none");
      expect(button.dataset.nowenImageBackdropPassthrough).toBe("true");
    });
  });

  it("updates a selected inline image without dispatching focus and keeps its NodeSelection", () => {
    const editor = new Editor({
      extensions: [StarterKit, Image.configure({ inline: true })],
      content: {
        type: "doc",
        content: [{
          type: "paragraph",
          content: [{
            type: "image",
            attrs: { src: "/image.png", rotation: 0, flipX: false },
          }],
        }],
      },
    });

    editor.view.dispatch(
      editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 1)),
    );
    expect(editor.state.selection).toBeInstanceOf(NodeSelection);

    expect(updateImageAttributesAt(editor, 1, { rotation: 90 })).toBe(true);
    expect(editor.state.doc.nodeAt(1)?.attrs.rotation).toBe(90);
    expect(editor.state.doc.nodeAt(1)?.attrs.src).toBe("/image.png");
    expect(editor.state.selection).toBeInstanceOf(NodeSelection);
    expect(editor.state.selection.from).toBe(1);
    expect((editor.state.selection as NodeSelection).node.attrs.rotation).toBe(90);
    editor.destroy();
  });
});
