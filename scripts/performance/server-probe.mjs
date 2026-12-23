// 随被测后端加载：只监听本机，并按请求报告事件循环延迟、CPU 和内存。不改变业务代码。
import { Server } from "node:net";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";

const listen = Server.prototype.listen;
Server.prototype.listen = function (...args) {
  if (typeof args[0] === "number") args[1] = "127.0.0.1";
  else if (args[0] && typeof args[0] === "object" && "port" in args[0]) args[0] = { ...args[0], host: "127.0.0.1" };
  return Reflect.apply(listen, this, args);
};

const delay = monitorEventLoopDelay({ resolution: 2 });
delay.enable();
let cpu = process.cpuUsage(), since = performance.now();
const ms = (nanoseconds) => Number((nanoseconds / 1e6).toFixed(1));
process.on("message", (message) => {
  if (message !== "probe") return;
  const used = process.cpuUsage(cpu), memory = process.memoryUsage();
  process.send({
    seconds: Number(((performance.now() - since) / 1000).toFixed(2)),
    eventLoopDelayMs: { p50: ms(delay.percentile(50)), p99: ms(delay.percentile(99)), max: ms(delay.max) },
    cpuMs: Math.round((used.user + used.system) / 1000),
    rssMB: Math.round(memory.rss / 2 ** 20), heapMB: Math.round(memory.heapUsed / 2 ** 20),
    peakRssMB: Math.round(process.resourceUsage().maxRSS / 1024),
  });
  delay.reset(); cpu = process.cpuUsage(); since = performance.now();
});
process.channel?.unref();
