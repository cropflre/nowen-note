package com.nowen.note;

import android.os.Build;
import android.view.KeyEvent;
import android.view.inputmethod.InputConnection;
import android.view.inputmethod.InputConnectionWrapper;
import androidx.annotation.RequiresApi;

/**
 * 光标前面已经没有文字时，把输入法的“删除前面的字”换成真正的退格键。
 *
 * 输入法的退格通常不是按键，而是请求删除光标前的字。没有字可删时，网页收不到任何可识别的事件，
 * 笔记开头的标题、列表、引用和文本框就没法用退格取消。
 */
final class StartBackspaceConnection extends InputConnectionWrapper {
    StartBackspaceConnection(InputConnection target) {
        super(target, false);
    }

    @Override
    public boolean deleteSurroundingText(int beforeLength, int afterLength) {
        return nothingBefore(beforeLength, afterLength) ? pressBackspace() : super.deleteSurroundingText(beforeLength, afterLength);
    }

    @RequiresApi(Build.VERSION_CODES.N)
    @Override
    public boolean deleteSurroundingTextInCodePoints(int beforeLength, int afterLength) {
        return nothingBefore(beforeLength, afterLength) ? pressBackspace() : super.deleteSurroundingTextInCodePoints(beforeLength, afterLength);
    }

    private boolean nothingBefore(int beforeLength, int afterLength) {
        if (beforeLength <= 0 || afterLength != 0) return false;
        CharSequence before = getTextBeforeCursor(1, 0);
        return before != null && before.length() == 0;
    }

    private boolean pressBackspace() {
        // 正在组词时网页不处理按键。光标在最前面，词都在它后面，先结束组词不影响内容。
        finishComposingText();
        return sendKeyEvent(new KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_DEL))
            && sendKeyEvent(new KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_DEL));
    }
}
