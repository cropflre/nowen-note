package com.nowen.note;

import android.content.Intent;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "TaskWidget")
public class TaskWidgetPlugin extends Plugin {
    @PluginMethod
    public void getState(PluginCall call) {
        JSObject result = new JSObject();
        result.put("placed", TaskWidgetProvider.ids(getContext()).length > 0);
        call.resolve(result);
    }

    @PluginMethod
    public void publish(PluginCall call) {
        String snapshot = call.getString("snapshot", "");
        try {
            TaskWidgetProvider.publish(getContext(), snapshot);
            call.resolve();
        } catch (Exception ignored) {
            call.reject(getContext().getString(R.string.widget_update_failed));
        }
    }

    @PluginMethod
    public void takeOpenRequest(PluginCall call) {
        Intent intent = getActivity().getIntent();
        boolean pending = intent != null && TaskWidgetProvider.OPEN_TASKS.equals(intent.getAction());
        if (pending) intent.setAction(null);
        JSObject result = new JSObject();
        result.put("pending", pending);
        call.resolve(result);
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        if (TaskWidgetProvider.OPEN_TASKS.equals(intent.getAction())) {
            // MainActivity 在分发新 Intent 后更新 getIntent()。
            getActivity().getWindow().getDecorView().post(() -> notifyListeners("openTasks", new JSObject(), true));
        }
    }
}
