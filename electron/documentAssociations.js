"use strict";

// macOS 作为备选应用、Linux 声明已有 MIME、Store 由清单注册。
module.exports = [
  {
    ext: "docx", name: "Word Document", role: "Viewer", rank: "Alternate",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  },
  {
    ext: "xlsx", name: "Excel Workbook", role: "Viewer", rank: "Alternate",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  },
  {
    ext: "pptx", name: "PowerPoint Presentation", role: "Viewer", rank: "Alternate",
    mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  },
  {
    ext: "pdf", name: "PDF Document", role: "Viewer", rank: "Alternate",
    mimeType: "application/pdf",
  },
];
