import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const rootDir = fileURLToPath(new URL("../../", import.meta.url))
const read = (file) => readFileSync(path.join(rootDir, file), "utf8")

// 镜像里只有 Dockerfile 明确复制的文件，漏一个脚本，生产镜像就构建不出来。
test("the Docker frontend stage copies every script used by the web build", () => {
  const { scripts } = JSON.parse(read("frontend/package.json"))
  const required = new Set()
  const add = (file) => {
    if (required.has(file)) return
    required.add(file)
    for (const [, sibling] of read(file).matchAll(/(?:from|require\(|import\()\s*["']\.\/([\w.-]+)["']/g)) add(`scripts/${sibling}`)
  }
  for (const [, name] of `${scripts.build} ${scripts["build:web"]}`.matchAll(/\.\.\/scripts\/([\w.-]+)/g)) add(`scripts/${name}`)
  assert.ok(required.size >= 4, "没有从 frontend/package.json 里读到构建脚本")

  const stage = read("Dockerfile").match(/ AS frontend-build\n([\s\S]*?)\nFROM /)?.[1] ?? ""
  const copied = [...stage.matchAll(/^COPY (.+)$/gm)].flatMap(([, line]) => line.trim().split(/\s+/).slice(0, -1))
  assert.deepEqual([...required].filter((file) => !copied.includes(file)), [])
})
