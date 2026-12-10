import Image from "@tiptap/extension-image";
import TurndownService from "turndown";
import { persistentImageTransformAttributes } from "./imageNodeTransformAttributes";

export {
  getPersistentImageTransform,
  normalizeImageBorder,
  normalizeImageFlipX,
  normalizeImageRotation,
  resolveImageBorderVisible,
  type ImageBorderMode,
  type ImageRotation,
} from "./imageNodeTransformAttributes";

const INSTALL_KEY = "__NOWEN_IMAGE_TRANSFORM_ATTRS_V1__";
const TURNDOWN_INSTALL_KEY = "__NOWEN_IMAGE_TRANSFORM_TURNDOWN_V1__";

/**
 * Install persistent, non-destructive image transform attributes on Tiptap's shared Image
 * extension before any editor/import/export schema is created. Existing Image.extend()
 * callers inherit these attributes through `this.parent?.()`.
 */
export function installPersistentImageTransformAttributes(): void {
  const extension = Image as any;
  if (extension[INSTALL_KEY]) return;

  const config = extension.config as {
    addAttributes?: (...args: any[]) => Record<string, any>;
  };
  const originalAddAttributes = config.addAttributes;
  config.addAttributes = function patchedImageAttributes(this: any) {
    const inherited = originalAddAttributes?.call(this) || {};
    return {
      ...inherited,
      ...persistentImageTransformAttributes,
    };
  };
  extension[INSTALL_KEY] = true;
}

/** Preserve transformed or border-customized images as CommonMark-compatible raw HTML islands. */
export function installImageTransformTurndownGuard(): void {
  const prototype = TurndownService.prototype as any;
  if (prototype[TURNDOWN_INSTALL_KEY]) return;
  const originalTurndown = prototype.turndown;
  prototype.turndown = function guardedTurndown(input: unknown): string {
    if (typeof input !== "string" || !/data-image-(?:rotation|flip-x|border)\s*=/i.test(input)) {
      return originalTurndown.call(this, input);
    }
    const preserved: string[] = [];
    const prepared = input.replace(/<img\b[^>]*>/gi, (tag) => {
      if (!/data-image-(?:rotation|flip-x|border)\s*=/i.test(tag)) return tag;
      const token = `NOWENIMAGETRANSFORM${preserved.length}TOKEN`;
      preserved.push(tag);
      return token;
    });
    let markdown = String(originalTurndown.call(this, prepared));
    preserved.forEach((tag, index) => {
      markdown = markdown.split(`NOWENIMAGETRANSFORM${index}TOKEN`).join(tag);
    });
    return markdown;
  };
  prototype[TURNDOWN_INSTALL_KEY] = true;
}

installPersistentImageTransformAttributes();
installImageTransformTurndownGuard();
