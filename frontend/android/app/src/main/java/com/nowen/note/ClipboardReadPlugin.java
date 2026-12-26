package com.nowen.note;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** 系统的网页组件一律不许页面读剪贴板；用户在应用自己的菜单里点“粘贴”时由这里代读。 */
@CapacitorPlugin(name = "NowenClipboard")
public class ClipboardReadPlugin extends Plugin {
    @PluginMethod
    public void read(PluginCall call) {
        ClipboardManager clipboard = (ClipboardManager) getContext().getSystemService(Context.CLIPBOARD_SERVICE);
        ClipData clip = clipboard == null ? null : clipboard.getPrimaryClip();
        ClipData.Item item = clip == null || clip.getItemCount() == 0 ? null : clip.getItemAt(0);
        // 剪贴板里是图片或文件时两者都为空，页面会提示粘贴失败。
        CharSequence text = item == null ? null : item.getText();
        String html = item == null ? null : item.getHtmlText();
        JSObject contents = new JSObject();
        contents.put("text", text == null ? "" : text.toString());
        contents.put("html", html == null ? "" : html);
        call.resolve(contents);
    }
}
