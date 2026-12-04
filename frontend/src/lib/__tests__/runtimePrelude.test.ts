import { describe, expect, it } from "vitest";
import {
  arrayAtPolyfill,
  arrayWithPolyfill,
  findLastIndexPolyfill,
  findLastPolyfill,
  objectHasOwnPolyfill,
  promiseWithResolversPolyfill,
  randomUUIDPolyfill,
  stringAtPolyfill,
  stringReplaceAllPolyfill,
  structuredClonePolyfill,
  toReversedPolyfill,
  toSortedPolyfill,
  toSplicedPolyfill,
} from "@/lib/runtimePrelude";

describe("runtimePrelude polyfills", () => {
  it("implements Object.hasOwn for null-prototype objects and rejects nullish targets (Chrome < 93)", () => {
    const nullProto = Object.create(null) as Record<string, number>;
    nullProto.a = 1;
    expect(objectHasOwnPolyfill(nullProto, "a")).toBe(true);
    expect(objectHasOwnPolyfill(nullProto, "b")).toBe(false);

    const inherited = Object.create({ parentKey: true }) as Record<string, boolean>;
    inherited.ownKey = true;
    expect(objectHasOwnPolyfill(inherited, "ownKey")).toBe(true);
    expect(objectHasOwnPolyfill(inherited, "parentKey")).toBe(false);

    expect(() => objectHasOwnPolyfill(null, "a")).toThrow(TypeError);
    expect(() => objectHasOwnPolyfill(undefined, "a")).toThrow(TypeError);
  });

  it("implements Array.prototype.at and String.prototype.at negative indexing (Chrome < 92)", () => {
    expect(arrayAtPolyfill.call(["a", "b", "c"], -1)).toBe("c");
    expect(arrayAtPolyfill.call(["a", "b", "c"], 0)).toBe("a");
    expect(arrayAtPolyfill.call(["a", "b", "c"], 5)).toBeUndefined();
    expect(arrayAtPolyfill.call(["a", "b", "c"], -4)).toBeUndefined();

    expect(stringAtPolyfill.call("nowen", -1)).toBe("n");
    expect(stringAtPolyfill.call("nowen", 1)).toBe("o");
    expect(stringAtPolyfill.call("nowen", 10)).toBeUndefined();
  });

  it("implements reverse lookup semantics used by older WebKit fallbacks", () => {
    const values = [1, 2, 3, 2];
    expect(findLastPolyfill.call(values, (value) => value === 2)).toBe(2);
    expect(findLastIndexPolyfill.call(values, (value) => value === 2)).toBe(3);
    expect(findLastIndexPolyfill.call(values, (value) => value === 9)).toBe(-1);
  });

  it("returns copied arrays for ES2023 change-by-copy helpers", () => {
    const source = [3, 1, 2];
    const sortNumbers = toSortedPolyfill as (
      this: number[],
      compareFn?: (a: number, b: number) => number,
    ) => number[];
    const reverseNumbers = toReversedPolyfill as (this: number[]) => number[];
    const spliceNumbers = toSplicedPolyfill as (
      this: number[],
      start: number,
      deleteCount?: number,
      ...items: number[]
    ) => number[];
    const withNumber = arrayWithPolyfill as (
      this: number[],
      index: number,
      value: number,
    ) => number[];

    expect(sortNumbers.call(source, (a, b) => a - b)).toEqual([1, 2, 3]);
    expect(reverseNumbers.call(source)).toEqual([2, 1, 3]);
    expect(spliceNumbers.call(source, 1, 1, 9, 8)).toEqual([3, 9, 8, 2]);
    expect(withNumber.call(source, -1, 7)).toEqual([3, 1, 7]);
    expect(source).toEqual([3, 1, 2]);
  });

  it("implements String.prototype.replaceAll, Promise.withResolvers, randomUUID and structuredClone", async () => {
    expect(stringReplaceAllPolyfill.call("a.b.c", ".", "-")).toBe("a-b-c");
    expect(stringReplaceAllPolyfill.call("foo FOO", /foo/gi, "bar")).toBe("bar bar");
    expect(() => stringReplaceAllPolyfill.call("foo", /foo/, "bar")).toThrow(TypeError);

    const deferred = promiseWithResolversPolyfill<string>();
    deferred.resolve("ok");
    await expect(deferred.promise).resolves.toBe("ok");

    const uuid = randomUUIDPolyfill();
    expect(uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

    const circular: Record<string, unknown> = {
      date: new Date("2026-12-03T00:00:00.000Z"),
      list: [1, { nested: "v" }],
      map: new Map([["k", 1]]),
      set: new Set(["x"]),
      bytes: new Uint8Array([1, 2, 3]),
    };
    circular.self = circular;
    const cloned = structuredClonePolyfill(circular);
    expect(cloned).not.toBe(circular);
    expect(cloned.self).toBe(cloned);
    expect((cloned.date as Date).toISOString()).toBe("2026-12-03T00:00:00.000Z");
    expect(cloned.list).toEqual([1, { nested: "v" }]);
    expect(cloned.list).not.toBe(circular.list);
    expect((cloned.map as Map<string, number>).get("k")).toBe(1);
    expect((cloned.set as Set<string>).has("x")).toBe(true);
    expect(Array.from(cloned.bytes as Uint8Array)).toEqual([1, 2, 3]);
  });
});
