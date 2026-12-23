package com.nowen.note;

import java.nio.charset.StandardCharsets;

/** 保存、打开和分享附件时使用的文件名。 */
final class AttachmentFileName {
  /** 文件系统按字节限制文件名长度，留出系统重名时追加「 (1)」的余量。 */
  private static final int MAX_BYTES = 200;

  private AttachmentFileName() {}

  static String sanitize(String raw) {
    String value = raw == null ? "" : raw.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}\\u202A-\\u202E\\u2066-\\u2069]", "_").trim();
    value = value.replaceAll("^[.\\s]+", "").replaceAll("[.\\s]+$", "");
    if (value.isEmpty()) return "attachment";
    if (bytes(value) <= MAX_BYTES) return value;
    int dot = value.lastIndexOf('.');
    String extension = dot > 0 && bytes(value.substring(dot)) <= 20 ? value.substring(dot) : "";
    String name = value.substring(0, value.length() - extension.length());
    while (bytes(name) + bytes(extension) > MAX_BYTES) name = name.substring(0, name.offsetByCodePoints(name.length(), -1));
    return name + extension;
  }

  private static int bytes(String value) { return value.getBytes(StandardCharsets.UTF_8).length; }
}
