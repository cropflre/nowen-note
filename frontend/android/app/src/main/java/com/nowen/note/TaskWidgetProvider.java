package com.nowen.note;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.util.AtomicFile;
import android.view.View;
import android.widget.RemoteViews;

import org.json.JSONArray;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;

public class TaskWidgetProvider extends AppWidgetProvider {
    static final String OPEN_TASKS = "com.nowen.note.OPEN_WIDGET_TASKS";
    private static final int[] ROWS = { R.id.task_widget_row_1, R.id.task_widget_row_2, R.id.task_widget_row_3 };

    static int[] ids(Context context) {
        return AppWidgetManager.getInstance(context).getAppWidgetIds(new ComponentName(context, TaskWidgetProvider.class));
    }

    private static AtomicFile file(Context context) {
        return new AtomicFile(new File(context.getNoBackupFilesDir(), "task-widget.json"));
    }

    static synchronized void publish(Context context, String snapshot) throws Exception {
        AtomicFile file = file(context);
        int[] ids = ids(context);
        if (snapshot.isEmpty() || ids.length == 0) {
            file.delete();
            render(context, AppWidgetManager.getInstance(context), ids, null);
            return;
        }
        if (snapshot.length() > 1600) throw new IllegalArgumentException();
        JSONArray rows = new JSONArray(snapshot);
        if (rows.length() > ROWS.length) throw new IllegalArgumentException();
        for (int i = 0; i < rows.length(); i++) {
            if (!(rows.get(i) instanceof String) || rows.getString(i).length() > 256) throw new IllegalArgumentException();
        }
        FileOutputStream stream = file.startWrite();
        try {
            stream.write(snapshot.getBytes(StandardCharsets.UTF_8));
            file.finishWrite(stream);
        } catch (Exception failure) {
            file.failWrite(stream);
            throw failure;
        }
        render(context, AppWidgetManager.getInstance(context), ids, rows);
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        synchronized (TaskWidgetProvider.class) {
            JSONArray rows;
            try {
                rows = new JSONArray(new String(file(context).readFully(), StandardCharsets.UTF_8));
            } catch (Exception ignored) {
                rows = null;
            }
            render(context, manager, ids, rows);
        }
    }

    @Override
    public void onDisabled(Context context) {
        synchronized (TaskWidgetProvider.class) {
            if (ids(context).length == 0) file(context).delete();
        }
    }

    private static void render(Context context, AppWidgetManager manager, int[] ids, JSONArray rows) {
        if (ids.length == 0) return;
        RemoteViews widget = new RemoteViews(context.getPackageName(), R.layout.task_widget);
        Intent intent = new Intent(context, MainActivity.class).setAction(OPEN_TASKS);
        PendingIntent open = PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_IMMUTABLE);
        widget.setOnClickPendingIntent(R.id.task_widget_root, open);
        int count = rows == null ? 0 : rows.length();
        widget.setViewVisibility(R.id.task_widget_message, count == 0 ? View.VISIBLE : View.GONE);
        widget.setTextViewText(R.id.task_widget_message, context.getString(
                rows == null ? R.string.task_widget_open : R.string.task_widget_empty));
        for (int i = 0; i < ROWS.length; i++) {
            widget.setViewVisibility(ROWS[i], i < count ? View.VISIBLE : View.GONE);
            widget.setTextViewText(ROWS[i], i < count ? "□  " + rows.optString(i) : "");
        }
        manager.updateAppWidget(ids, widget);
    }
}
