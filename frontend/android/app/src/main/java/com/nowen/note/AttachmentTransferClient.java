package com.nowen.note;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** 一次附件传输。文件用 64KB 缓冲直接读写，大文件不进内存；不依赖安卓类，便于单元测试。 */
final class AttachmentTransferClient {
  private static final int BUFFER_BYTES = 64 * 1024;
  private static final int MAX_BODY_BYTES = 64 * 1024;
  private static final int CONNECT_TIMEOUT_MS = 15_000;
  private static final Pattern BLOB_PATH = Pattern.compile("/api/sync/v2/blob/([A-Za-z0-9][A-Za-z0-9_-]{0,127})$");

  static final class Result {
    final int status;
    final String body;
    final long size;
    final String sha256;

    Result(int status, String body, long size, String sha256) {
      this.status = status;
      this.body = body;
      this.size = size;
      this.sha256 = sha256;
    }
  }

  private volatile boolean cancelled;
  private volatile HttpURLConnection connection;

  void cancel() {
    cancelled = true;
    HttpURLConnection active = connection;
    if (active != null) active.disconnect();
  }

  /** 只允许应用私有目录里的 attachments/，并且文件名要和地址里的附件编号对得上。 */
  static File resolveFile(File filesDir, String relativePath, String url) throws IOException {
    File file = new File(filesDir, relativePath).getCanonicalFile();
    String allowed = new File(filesDir, "attachments").getCanonicalPath() + File.separator;
    Matcher blob = BLOB_PATH.matcher(parse(url).getPath());
    if (!blob.find() || !file.getPath().startsWith(allowed)) throw new IOException("Transfer target is not allowed");
    String id = blob.group(1);
    if (!file.getName().equals(id) && !file.getName().startsWith("." + id + ".tmp-")) throw new IOException("Transfer target is not allowed");
    return file;
  }

  private static URL parse(String url) throws IOException {
    URL target = new URL(url);
    if (!"http".equals(target.getProtocol()) && !"https".equals(target.getProtocol())) throw new IOException("Transfer target is not allowed");
    return target;
  }

  Result upload(String url, String token, File file, long timeoutMs) throws IOException {
    if (!file.isFile()) throw new IOException("Local file is missing");
    long deadline = System.currentTimeMillis() + timeoutMs;
    HttpURLConnection http = open(url, token, timeoutMs);
    try {
      http.setRequestMethod("PUT");
      http.setDoOutput(true);
      http.setRequestProperty("Content-Type", "application/octet-stream");
      http.setFixedLengthStreamingMode(file.length());
      IOException interrupted = null;
      try (InputStream input = new FileInputStream(file); OutputStream output = http.getOutputStream()) {
        copy(input, output, null, -1, deadline);
      } catch (IOException error) {
        // 服务器可能没收完就先回了 413；读得到状态码就以它为准。
        interrupted = error;
      }
      if (cancelled) throw new IOException("Transfer cancelled");
      try {
        return new Result(http.getResponseCode(), readBody(http), 0, null);
      } catch (IOException error) {
        throw interrupted != null ? interrupted : error;
      }
    } finally {
      close(http);
    }
  }

  Result download(String url, String token, File target, long expectedSize, long timeoutMs) throws IOException {
    long deadline = System.currentTimeMillis() + timeoutMs;
    HttpURLConnection http = open(url, token, timeoutMs);
    boolean complete = false;
    try {
      int status = http.getResponseCode();
      if (status != HttpURLConnection.HTTP_OK) return new Result(status, readBody(http), 0, null);
      File parent = target.getParentFile();
      if (parent == null || (!parent.isDirectory() && !parent.mkdirs())) throw new IOException("Unable to create attachment directory");
      MessageDigest digest = MessageDigest.getInstance("SHA-256");
      long declared = http.getContentLengthLong();
      long size;
      try (InputStream input = http.getInputStream(); FileOutputStream output = new FileOutputStream(target)) {
        size = copy(input, output, digest, expectedSize > 0 ? expectedSize : -1, deadline);
        output.getFD().sync();
      }
      if (cancelled) throw new IOException("Transfer cancelled");
      if (declared >= 0 && size != declared) throw new IOException("Attachment download is incomplete");
      StringBuilder hash = new StringBuilder(64);
      for (byte value : digest.digest()) hash.append(Character.forDigit((value >> 4) & 15, 16)).append(Character.forDigit(value & 15, 16));
      complete = true;
      return new Result(status, "", size, hash.toString());
    } catch (java.security.NoSuchAlgorithmException error) {
      throw new IOException(error);
    } finally {
      close(http);
      if (!complete) target.delete();
    }
  }

  private HttpURLConnection open(String url, String token, long timeoutMs) throws IOException {
    HttpURLConnection http = (HttpURLConnection) parse(url).openConnection();
    connection = http;
    if (cancelled) throw new IOException("Transfer cancelled");
    http.setConnectTimeout(CONNECT_TIMEOUT_MS);
    http.setReadTimeout((int) Math.min(Integer.MAX_VALUE, Math.max(1, timeoutMs)));
    // 跟随重定向会把令牌带到别的主机。
    http.setInstanceFollowRedirects(false);
    http.setUseCaches(false);
    http.setRequestProperty("Accept-Encoding", "identity");
    http.setRequestProperty("Authorization", "Bearer " + token);
    return http;
  }

  private void close(HttpURLConnection http) {
    connection = null;
    http.disconnect();
  }

  private long copy(InputStream input, OutputStream output, MessageDigest digest, long limit, long deadline) throws IOException {
    byte[] buffer = new byte[BUFFER_BYTES];
    long total = 0;
    int count;
    while ((count = input.read(buffer)) >= 0) {
      if (cancelled) throw new IOException("Transfer cancelled");
      if (System.currentTimeMillis() > deadline) throw new IOException("Transfer timed out");
      total += count;
      if (limit >= 0 && total > limit) throw new IOException("Attachment is larger than expected");
      if (digest != null) digest.update(buffer, 0, count);
      output.write(buffer, 0, count);
    }
    return total;
  }

  private static String readBody(HttpURLConnection http) throws IOException {
    InputStream source = http.getResponseCode() >= 400 ? http.getErrorStream() : http.getInputStream();
    if (source == null) return "";
    try (InputStream input = source; ByteArrayOutputStream body = new ByteArrayOutputStream()) {
      byte[] buffer = new byte[4096];
      int count;
      while (body.size() < MAX_BODY_BYTES && (count = input.read(buffer, 0, Math.min(buffer.length, MAX_BODY_BYTES - body.size()))) >= 0) body.write(buffer, 0, count);
      return new String(body.toByteArray(), StandardCharsets.UTF_8);
    }
  }
}
