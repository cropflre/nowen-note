package com.nowen.note;

import android.util.Log;

import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginHandle;
import com.getcapacitor.community.database.sqlite.CapacitorSQLitePlugin;

import org.json.JSONArray;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * 界面销毁时收掉它打开的本机数据库。
 *
 * 换字号、换壁纸、退出后再打开时，界面没了但进程还在，而数据库插件自己不收连接：
 * 没写完的事务会一直占着写锁，新界面再也打不开本机库。没提交的写入本来就没有生效，回滚即可。
 */
final class LocalDatabaseConnections {
  private static final String TAG = "NowenLocalDatabase";
  private static final String PLUGIN = "CapacitorSQLite";
  private static final String SUFFIX = "SQLite.db";
  private static final long WAIT_MS = 3_000;

  private LocalDatabaseConnections() {}

  /** 事务只能在开它的插件线程上结束，所以要在插件线程停下之前调用；等它收完，新界面才能马上打开。 */
  static void close(Bridge bridge) {
    PluginHandle handle = bridge == null ? null : bridge.getPlugin(PLUGIN);
    if (handle == null || !(handle.getInstance() instanceof CapacitorSQLitePlugin)) return;
    CapacitorSQLitePlugin plugin = (CapacitorSQLitePlugin) handle.getInstance();
    CountDownLatch closed = new CountDownLatch(1);
    bridge.execute(() -> {
      try {
        closeAll(plugin);
      } catch (RuntimeException error) {
        Log.w(TAG, "Local database was not closed: " + error.getClass().getSimpleName());
      } finally {
        closed.countDown();
      }
    });
    try {
      if (!closed.await(WAIT_MS, TimeUnit.MILLISECONDS)) Log.w(TAG, "Local database is still busy");
    } catch (InterruptedException interrupted) {
      Thread.currentThread().interrupt();
    }
  }

  private static void closeAll(CapacitorSQLitePlugin plugin) {
    SilentCall list = new SilentCall(new JSObject());
    plugin.getDatabaseList(list);
    JSONArray files = list.result == null ? null : list.result.optJSONArray("values");
    for (int i = 0; files != null && i < files.length(); i++) {
      String file = files.optString(i);
      if (!file.endsWith(SUFFIX)) continue;
      JSObject database = new JSObject();
      database.put("database", file.substring(0, file.length() - SUFFIX.length()));
      plugin.rollbackTransaction(new SilentCall(database));
      plugin.closeConnection(new SilentCall(database));
    }
  }

  /** 插件方法只收 PluginCall；这里没有页面在等答复，结果留在手里就行。 */
  private static final class SilentCall extends PluginCall {
    private JSObject result;

    SilentCall(JSObject data) {
      super(null, PLUGIN, CALLBACK_ID_DANGLING, "", data);
    }

    @Override
    public void resolve(JSObject data) {
      result = data;
    }

    @Override
    public void resolve() {}

    /** 没有连接或没有事务，正是要的结果。 */
    @Override
    public void reject(String message, String code, Exception error, JSObject data) {}
  }
}
