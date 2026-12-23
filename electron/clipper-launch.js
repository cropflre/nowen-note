// electron/clipper-launch.js
// 浏览器剪藏唤起桌面端：识别 Native Host 的启动参数，以及把主窗口带到前台。
"use strict";

const BACKGROUND_ARG = "--clipper-background";
const PAIR_ARG = "--clipper-pair";

/** 配对需要用户确认，所以优先于后台启动。 */
function clipperLaunchMode(argv) {
  if (!Array.isArray(argv)) return null;
  if (argv.includes(PAIR_ARG)) return "pair";
  return argv.includes(BACKGROUND_ARG) ? "background" : null;
}

function withoutClipperArgs(argv) {
  return argv.filter((arg) => arg !== BACKGROUND_ARG && arg !== PAIR_ARG);
}

function bringWindowToFront(win, app, platform = process.platform) {
  if (!win || win.isDestroyed()) return false;
  if (win.isMinimized()) win.restore();
  win.show();
  if (platform === "darwin") {
    app.focus({ steal: true });
  } else if (platform === "win32") {
    // Windows 不让后台进程抢前台，只调 focus() 时任务栏闪烁而窗口仍被浏览器挡住；先置顶再取消可以越过它。
    win.setAlwaysOnTop(true);
    win.setAlwaysOnTop(false);
  }
  win.focus();
  return true;
}

module.exports = { bringWindowToFront, clipperLaunchMode, withoutClipperArgs };
