package com.nowen.note;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Environment;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * 打开系统相机后，应用可能被系统回收：照片已经写进应用目录，等着接收它的页面却没有了。
 * 离开应用时记下时间；界面重建时，比这个时间更晚写入的照片就是没有交回来的，留给页面恢复插入。
 */
@CapacitorPlugin(name = "CaptureRecovery")
public class CaptureRecoveryPlugin extends Plugin {
    private static final String PREFS = "nowen_capture_recovery";
    private static final String ACTIVE_AT = "activeAt";
    private static final String PENDING = "pending";
    /** Capacitor 的文件选择器给照片起的名字，见 BridgeWebChromeClient.createImageFile。 */
    private static final Pattern PHOTO_NAME = Pattern.compile("JPEG_\\d{8}_\\d{6}_.*\\.jpg");
    /** 部分外部存储的文件时间只精确到秒。 */
    private static final long CLOCK_TOLERANCE_MS = 1_000;
    private static final long KEEP_DELIVERED_MS = 7L * 24 * 60 * 60 * 1000;

    /** 在 MainActivity.onCreate 里调用，要早于 onResume 更新时间。 */
    static void collect(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        long activeAt = prefs.getLong(ACTIVE_AT, Long.MAX_VALUE);
        Set<String> names = new HashSet<>(prefs.getStringSet(PENDING, new HashSet<>()));
        for (File photo : undelivered(directory(context), activeAt)) names.add(photo.getName());
        prefs.edit().putStringSet(PENDING, names).apply();
        deleteDelivered(directory(context), names, System.currentTimeMillis());
    }

    /** 交回来的照片插入时已另存进附件目录，拍照留下的这份过一周删掉，不然每拍一张就多占一份空间。 */
    static void deleteDelivered(File directory, Set<String> pending, long now) {
        File[] files = directory == null ? null : directory.listFiles();
        if (files == null) return;
        for (File file : files) {
            if (PHOTO_NAME.matcher(file.getName()).matches() && !pending.contains(file.getName())
                && now - file.lastModified() > KEEP_DELIVERED_MS) file.delete();
        }
    }

    static void markLeft(Context context) {
        mark(context, System.currentTimeMillis());
    }

    static void markReturned(Context context) {
        mark(context, returnedAt(System.currentTimeMillis()));
    }

    /** 回到应用时已有的照片都算交回来了。把容差也算进去，不然刚写完就回来的那张会被当成没交回来。 */
    static long returnedAt(long now) {
        return now + CLOCK_TOLERANCE_MS;
    }

    private static void mark(Context context, long activeAt) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putLong(ACTIVE_AT, activeAt).apply();
    }

    /** 用户取消拍照时文件是空的，不算照片。 */
    static List<File> undelivered(File directory, long activeAt) {
        List<File> photos = new ArrayList<>();
        File[] files = directory == null || activeAt == Long.MAX_VALUE ? null : directory.listFiles();
        if (files == null) return photos;
        for (File file : files) {
            if (file.isFile() && file.length() > 0 && PHOTO_NAME.matcher(file.getName()).matches()
                && file.lastModified() + CLOCK_TOLERANCE_MS > activeAt) photos.add(file);
        }
        photos.sort(Comparator.comparingLong(File::lastModified));
        return photos;
    }

    @PluginMethod
    public void getPending(PluginCall call) {
        JSArray photos = new JSArray();
        for (String name : pending()) {
            File file = new File(directory(getContext()), name);
            if (!file.isFile()) continue;
            JSObject photo = new JSObject();
            photo.put("name", name);
            photo.put("path", file.getAbsolutePath());
            photo.put("size", file.length());
            photo.put("takenAt", file.lastModified());
            photos.put(photo);
        }
        JSObject result = new JSObject();
        result.put("photos", photos);
        call.resolve(result);
    }

    /** 已经插入或用户不要了：删掉这张临时照片，不再提示。 */
    @PluginMethod
    public void finish(PluginCall call) {
        String name = call.getString("name", "");
        Set<String> names = pending();
        if (!names.remove(name)) {
            call.reject("Photo is not pending", "NOT_PENDING");
            return;
        }
        getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putStringSet(PENDING, names).apply();
        new File(directory(getContext()), name).delete();
        call.resolve();
    }

    private Set<String> pending() {
        return new HashSet<>(getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE).getStringSet(PENDING, new HashSet<>()));
    }

    private static File directory(Context context) {
        return context.getExternalFilesDir(Environment.DIRECTORY_PICTURES);
    }
}
