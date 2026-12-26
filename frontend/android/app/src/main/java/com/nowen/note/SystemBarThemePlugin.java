package com.nowen.note;

import android.content.res.Configuration;
import android.graphics.Color;
import android.os.Build;
import android.view.View;
import android.view.Window;

import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 安卓 15 起系统栏是透明的，旧版网页组件又不让页面画到它们下面，露出的是窗口底色。
 * 窗口底色跟随手机的深浅色，和应用自己选的主题不一样时，时间、电量和导航键就看不见了。
 */
@CapacitorPlugin(name = "SystemBarTheme")
public class SystemBarThemePlugin extends Plugin {
    private Integer color;
    private boolean dark;

    @PluginMethod
    public void apply(PluginCall call) {
        try {
            color = Color.parseColor(call.getString("color", ""));
        } catch (IllegalArgumentException error) {
            call.reject("SYSTEM_BAR_COLOR_INVALID");
            return;
        }
        dark = Boolean.TRUE.equals(call.getBoolean("dark", false));
        getActivity().runOnUiThread(() -> {
            paint();
            call.resolve();
        });
    }

    /** 手机切换深浅色时 Capacitor 会重设图标颜色，等它设完再换回应用的。 */
    @Override
    protected void handleOnConfigurationChanged(Configuration newConfig) {
        super.handleOnConfigurationChanged(newConfig);
        getBridge().getWebView().post(this::paint);
    }

    private void paint() {
        if (color == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) return;
        if (getActivity().isDestroyed() || !(getBridge().getWebView().getParent() instanceof View)) return;
        Window window = getActivity().getWindow();
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(window, window.getDecorView());
        bars.setAppearanceLightStatusBars(!dark);
        bars.setAppearanceLightNavigationBars(!dark);
        ((View) getBridge().getWebView().getParent()).setBackgroundColor(color);
    }
}
