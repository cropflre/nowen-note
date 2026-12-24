/**
 * 手机里的目录离线快照，存在 native_runtime_meta 里。
 *
 * 万篇笔记的目录写成 JSON 有十几 MB，整份当作一条消息传给原生层会把应用内存用尽，一登录就闪退。
 * 每个节点里大半是重复的内容，所以大目录按列存：每列不同的值只存一次。小目录保持原来的数组格式。
 * 旧版本程序读到按列存的快照会当作没有快照（不会当成没有密码），联网读一次目录后自动重存。
 */
type Row = Record<string, unknown>;
/** rows 省略时：只有一个值就是每个节点都一样，否则按节点顺序一一对应。 */
interface Column { values: unknown[]; rows?: number[] }

const PACK_FROM_NODES = 300;
const MISSING = -1, SAME_AS_ID = -2, ID_WITHOUT_TYPE = -3;
const withoutType = (id: string) => id.slice(id.indexOf(":") + 1);

function packColumn(items: unknown[], ids: string[], bareIds: string[]): Column {
  const values: unknown[] = [], plain = new Map<unknown, number>(), objects = new Map<unknown, number>();
  let same = true, ordered = true;
  const rows = items.map((value, position) => {
    let index: number | undefined;
    if (value === undefined) index = MISSING;
    else if (value === ids[position]) index = SAME_AS_ID;
    else if (value === bareIds[position]) index = ID_WITHOUT_TYPE;
    else {
      const isObject = value !== null && typeof value === "object", seen = isObject ? objects : plain, mark = isObject ? JSON.stringify(value) : value;
      index = seen.get(mark);
      if (index === undefined) seen.set(mark, index = values.push(value) - 1);
    }
    same = same && index === 0;
    ordered = ordered && index === position;
    return index;
  });
  return same || ordered ? { values } : { values, rows };
}

export function packTreeSnapshot(nodes: readonly object[]): string {
  if (nodes.length < PACK_FROM_NODES) return JSON.stringify(nodes);
  const rows = nodes as readonly Row[], ids = rows.map((row) => String(row.id)), bareIds = ids.map(withoutType);
  const columns: Record<string, Column> = { id: { values: ids } };
  // 权限对象里带着节点自己的编号，拆成单独的列后其余部分才会重复；没有内容的权限按普通列存。
  const split = rows.map(({ access }) => access && typeof access === "object" && Object.keys(access).length ? access as Row : undefined);
  const keysOf = (items: ReadonlyArray<Row | undefined>) => { const keys = new Set<string>(); for (const item of items) for (const key in item) keys.add(key); return keys; };
  for (const key of keysOf(rows)) {
    if (key !== "id") columns[key] = packColumn(rows.map((row, position) => key === "access" && split[position] ? undefined : row[key]), ids, bareIds);
  }
  for (const key of keysOf(split)) columns[`access.${key}`] = packColumn(split.map((access) => access?.[key]), ids, bareIds);
  return JSON.stringify({ format: "columns", count: rows.length, columns });
}

/** 内容损坏时抛错；认不出的格式返回 null，调用方都按“没有快照”处理。 */
export function unpackTreeSnapshot(value: string): unknown {
  const stored = JSON.parse(value) as { format?: unknown; count: number; columns: Record<string, Column> } | unknown[] | null;
  if (Array.isArray(stored) || !stored) return stored;
  if (stored.format !== "columns") return null;
  const ids = stored.columns.id, columns = Object.entries(stored.columns);
  return Array.from({ length: stored.count }, (_, position) => {
    const node: Row = {}, access: Row = {}, id = String(ids.values[position]);
    for (const [key, { values, rows }] of columns) {
      const at = rows ? rows[position] : values.length === 1 ? 0 : position;
      if (at === MISSING) continue;
      const item = at === SAME_AS_ID ? id : at === ID_WITHOUT_TYPE ? withoutType(id) : values[at];
      if (key.startsWith("access.")) { access[key.slice("access.".length)] = item; node.access = access; }
      else node[key] = item;
    }
    return node;
  });
}
