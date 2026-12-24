/**
 * Mermaid 的 ELK 自动排版（`layout: elk`、`flowchart-elk`）。
 *
 * elkjs 发布的就是压缩好的单个 1.6 MB 文件。让打包工具再解析一遍没有收益，却要多占约 300 MB 构建内存，
 * 所以生产构建原样输出这个文件，第一次排版时才加载；排版方式和结果与直接引用 elkjs 相同。
 */
import scriptUrl from "elkjs/lib/elk.bundled.js?url";

interface ElkEngine {
  layout(graph: unknown, options?: unknown): Promise<unknown>;
}
type ElkConstructor = new (options?: unknown) => ElkEngine;

let loading: Promise<ElkConstructor> | null = null;

function loadElk(): Promise<ElkConstructor> {
  loading ??= new Promise<ElkConstructor>((resolve, reject) => {
    const script = document.createElement("script");
    const fail = () => {
      // 断网等临时失败后，下一次排版可以重新加载。
      loading = null;
      script.remove();
      reject(new Error("ELK layout engine could not be loaded"));
    };
    script.onload = () => {
      const engine = (window as unknown as { ELK?: ElkConstructor }).ELK;
      if (engine) resolve(engine);
      else fail();
    };
    script.onerror = fail;
    script.src = scriptUrl;
    document.head.appendChild(script);
  });
  return loading;
}

export default class ElkLayoutEngine implements ElkEngine {
  constructor(private readonly options?: unknown) {}

  async layout(graph: unknown, options?: unknown): Promise<unknown> {
    const Engine = await loadElk();
    return new Engine(this.options).layout(graph, options);
  }
}
