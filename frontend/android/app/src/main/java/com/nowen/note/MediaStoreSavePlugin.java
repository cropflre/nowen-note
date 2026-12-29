package com.nowen.note;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ComponentName;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.MimeTypeMap;

import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Pattern;

/**
 * Android export bridge:
 * - MediaStore gallery writes (Android 10+ scoped storage, no broad permission)
 * - ACTION_CREATE_DOCUMENT for user-selected Files locations
 * - FileProvider-backed native share sheet
 * - opening the concrete content:// result after export
 */
@CapacitorPlugin(name = "MediaStoreSave")
public class MediaStoreSavePlugin extends Plugin {

    private static byte[] decodeRequiredBase64(PluginCall call) {
        String base64Data = call.getString("base64Data");
        if (base64Data == null || base64Data.isEmpty()) {
            throw new IllegalArgumentException("base64Data is required");
        }
        return Base64.decode(base64Data, Base64.DEFAULT);
    }

    private static String safeFileName(String raw, String fallback) {
        String value = raw == null || raw.trim().isEmpty() ? fallback : raw.trim();
        value = value.replaceAll("[\\\\/:*?\"<>|\\x00-\\x1F]", "_");
        return value.length() > 180 ? value.substring(0, 180) : value;
    }

    private String resolveDisplayName(Uri uri, String fallback) {
        if (uri == null) return fallback;
        try (Cursor cursor = getContext().getContentResolver().query(
                uri,
                new String[] { MediaStore.MediaColumns.DISPLAY_NAME },
                null,
                null,
                null
        )) {
            if (cursor != null && cursor.moveToFirst()) {
                int index = cursor.getColumnIndex(MediaStore.MediaColumns.DISPLAY_NAME);
                if (index >= 0) {
                    String value = cursor.getString(index);
                    if (value != null && !value.isEmpty()) return value;
                }
            }
        } catch (Exception ignored) {
            // URI itself remains a valid fallback.
        }
        return fallback;
    }

    /** 系统给重名文件的编号：a.pdf、a (1).pdf。 */
    static boolean isSameOrNumbered(String saved, String fileName) {
        int dot = fileName.lastIndexOf('.');
        String name = dot > 0 ? fileName.substring(0, dot) : fileName;
        String extension = dot > 0 ? fileName.substring(dot) : "";
        return saved != null && saved.matches(Pattern.quote(name) + "( \\(\\d+\\))?" + Pattern.quote(extension));
    }

    /**
     * 存过的文件被其他程序直接删掉后，系统媒体库可能还留着那条记录，再存同名文件会因重名失败。
     * 这里只查得到本应用自己的记录，确认文件已经不在才删。
     */
    private void forgetMissingFiles(Uri collection, String folder, String fileName) {
        ContentResolver resolver = getContext().getContentResolver();
        String[] columns = { MediaStore.MediaColumns._ID, MediaStore.MediaColumns.DISPLAY_NAME };
        try (Cursor saved = resolver.query(collection, columns, MediaStore.MediaColumns.RELATIVE_PATH + "=?", new String[] { folder + "/" }, null)) {
            while (saved != null && saved.moveToNext()) {
                if (!isSameOrNumbered(saved.getString(1), fileName)) continue;
                Uri entry = ContentUris.withAppendedId(collection, saved.getLong(0));
                try (ParcelFileDescriptor ignored = resolver.openFileDescriptor(entry, "r")) {
                    // 文件还在，保留。
                } catch (FileNotFoundException missing) {
                    resolver.delete(entry, null, null);
                }
            }
        } catch (Exception ignored) {
            // 清理不成功不影响这次保存。
        }
    }

    @PluginMethod
    public void saveImage(PluginCall call) {
        String fileName = safeFileName(call.getString("fileName"), "image.png");
        String mimeType = call.getString("mimeType", "image/png");
        String relativePath = call.getString(
                "relativePath",
                Environment.DIRECTORY_PICTURES + "/Nowen Note"
        );
        Uri uri = null;

        try {
            byte[] data = decodeRequiredBase64(call);
            ContentValues values = new ContentValues();
            values.put(MediaStore.Images.Media.DISPLAY_NAME, fileName);
            values.put(MediaStore.Images.Media.MIME_TYPE, mimeType);

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                forgetMissingFiles(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, relativePath, fileName);
                values.put(MediaStore.Images.Media.RELATIVE_PATH, relativePath);
                values.put(MediaStore.Images.Media.IS_PENDING, 1);
            }

            uri = getContext().getContentResolver().insert(
                    MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
                    values
            );
            if (uri == null) throw new IOException("Failed to create MediaStore entry");

            try (OutputStream stream = getContext().getContentResolver().openOutputStream(uri)) {
                if (stream == null) throw new IOException("Failed to open MediaStore output stream");
                stream.write(data);
                stream.flush();
            }

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                values.clear();
                values.put(MediaStore.Images.Media.IS_PENDING, 0);
                getContext().getContentResolver().update(uri, values, null, null);
            }

            JSObject result = new JSObject();
            result.put("success", true);
            result.put("uri", uri.toString());
            result.put("displayPath", relativePath + "/" + fileName);
            call.resolve(result);
        } catch (Exception error) {
            if (uri != null) {
                try { getContext().getContentResolver().delete(uri, null, null); } catch (Exception ignored) {}
            }
            call.reject(getContext().getString(R.string.media_save_image_failed, error.getMessage()), error);
        }
    }

    @PluginMethod
    public void saveFile(PluginCall call) {
        try {
            // Validate data before opening the system picker; the original value remains on PluginCall
            // and is decoded again in saveFileResult after the user chooses a destination.
            decodeRequiredBase64(call);
            String fileName = safeFileName(call.getString("fileName"), "nowen-note-export.bin");
            String mimeType = call.getString("mimeType", "application/octet-stream");

            Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType(mimeType);
            intent.putExtra(Intent.EXTRA_TITLE, fileName);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            startActivityForResult(call, intent, "saveFileResult");
        } catch (Exception error) {
            call.reject(getContext().getString(R.string.media_picker_failed, error.getMessage()), error);
        }
    }

    @ActivityCallback
    private void saveFileResult(PluginCall call, ActivityResult activityResult) {
        if (call == null) return;
        Intent dataIntent = activityResult.getData();
        if (activityResult.getResultCode() != Activity.RESULT_OK || dataIntent == null || dataIntent.getData() == null) {
            JSObject canceled = new JSObject();
            canceled.put("success", false);
            canceled.put("canceled", true);
            canceled.put("uri", "");
            call.resolve(canceled);
            return;
        }

        Uri uri = dataIntent.getData();
        String fileName = safeFileName(call.getString("fileName"), "nowen-note-export.bin");
        try {
            byte[] bytes = decodeRequiredBase64(call);
            try (OutputStream stream = getContext().getContentResolver().openOutputStream(uri, "w")) {
                if (stream == null) throw new IOException("Unable to open selected document");
                stream.write(bytes);
                stream.flush();
            }

            try {
                int flags = dataIntent.getFlags() & (
                        Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                );
                getContext().getContentResolver().takePersistableUriPermission(uri, flags);
            } catch (Exception ignored) {
                // Some document providers do not offer persistable grants; the write already succeeded.
            }

            JSObject result = new JSObject();
            result.put("success", true);
            result.put("canceled", false);
            result.put("uri", uri.toString());
            result.put("displayPath", resolveDisplayName(uri, fileName));
            call.resolve(result);
        } catch (Exception error) {
            call.reject(getContext().getString(R.string.media_write_failed, error.getMessage()), error);
        }
    }

    @PluginMethod
    public void shareFiles(PluginCall call) {
        JSArray input = call.getArray("files");
        if (input == null || input.length() == 0) {
            call.reject("files is required");
            return;
        }

        try {
            File shareDir = new File(getContext().getCacheDir(), "note-image-exports");
            if (!shareDir.exists() && !shareDir.mkdirs()) {
                throw new IOException("Unable to create share cache directory");
            }

            File[] oldFiles = shareDir.listFiles();
            if (oldFiles != null) {
                long cutoff = System.currentTimeMillis() - 24L * 60L * 60L * 1000L;
                for (File old : oldFiles) {
                    if (old.isFile() && old.lastModified() < cutoff) {
                        try { old.delete(); } catch (Exception ignored) {}
                    }
                }
            }

            ArrayList<Uri> uris = new ArrayList<>();
            String commonMime = null;
            for (int index = 0; index < input.length(); index++) {
                JSONObject item = input.getJSONObject(index);
                String encoded = item.optString("base64Data", "");
                if (encoded.isEmpty()) throw new IllegalArgumentException("files[" + index + "].base64Data is required");
                String fileName = safeFileName(item.optString("fileName", "export-" + index + ".bin"), "export-" + index + ".bin");
                String mimeType = item.optString("mimeType", "application/octet-stream");
                if (commonMime == null) commonMime = mimeType;
                else if (!commonMime.equals(mimeType)) commonMime = "*/*";

                File target = new File(shareDir, System.currentTimeMillis() + "-" + index + "-" + fileName);
                try (FileOutputStream stream = new FileOutputStream(target)) {
                    stream.write(Base64.decode(encoded, Base64.DEFAULT));
                    stream.flush();
                }
                Uri uri = FileProvider.getUriForFile(
                        getContext(),
                        getContext().getPackageName() + ".fileprovider",
                        target
                );
                uris.add(uri);
            }

            Intent shareIntent;
            if (uris.size() == 1) {
                shareIntent = new Intent(Intent.ACTION_SEND);
                shareIntent.putExtra(Intent.EXTRA_STREAM, uris.get(0));
            } else {
                shareIntent = new Intent(Intent.ACTION_SEND_MULTIPLE);
                shareIntent.putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris);
            }
            shareIntent.setType(commonMime == null ? "*/*" : commonMime);
            shareIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);

            ClipData clipData = new ClipData(
                    getContext().getString(R.string.media_share_export_label),
                    new String[] { commonMime == null ? "*/*" : commonMime },
                    new ClipData.Item(uris.get(0))
            );
            for (int index = 1; index < uris.size(); index++) {
                clipData.addItem(new ClipData.Item(uris.get(index)));
            }
            shareIntent.setClipData(clipData);

            String title = call.getString("title", getContext().getString(R.string.media_share_export_title));
            getActivity().startActivity(Intent.createChooser(shareIntent, title));

            JSObject result = new JSObject();
            result.put("success", true);
            result.put("count", uris.size());
            call.resolve(result);
        } catch (Exception error) {
            call.reject(getContext().getString(R.string.media_share_failed, error.getMessage()), error);
        }
    }

    @PluginMethod
    public void openUri(PluginCall call) {
        String rawUri = call.getString("uri");
        String mimeType = call.getString("mimeType", "*/*");
        if (rawUri == null || rawUri.isEmpty()) {
            call.reject("uri is required");
            return;
        }

        try {
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(Uri.parse(rawUri), mimeType);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getActivity().startActivity(openWithOtherApp(intent));
            JSObject result = new JSObject();
            result.put("success", true);
            call.resolve(result);
        } catch (ActivityNotFoundException error) {
            rejectFileError(call, error);
        } catch (Exception error) {
            call.reject(getContext().getString(R.string.media_open_failed, error.getMessage()), error);
        }
    }

    /** 本应用为了导入也登记了“打开文件”。不排除自己的话，点“用其他应用打开”会又回到自己的导入界面。 */
    private Intent openWithOtherApp(Intent intent) {
        String own = getContext().getPackageName();
        List<String> packages = new ArrayList<>();
        for (ResolveInfo app : getContext().getPackageManager().queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY)) {
            packages.add(app.activityInfo.packageName);
        }
        if (!hasOtherApp(own, packages)) throw new ActivityNotFoundException();
        return Intent.createChooser(intent, null)
                .putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, new ComponentName[] { new ComponentName(getContext(), MainActivity.class) });
    }

    static boolean hasOtherApp(String own, List<String> packages) {
        for (String name : packages) if (!own.equals(name)) return true;
        return false;
    }

    private static final ExecutorService FILE_EXECUTOR = Executors.newCachedThreadPool();
    private static final long SHARED_COPY_TTL_MS = 24L * 60L * 60L * 1000L;

    /** 只接受应用自己目录里的文件。 */
    private File resolveOwnFile(PluginCall call) throws IOException {
        String path = call.getString("path", "");
        File file = new File(path == null ? "" : path).getCanonicalFile();
        String files = getContext().getFilesDir().getCanonicalPath() + File.separator;
        String cache = getContext().getCacheDir().getCanonicalPath() + File.separator;
        if (!(file.getPath().startsWith(files) || file.getPath().startsWith(cache)) || !file.isFile()) {
            throw new IOException("Source file is not available");
        }
        return file;
    }

    /** 类型以扩展名为准：两者对不上时系统会擅自给文件名追加扩展名。 */
    private static String mimeTypeFor(String fileName, String declared) {
        int dot = fileName.lastIndexOf('.');
        String extension = dot >= 0 ? fileName.substring(dot + 1).toLowerCase(Locale.ROOT) : "";
        String known = MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension);
        if (known != null) return known;
        return extension.isEmpty() && declared != null && !declared.isEmpty() ? declared : "application/octet-stream";
    }

    private static void copy(File source, OutputStream output) throws IOException {
        byte[] buffer = new byte[64 * 1024];
        try (InputStream input = new FileInputStream(source)) {
            int count;
            while ((count = input.read(buffer)) >= 0) output.write(buffer, 0, count);
        }
        output.flush();
    }

    static boolean isNoSpaceError(Throwable error) {
        String message = error == null ? "" : String.valueOf(error.getMessage());
        return message.contains("ENOSPC") || message.contains("No space left");
    }

    private void rejectFileError(PluginCall call, Exception error) {
        if (error instanceof ActivityNotFoundException) call.reject(getContext().getString(R.string.media_no_app), "NO_APP");
        else if (isNoSpaceError(error)) call.reject(getContext().getString(R.string.media_no_space), "NO_SPACE");
        else call.reject(getContext().getString(R.string.media_file_failed, error.getClass().getSimpleName()), "FILE_FAILED");
    }

    private void launchCreateDocumentForDownload(PluginCall call, String fileName, String mimeType, Exception fallbackReason) {
        Activity activity = getActivity();
        if (activity == null || activity.isFinishing() || activity.isDestroyed()) {
            rejectFileError(call, fallbackReason != null ? fallbackReason : new IOException("Activity is not available"));
            return;
        }
        activity.runOnUiThread(() -> {
            try {
                Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType(mimeType);
                intent.putExtra(Intent.EXTRA_TITLE, fileName);
                startActivityForResult(call, intent, "saveToDownloadsResult");
            } catch (Exception pickerError) {
                rejectFileError(call, fallbackReason != null ? fallbackReason : pickerError);
            }
        });
    }

    /** 从路径流式复制到「下载/Nowen Note」；安卓 9 及以下或下载目录被系统拒绝时改用系统的保存窗口。 */
    @PluginMethod
    public void saveToDownloads(PluginCall call) {
        String fileName = AttachmentFileName.sanitize(call.getString("displayName"));
        String mimeType = mimeTypeFor(fileName, call.getString("mimeType"));
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            try {
                resolveOwnFile(call);
                launchCreateDocumentForDownload(call, fileName, mimeType, null);
            } catch (Exception error) {
                rejectFileError(call, error);
            }
            return;
        }
        FILE_EXECUTOR.execute(() -> {
            ContentResolver resolver = getContext().getContentResolver();
            File source;
            try {
                source = resolveOwnFile(call);
            } catch (Exception error) {
                rejectFileError(call, error);
                return;
            }
            Uri uri = null;
            try {
                String folder = Environment.DIRECTORY_DOWNLOADS + "/Nowen Note";
                forgetMissingFiles(MediaStore.Downloads.EXTERNAL_CONTENT_URI, folder, fileName);
                ContentValues values = new ContentValues();
                values.put(MediaStore.MediaColumns.DISPLAY_NAME, fileName);
                values.put(MediaStore.MediaColumns.MIME_TYPE, mimeType);
                values.put(MediaStore.MediaColumns.RELATIVE_PATH, folder);
                values.put(MediaStore.MediaColumns.IS_PENDING, 1);
                uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri == null) throw new IOException("Failed to create download entry");
                try (OutputStream output = resolver.openOutputStream(uri)) {
                    if (output == null) throw new IOException("Failed to open download entry");
                    copy(source, output);
                }
                values.clear();
                values.put(MediaStore.MediaColumns.IS_PENDING, 0);
                resolver.update(uri, values, null, null);
                resolveSaved(call, uri, fileName, mimeType);
            } catch (Exception error) {
                if (uri != null) {
                    try { resolver.delete(uri, null, null); } catch (Exception ignored) {}
                }
                if (isNoSpaceError(error)) {
                    rejectFileError(call, error);
                    return;
                }
                launchCreateDocumentForDownload(call, fileName, mimeType, error);
            }
        });
    }

    @ActivityCallback
    private void saveToDownloadsResult(PluginCall call, ActivityResult activityResult) {
        if (call == null) return;
        Intent data = activityResult.getData();
        Uri uri = data == null ? null : data.getData();
        if (activityResult.getResultCode() != Activity.RESULT_OK || uri == null) {
            JSObject canceled = new JSObject();
            canceled.put("success", false);
            canceled.put("canceled", true);
            canceled.put("uri", "");
            call.resolve(canceled);
            return;
        }
        FILE_EXECUTOR.execute(() -> {
            try {
                String fileName = AttachmentFileName.sanitize(call.getString("displayName"));
                try (OutputStream output = getContext().getContentResolver().openOutputStream(uri, "w")) {
                    if (output == null) throw new IOException("Unable to open selected document");
                    copy(resolveOwnFile(call), output);
                }
                resolveSaved(call, uri, fileName, mimeTypeFor(fileName, call.getString("mimeType")));
            } catch (Exception error) {
                // 不留下写了一半的文件。
                try { DocumentsContract.deleteDocument(getContext().getContentResolver(), uri); } catch (Exception ignored) {}
                rejectFileError(call, error);
            }
        });
    }

    private void resolveSaved(PluginCall call, Uri uri, String fileName, String mimeType) {
        JSObject result = new JSObject();
        result.put("success", true);
        result.put("canceled", false);
        result.put("uri", uri.toString());
        result.put("displayName", resolveDisplayName(uri, fileName));
        result.put("mimeType", mimeType);
        call.resolve(result);
    }

    @PluginMethod
    public void openPath(PluginCall call) { handOver(call, Intent.ACTION_VIEW); }

    @PluginMethod
    public void sharePath(PluginCall call) { handOver(call, Intent.ACTION_SEND); }

    /** 本机附件没有扩展名，先复制成原文件名放进缓存目录，再只给临时读权限。 */
    private void handOver(PluginCall call, String action) {
        FILE_EXECUTOR.execute(() -> {
            File folder = null;
            try {
                File source = resolveOwnFile(call);
                String fileName = AttachmentFileName.sanitize(call.getString("displayName"));
                String mimeType = mimeTypeFor(fileName, call.getString("mimeType"));
                File root = new File(getContext().getCacheDir(), "shared-attachments");
                cleanupSharedCopies(root);
                folder = new File(root, UUID.randomUUID().toString());
                if (!folder.mkdirs()) throw new IOException("Unable to create share cache directory");
                File target = new File(folder, fileName);
                try (FileOutputStream output = new FileOutputStream(target)) { copy(source, output); }
                Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", target);

                Intent intent = new Intent(action);
                if (Intent.ACTION_VIEW.equals(action)) intent.setDataAndType(uri, mimeType);
                else {
                    intent.setType(mimeType);
                    intent.putExtra(Intent.EXTRA_STREAM, uri);
                    intent.setClipData(ClipData.newRawUri(fileName, uri));
                }
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                File copy = folder;
                getActivity().runOnUiThread(() -> {
                    try {
                        getActivity().startActivity(Intent.ACTION_SEND.equals(action) ? Intent.createChooser(intent, fileName) : openWithOtherApp(intent));
                        JSObject result = new JSObject();
                        result.put("success", true);
                        call.resolve(result);
                    } catch (Exception error) {
                        deleteFolder(copy);
                        rejectFileError(call, error);
                    }
                });
            } catch (Exception error) {
                if (folder != null) deleteFolder(folder);
                rejectFileError(call, error);
            }
        });
    }

    private static void cleanupSharedCopies(File root) {
        File[] folders = root.listFiles();
        if (folders == null) return;
        long cutoff = System.currentTimeMillis() - SHARED_COPY_TTL_MS;
        for (File folder : folders) if (folder.lastModified() < cutoff) deleteFolder(folder);
    }

    private static void deleteFolder(File folder) {
        File[] files = folder.listFiles();
        if (files != null) for (File file : files) file.delete();
        folder.delete();
    }
}
