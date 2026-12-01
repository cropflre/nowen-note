#!/bin/sh
# 用法：build-fixture.sh <入口.ts> <输出.mjs>
# platform=node 让 Node 内置模块保持外部引用，由 workerd 的 nodejs_compat 提供。
cd "$(dirname "$0")/../../backend" && node_modules/.bin/esbuild "../tools/cloudflare-storage-check/$1" \
  --bundle --format=esm --platform=node --main-fields=module,main --conditions=workerd,worker \
  '--external:cloudflare:workers' '--external:@aws-sdk/*' \
  --banner:js='import { createRequire as __cr } from "node:module"; const require = __cr("file:///worker.mjs"); const __dirname = "/bundle"; const __filename = "/bundle/worker.mjs";' \
  --alias:better-sqlite3=./src/cloudflare/stubs/better-sqlite3.mjs \
  --alias:sqlite-vec=./src/cloudflare/stubs/sqlite-vec.mjs \
  --outfile="$2" --log-level=error
