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

    /** 在 MainActivity.onCreate 里调用，要早于 onResume 更新时间。 */
    static void collect(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        long activeAt = prefs.getLong(ACTIVE_AT, Long.MAX_VALUE);
        List<File> photos = undelivered(directory(context), activeAt);
        if (photos.isEmpty()) return;
        Set<String> names = new HashSet<>(prefs.getStringSet(PENDING, new HashSet<>()));
        for (File photo : photos) names.add(photo.getName());
        prefs.edit().putStringSet(PENDING, names).apply();
    }

    /** 离开和回到应用时各记一次；正常交回来的照片都早于回到应用的时间。 */
    static void markActive(Context context) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit().putLong(ACTIVE_AT, System.currentTimeMillis()).apply();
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
