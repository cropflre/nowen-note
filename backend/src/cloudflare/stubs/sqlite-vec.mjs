// Workers 中不可用的原生模块占位；调用即抛错，避免静默降级。
export const load = () => { throw new Error("sqlite-vec 在 Workers 中不可用"); };
export const getLoadablePath = () => { throw new Error("sqlite-vec 在 Workers 中不可用"); };
export default { load, getLoadablePath };
