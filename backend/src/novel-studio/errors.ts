import { AppError } from "../lib/app-error.js";

/** 网文工坊的业务错误；message 直接展示给用户，不得包含正文或设定内容。 */
export class NovelStudioError extends AppError {
  constructor(status: 400 | 403 | 404 | 409 | 413, code: string, message: string) {
    super(code, message, { status });
    this.name = "NovelStudioError";
  }
}

export const projectNotFound = () => new NovelStudioError(404, "NOVEL_PROJECT_NOT_FOUND", "作品不存在或无权访问");
export const noteNotFound = () => new NovelStudioError(404, "NOTE_NOT_FOUND", "笔记不存在或无权访问");
export const invalidInput = (message: string) => new NovelStudioError(400, "INVALID_INPUT", message);
