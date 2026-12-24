package com.nowen.note;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.SyncFailedException;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Collections;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** 一次附件或导出文件的传输。文件用 64KB 缓冲直接读写，大文件不进内存；不依赖安卓类，便于单元测试。 */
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
    final String contentType;
    final String contentDisposition;

    Result(int status, String body, long size, String sha256, String contentType, String contentDisposition) {
      this.status = status;
      this.body = body;
      this.size = size;
      this.sha256 = sha256;
      this.contentType = contentType;
      this.contentDisposition = contentDisposition;
    }

    Result(int status, String body) { this(status, body, 0, null, null, null); }
  }

  /** total 为 0 表示服务器没有说明大小。 */
  interface Progress { void at(long loaded, long total); }

  /** 马上再下载一次也不会成功的失败。错误码回传给页面，页面据此停止自动重试；网络中断仍是普通的 IOException。 */
  static final class DownloadFailure extends IOException {
    static final String CONTENT_MISMATCH = "DOWNLOAD_INVALID";
    static final String STORAGE = "STORAGE_WRITE_FAILED";
    final String code;

    DownloadFailure(String code, Throwable cause) {
      super(code, cause);
      this.code = code;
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

  /** 导出文件先写进应用缓存目录里的 downloads/，存到系统下载目录之后由页面删除。 */
  static File resolveExportFile(File cacheDir, String name) throws IOException {
    File folder = new File(cacheDir, "downloads").getCanonicalFile();
    File file = new File(folder, name).getCanonicalFile();
    if (!folder.equals(file.getParentFile())) throw new IOException("Transfer target is not allowed");
    return file;
  }

  /** 应用在导出途中被关掉时会留下文件，可能有几百 MB。 */
  static void deleteExportsBefore(File cacheDir, long time) {
    File[] files = new File(cacheDir, "downloads").listFiles();
    if (files != null) for (File file : files) if (file.lastModified() < time) file.delete();
  }

  private static URL parse(String url) throws IOException {
    URL target = new URL(url);
    if (!"http".equals(target.getProtocol()) && !"https".equals(target.getProtocol())) throw new IOException("Transfer target is not allowed");
    return target;
  }

  Result upload(String url, String token, File file, long timeoutMs) throws IOException {
    if (!file.isFile()) throw new IOException("Local file is missing");
    long deadline = System.currentTimeMillis() + timeoutMs;
    HttpURLConnection http = open(url, authorization(token), timeoutMs);
    try {
      http.setRequestMethod("PUT");
      http.setDoOutput(true);
      http.setRequestProperty("Content-Type", "application/octet-stream");
      http.setFixedLengthStreamingMode(file.length());
      IOException interrupted = null;
      try (InputStream input = new FileInputStream(file); OutputStream output = http.getOutputStream()) {
        copy(input, output, null, -1, deadline, null);
      } catch (IOException error) {
        // 服务器可能没收完就先回了 413；读得到状态码就以它为准。
        interrupted = error;
      }
      if (cancelled) throw new IOException("Transfer cancelled");
      try {
        return new Result(http.getResponseCode(), readBody(http));
      } catch (IOException error) {
        throw interrupted != null ? interrupted : error;
      }
    } finally {
      close(http);
    }
  }

  Result download(String url, String token, File target, long expectedSize, long timeoutMs) throws IOException {
    long deadline = System.currentTimeMillis() + timeoutMs;
    return receive(open(url, authorization(token), timeoutMs), target, expectedSize, 1, deadline, null);
  }

  /** 下载大小事先未知的导出文件。idleMs 是最多等多久没有新数据，总时长不限。 */
  Result downloadExport(String url, Map<String, String> headers, File target, long idleMs, Progress progress) throws IOException {
    // 先存进缓存，再复制到系统下载目录，两份都要放得下。
    return receive(open(url, headers, idleMs), target, 0, 2, Long.MAX_VALUE, progress);
  }

  private Result receive(HttpURLConnection http, File target, long expectedSize, int copies, long deadline, Progress progress) throws IOException {
    boolean complete = false;
    try {
      int status = http.getResponseCode();
      if (status != HttpURLConnection.HTTP_OK) return new Result(status, readBody(http));
      File parent = target.getParentFile();
      if (parent == null || (!parent.isDirectory() && !parent.mkdirs())) throw new DownloadFailure(DownloadFailure.STORAGE, null);
      MessageDigest digest = MessageDigest.getInstance("SHA-256");
      long declared = http.getContentLengthLong();
      // 放不下就不读正文，免得每次重试都白费流量。读不到剩余空间时返回 0，照常下载。
      long usable = parent.getUsableSpace();
      if (usable > 0 && usable / copies < Math.max(expectedSize, declared)) throw new DownloadFailure(DownloadFailure.STORAGE, null);
      long size;
      try (InputStream input = http.getInputStream(); FileOutputStream output = new FileOutputStream(target)) {
        size = copy(input, output, digest, expectedSize > 0 ? expectedSize : -1, deadline,
          progress == null ? null : (loaded, total) -> progress.at(loaded, Math.max(0, declared)));
        output.getFD().sync();
      } catch (FileNotFoundException | SyncFailedException error) {
        throw new DownloadFailure(DownloadFailure.STORAGE, error);
      }
      if (cancelled) throw new IOException("Transfer cancelled");
      if (declared >= 0 && size != declared) throw new IOException("Attachment download is incomplete");
      StringBuilder hash = new StringBuilder(64);
      for (byte value : digest.digest()) hash.append(Character.forDigit((value >> 4) & 15, 16)).append(Character.forDigit(value & 15, 16));
      complete = true;
      return new Result(status, "", size, hash.toString(), http.getContentType(), http.getHeaderField("Content-Disposition"));
    } catch (java.security.NoSuchAlgorithmException error) {
      throw new IOException(error);
    } finally {
      close(http);
      if (!complete) target.delete();
    }
  }

  private static Map<String, String> authorization(String token) { return Collections.singletonMap("Authorization", "Bearer " + token); }

  private HttpURLConnection open(String url, Map<String, String> headers, long timeoutMs) throws IOException {
    HttpURLConnection http = (HttpURLConnection) parse(url).openConnection();
    connection = http;
    if (cancelled) throw new IOException("Transfer cancelled");
    http.setConnectTimeout(CONNECT_TIMEOUT_MS);
    http.setReadTimeout((int) Math.min(Integer.MAX_VALUE, Math.max(1, timeoutMs)));
    // 跟随重定向会把令牌带到别的主机。
    http.setInstanceFollowRedirects(false);
    http.setUseCaches(false);
    http.setRequestProperty("Accept-Encoding", "identity");
    for (Map.Entry<String, String> header : headers.entrySet()) http.setRequestProperty(header.getKey(), header.getValue());
    return http;
  }

  private void close(HttpURLConnection http) {
    connection = null;
    http.disconnect();
  }

  private long copy(InputStream input, OutputStream output, MessageDigest digest, long limit, long deadline, Progress progress) throws IOException {
    byte[] buffer = new byte[BUFFER_BYTES];
    long total = 0;
    int count;
    while ((count = input.read(buffer)) >= 0) {
      if (cancelled) throw new IOException("Transfer cancelled");
      if (System.currentTimeMillis() > deadline) throw new IOException("Transfer timed out");
      total += count;
      if (limit >= 0 && total > limit) throw new DownloadFailure(DownloadFailure.CONTENT_MISMATCH, null);
      if (digest != null) digest.update(buffer, 0, count);
      try {
        output.write(buffer, 0, count);
      } catch (IOException error) {
        // 只有下载才计算哈希，这时写的是本机文件；上传写的是网络。
        throw digest != null ? new DownloadFailure(DownloadFailure.STORAGE, error) : error;
      }
      if (progress != null) progress.at(total, 0);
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
