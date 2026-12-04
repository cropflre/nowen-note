type FindLastPredicate<T> = (
  value: T,
  index: number,
  array: ArrayLike<T>,
) => unknown;

const MAX_SAFE_LENGTH = 9007199254740991;

function toSafeLength(value: unknown): number {
  const numeric = Number(value);
  if (Number.isNaN(numeric) || numeric <= 0) return 0;
  if (numeric === Number.POSITIVE_INFINITY) return MAX_SAFE_LENGTH;
  return Math.min(Math.floor(numeric), MAX_SAFE_LENGTH);
}

function toIntegerOrInfinity(value: unknown): number {
  const numeric = Number(value);
  if (Number.isNaN(numeric) || numeric === 0) return 0;
  if (!Number.isFinite(numeric)) return numeric;
  return numeric < 0 ? Math.ceil(numeric) : Math.floor(numeric);
}

export function objectHasOwnPolyfill(target: unknown, propertyKey: PropertyKey): boolean {
  if (target === null || target === undefined) {
    throw new TypeError("Cannot convert undefined or null to object");
  }
  return Object.prototype.hasOwnProperty.call(Object(target), propertyKey);
}

export function arrayAtPolyfill<T>(this: ArrayLike<T>, index: number): T | undefined {
  if (this == null) throw new TypeError("Array.prototype.at called on null or undefined");
  const target = Object(this) as ArrayLike<T>;
  const len = toSafeLength(target.length);
  const relative = toIntegerOrInfinity(index);
  const k = relative >= 0 ? relative : len + relative;
  if (k < 0 || k >= len) return undefined;
  return target[k];
}

export function stringAtPolyfill(this: string, index: number): string | undefined {
  if (this == null) throw new TypeError("String.prototype.at called on null or undefined");
  const str = String(this);
  const len = str.length;
  const relative = toIntegerOrInfinity(index);
  const k = relative >= 0 ? relative : len + relative;
  if (k < 0 || k >= len) return undefined;
  return str.charAt(k);
}

export function findLastPolyfill<T>(
  this: ArrayLike<T>,
  predicate: FindLastPredicate<T>,
  thisArg?: unknown,
): T | undefined {
  if (this == null) throw new TypeError("Array.prototype.findLast called on null or undefined");
  if (typeof predicate !== "function") throw new TypeError("predicate must be a function");
  const target = Object(this) as ArrayLike<T>;
  for (let index = toSafeLength(target.length) - 1; index >= 0; index -= 1) {
    const value = target[index];
    if (predicate.call(thisArg, value, index, target)) return value;
  }
  return undefined;
}

export function findLastIndexPolyfill<T>(
  this: ArrayLike<T>,
  predicate: FindLastPredicate<T>,
  thisArg?: unknown,
): number {
  if (this == null) throw new TypeError("Array.prototype.findLastIndex called on null or undefined");
  if (typeof predicate !== "function") throw new TypeError("predicate must be a function");
  const target = Object(this) as ArrayLike<T>;
  for (let index = toSafeLength(target.length) - 1; index >= 0; index -= 1) {
    if (predicate.call(thisArg, target[index], index, target)) return index;
  }
  return -1;
}

export function toSortedPolyfill<T>(
  this: ArrayLike<T>,
  compareFn?: (a: T, b: T) => number,
): T[] {
  if (this == null) throw new TypeError("Array.prototype.toSorted called on null or undefined");
  return Array.prototype.slice.call(this).sort(compareFn);
}

export function toReversedPolyfill<T>(this: ArrayLike<T>): T[] {
  if (this == null) throw new TypeError("Array.prototype.toReversed called on null or undefined");
  return Array.prototype.slice.call(this).reverse();
}

export function toSplicedPolyfill<T>(
  this: ArrayLike<T>,
  start: number,
  deleteCount?: number,
  ...items: T[]
): T[] {
  if (this == null) throw new TypeError("Array.prototype.toSpliced called on null or undefined");
  const copy = Array.prototype.slice.call(this) as T[];
  if (arguments.length === 0) return copy;
  if (arguments.length === 1) {
    copy.splice(start);
    return copy;
  }
  copy.splice(start, deleteCount as number, ...items);
  return copy;
}

export function arrayWithPolyfill<T>(this: ArrayLike<T>, index: number, value: T): T[] {
  if (this == null) throw new TypeError("Array.prototype.with called on null or undefined");
  const copy = Array.prototype.slice.call(this) as T[];
  const relative = toIntegerOrInfinity(index);
  const actual = relative < 0 ? copy.length + relative : relative;
  if (actual < 0 || actual >= copy.length) {
    throw new RangeError("Invalid index");
  }
  copy[actual] = value;
  return copy;
}

export function stringReplaceAllPolyfill(
  this: string,
  searchValue: string | RegExp,
  replaceValue: string | ((substring: string, ...args: unknown[]) => string),
): string {
  if (this == null) throw new TypeError("String.prototype.replaceAll called on null or undefined");
  const str = String(this);
  if (searchValue instanceof RegExp) {
    if (!searchValue.global) {
      throw new TypeError("String.prototype.replaceAll called with a non-global RegExp argument");
    }
    return str.replace(searchValue, replaceValue as never);
  }
  const needle = String(searchValue);
  if (needle === "") {
    if (typeof replaceValue === "function") {
      let out = replaceValue("", 0, str);
      for (let i = 0; i < str.length; i += 1) {
        out += str[i] + replaceValue("", i + 1, str);
      }
      return out;
    }
    const replacement = String(replaceValue);
    return replacement + str.split("").join(replacement) + replacement;
  }
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return str.replace(new RegExp(escaped, "g"), replaceValue as never);
}

export function promiseWithResolversPolyfill<T = unknown>(): {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
} {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export function randomUUIDPolyfill(): `${string}-${string}-${string}-${string}-${string}` {
  const bytes = new Uint8Array(16);
  const cryptoObj = getRuntimeGlobal().crypto;
  if (cryptoObj && typeof cryptoObj.getRandomValues === "function") {
    cryptoObj.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex: string[] = [];
  for (let i = 0; i < 16; i += 1) {
    hex.push((bytes[i] + 0x100).toString(16).slice(1));
  }
  return `${hex[0]}${hex[1]}${hex[2]}${hex[3]}-${hex[4]}${hex[5]}-${hex[6]}${hex[7]}-${hex[8]}${hex[9]}-${hex[10]}${hex[11]}${hex[12]}${hex[13]}${hex[14]}${hex[15]}`;
}

export function structuredClonePolyfill<T>(value: T): T {
  const seen = new WeakMap<object, unknown>();
  const clone = (input: unknown): unknown => {
    if (input === null || typeof input !== "object") return input;
    if (seen.has(input)) return seen.get(input);
    if (input instanceof Date) return new Date(input.getTime());
    if (input instanceof RegExp) return new RegExp(input.source, input.flags);
    if (input instanceof ArrayBuffer) return input.slice(0);
    if (ArrayBuffer.isView(input)) {
      const Ctor = input.constructor as new (buffer: ArrayBuffer, byteOffset?: number, length?: number) => ArrayBufferView;
      const clonedBuffer = input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength);
      if (input instanceof DataView) return new DataView(clonedBuffer);
      return new Ctor(clonedBuffer);
    }
    if (Array.isArray(input)) {
      const out: unknown[] = [];
      seen.set(input, out);
      for (let i = 0; i < input.length; i += 1) {
        if (i in input) out[i] = clone(input[i]);
      }
      return out;
    }
    if (input instanceof Map) {
      const out = new Map<unknown, unknown>();
      seen.set(input, out);
      input.forEach((v, k) => {
        out.set(clone(k), clone(v));
      });
      return out;
    }
    if (input instanceof Set) {
      const out = new Set<unknown>();
      seen.set(input, out);
      input.forEach((v) => {
        out.add(clone(v));
      });
      return out;
    }
    const out: Record<string, unknown> = {};
    seen.set(input, out);
    for (const key of Object.keys(input as Record<string, unknown>)) {
      out[key] = clone((input as Record<string, unknown>)[key]);
    }
    return out;
  };
  return clone(value) as T;
}

function getRuntimeGlobal(): typeof globalThis & {
  queueMicrotask?: (callback: VoidFunction) => void;
  structuredClone?: typeof structuredClonePolyfill;
} {
  if (typeof globalThis !== "undefined") return globalThis as never;
  if (typeof self !== "undefined") return self as never;
  return window as never;
}

function defineMethod(target: object, name: string, value: unknown): void {
  if (typeof (target as Record<string, unknown>)[name] === "function") return;
  try {
    Object.defineProperty(target, name, {
      configurable: true,
      writable: true,
      enumerable: false,
      value,
    });
  } catch {
    try {
      (target as Record<string, unknown>)[name] = value;
    } catch {
      /* ignore sealed host globals */
    }
  }
}

function installPromiseCompat(): void {
  if (typeof Promise === "undefined") return;
  const prototype = Promise.prototype as Promise<unknown> & {
    finally?: (onFinally?: (() => void) | null) => Promise<unknown>;
  };
  if (typeof prototype.finally !== "function") {
    defineMethod(prototype, "finally", function (this: Promise<unknown>, onFinally?: (() => void) | null) {
      const handler = typeof onFinally === "function" ? onFinally : () => undefined;
      return this.then(
        (value) => Promise.resolve(handler()).then(() => value),
        (reason) => Promise.resolve(handler()).then(() => { throw reason; }),
      );
    });
  }
  defineMethod(Promise, "withResolvers", promiseWithResolversPolyfill);
}

function installQueueMicrotask(): void {
  const runtime = getRuntimeGlobal();
  if (typeof runtime.queueMicrotask === "function") return;
  runtime.queueMicrotask = (callback: VoidFunction) => {
    Promise.resolve()
      .then(callback)
      .catch((error) => {
        setTimeout(() => { throw error; }, 0);
      });
  };
}

function installCryptoRandomUUID(): void {
  const runtime = getRuntimeGlobal();
  const cryptoObj = runtime.crypto as (Crypto & { randomUUID?: () => string }) | undefined;
  if (!cryptoObj || typeof cryptoObj.randomUUID === "function") return;
  defineMethod(cryptoObj, "randomUUID", randomUUIDPolyfill);
}

function installStructuredClone(): void {
  const runtime = getRuntimeGlobal();
  if (typeof runtime.structuredClone === "function") return;
  defineMethod(runtime, "structuredClone", structuredClonePolyfill);
}

/**
 * Zero-dependency compatibility prelude.
 *
 * This file MUST stay free of CSS and application imports. ES modules evaluate dependencies
 * before the importing module body, so putting compatibility code inside a module that itself
 * imports App/appearance code is too late for older Safari/WKWebView and Android Chrome 91 runtimes.
 */
export function installRuntimePrelude(): void {
  if (typeof Object !== "undefined") {
    defineMethod(Object, "hasOwn", objectHasOwnPolyfill);
  }
  if (typeof Array !== "undefined") {
    defineMethod(Array.prototype, "at", arrayAtPolyfill);
    defineMethod(Array.prototype, "findLast", findLastPolyfill);
    defineMethod(Array.prototype, "findLastIndex", findLastIndexPolyfill);
    defineMethod(Array.prototype, "toSorted", toSortedPolyfill);
    defineMethod(Array.prototype, "toReversed", toReversedPolyfill);
    defineMethod(Array.prototype, "toSpliced", toSplicedPolyfill);
    defineMethod(Array.prototype, "with", arrayWithPolyfill);
  }
  if (typeof String !== "undefined") {
    defineMethod(String.prototype, "at", stringAtPolyfill);
    defineMethod(String.prototype, "replaceAll", stringReplaceAllPolyfill);
  }
  installPromiseCompat();
  installQueueMicrotask();
  installCryptoRandomUUID();
  installStructuredClone();
}

installRuntimePrelude();
