// 桌面端退出时后端必须有机会落盘（Yjs、WAL checkpoint、插件 dispose）。Windows 上 kill() 会直接结束进程，
// 所以先经 IPC 请求关停，超时再强制结束；应用要等后端退出后才真正退出。
// 与 hotUpdateDatabaseGuard.test.js 一样，截取 main.js 里的真实代码放进 vm 运行。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const source = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8').replace(/\r\n/g, '\n');

function between(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `main.js 里找不到 ${startMarker}`);
  return source.slice(start, end);
}

function fakeChild({ connected = true } = {}) {
  const child = new EventEmitter();
  Object.assign(child, { connected, exitCode: null, signalCode: null, sent: [], kills: [] });
  child.send = (message) => { child.sent.push({ ...message }); }; // copy out of the vm realm for deepEqual
  child.kill = (signal) => { child.kills.push(signal ?? 'SIGTERM'); };
  child.exit = (code = 0) => { child.exitCode = code; child.emit('exit', code, null); };
  return child;
}

function harness(child) {
  const timers = [];
  const handlers = {};
  const app = {
    quits: 0,
    quit() { app.quits += 1; },
    on(name, handler) { handlers[name] = handler; },
  };
  const context = {
    fileWindows: { closeAll: () => true },
    backendProcess: child, clipperHost: null, app, Promise,
    taskWidget: { close() {} }, quickNote: { close() {} },
    markQuitting() {}, destroyTray() {},
    setTimeout: (callback) => { timers.push(callback); return timers.length; },
    clearTimeout: () => undefined,
  };
  vm.createContext(context);
  const stop = between('// 后端自己最多用 3 秒关停', 'function stopBackendForMigration()');
  const beforeQuit = between('app.on("before-quit"', '\n});\n') + '\n});\n';
  const api = vm.runInContext(`(() => {\n${stop}\n${beforeQuit}\nreturn { stopBackend, pending: () => backendExit };\n})()`, context);
  return { ...api, timers, app, beforeQuit: handlers['before-quit'], context };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('stopping asks the backend over IPC and does not kill it while it shuts down', async () => {
  const child = fakeChild();
  const { stopBackend, pending, context } = harness(child);
  let stopped = false;
  stopBackend().then(() => { stopped = true; });
  assert.deepEqual(child.sent, [{ type: 'nowen:shutdown' }]);
  assert.deepEqual(child.kills, []);
  assert.equal(context.backendProcess, null);
  await flush();
  assert.equal(stopped, false, 'waits for the backend to exit');
  child.exit(0);
  await flush();
  assert.equal(stopped, true);
  assert.equal(pending(), null);
});

test('a backend without an IPC channel is ended right away', async () => {
  const child = fakeChild({ connected: false });
  const { stopBackend } = harness(child);
  const stopped = stopBackend();
  assert.deepEqual(child.sent, []);
  assert.deepEqual(child.kills, ['SIGTERM']);
  child.exit(1);
  await stopped;
});

test('a backend that does not exit in time is killed', async () => {
  const child = fakeChild();
  const { stopBackend, timers } = harness(child);
  const stopped = stopBackend();
  assert.equal(timers.length, 1);
  timers[0]();
  await stopped;
  assert.deepEqual(child.kills, ['SIGKILL']);
});

test('quitting waits for the backend to exit, then quits for real', async () => {
  const child = fakeChild();
  const { beforeQuit, app } = harness(child);
  let prevented = 0;
  beforeQuit({ preventDefault() { prevented += 1; } });
  assert.equal(prevented, 1);
  assert.deepEqual(child.sent, [{ type: 'nowen:shutdown' }]);
  await flush();
  assert.equal(app.quits, 0, 'not before the backend has exited');
  child.exit(0);
  await flush();
  assert.equal(app.quits, 1);
  beforeQuit({ preventDefault() { prevented += 1; } });
  assert.equal(prevented, 1, 'the second quit goes through');
});
