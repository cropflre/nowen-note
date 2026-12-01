#!/usr/bin/env bash
set -euo pipefail
umask 077

root="$(cd "$(dirname "$0")/.." && pwd)"
tag="${1:?请传入版本标签，例如 v1.6.3}"
output="${2:?请传入 .app 输出路径}"
studio="${DEVECO_STUDIO_HOME:-/Applications/DevEco-Studio.app/Contents}"
export NODE_HOME="$studio/tools/node"
export JAVA_HOME="$studio/jbr/Contents/Home"
export DEVECO_SDK_HOME="$studio/sdk"
export PATH="$NODE_HOME/bin:$JAVA_HOME/bin:$PATH"
java="$JAVA_HOME/bin/java"
hvigor="$studio/tools/hvigor/bin/hvigorw"
ohpm="$studio/tools/ohpm/bin/ohpm"
tools="$DEVECO_SDK_HOME/default/openharmony/toolchains/lib"
app_config="$root/nowen-harmony/AppScope/app.json5"

if [[ ! -x "$hvigor" || ! -x "$ohpm" || ! -x "$java" || ! -f "$tools/hap-sign-tool.jar" ]]; then
  echo "DevEco Studio 工具链不完整，请检查 DEVECO_STUDIO_HOME。" >&2
  exit 1
fi

work="$(mktemp -d)"
cp "$app_config" "$work/app.json5"
trap 'cp "$work/app.json5" "$app_config"; rm -rf "$work"' EXIT

# GitHub 打包时从 Secret 写入临时签名材料，本机可直接使用已有材料。
if [[ -n "${HARMONY_SIGNING_FILES_JSON:-}" ]]; then
  node --input-type=module - "$work" <<'JS'
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
try {
  const files = JSON.parse(process.env.HARMONY_SIGNING_FILES_JSON);
  for (const ext of ['p12', 'cer', 'p7b']) {
    const bytes = Buffer.from(files[ext], 'base64');
    if (!bytes.length) throw new Error();
    writeFileSync(join(process.argv[2], 'nowen-release.' + ext), bytes, { mode: 0o600 });
  }
} catch {
  console.error('HARMONY_SIGNING_FILES_JSON 必须包含 p12、cer、p7b 三个 Base64 字段。');
  process.exit(1);
}
JS
  signing="$work"
  unset HARMONY_SIGNING_FILES_JSON
else
  signing="${HARMONY_SIGNING_DIR:?请配置 HARMONY_SIGNING_DIR 或 HARMONY_SIGNING_FILES_JSON}"
fi
: "${NOWEN_STORE_PASSWORD:?缺少签名密钥库密码}" "${NOWEN_KEY_PASSWORD:?缺少签名私钥密码}" "${NOWEN_KEY_ALIAS:?缺少签名私钥别名}"
for ext in p12 cer p7b; do
  test -s "$signing/nowen-release.$ext"
done

node --input-type=module - "$tag" "$app_config" "$root/scripts/harmony-appgallery.mjs" <<'JS'
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const [tag, path, script] = process.argv.slice(2);
const { version } = await import(pathToFileURL(script));
const { name, code } = version(tag);
const config = JSON.parse(readFileSync(path, 'utf8'));
config.app.versionName = name;
config.app.versionCode = code;
writeFileSync(path, JSON.stringify(config, null, 2) + '\n', 'utf8');
JS

mkdir -p "$(dirname "$output")"
output="$(cd "$(dirname "$output")" && pwd)/$(basename "$output")"
test "${output##*.}" = app
(
  unset NOWEN_STORE_PASSWORD NOWEN_KEY_PASSWORD NOWEN_KEY_ALIAS
  cd "$root"
  # 前端使用调用方的 Node 24，DevEco 的 Node 仅供鸿蒙工具链使用。
  NOWEN_HARMONY_VERSION="${tag#v}" PATH="${PATH#"$NODE_HOME/bin:"}" npm run build:harmony:web
  cd nowen-harmony
  "$ohpm" install
  "$hvigor" --mode project -p product=default -p buildMode=release assembleApp --no-daemon
)

unsigned="$root/nowen-harmony/build/outputs/default/nowen-harmony-default-unsigned.app"
unzip -p "$unsigned" entry-default.hap > "$work/entry-unsigned.hap"
unzip -p "$unsigned" pack.info > "$work/pack.info"
unzip -p "$unsigned" pac.json > "$work/pac.json"

node --input-type=module - "$app_config" "$work/pack.info" <<'JS'
import { readFileSync } from 'node:fs';
const [config, pack] = process.argv.slice(2).map(path => JSON.parse(readFileSync(path, 'utf8')));
const app = pack.summary.app;
if (app.bundleName !== 'com.nowen.note' || app.version.name !== config.app.versionName ||
    app.version.code !== config.app.versionCode || pack.summary.modules.length !== 1 ||
    pack.summary.modules[0].apiVersion.releaseType !== 'Release') {
  throw new Error('构建产物的包名、版本、模块数或 Release 模式不符合预期。');
}
JS

sign() {
  if ! "$java" -jar "$tools/hap-sign-tool.jar" sign-app -mode localSign \
    -keyAlias "$NOWEN_KEY_ALIAS" -keyPwd "$NOWEN_KEY_PASSWORD" -keystorePwd "$NOWEN_STORE_PASSWORD" \
    -keystoreFile "$signing/nowen-release.p12" -appCertFile "$signing/nowen-release.cer" \
    -profileFile "$signing/nowen-release.p7b" -signAlg SHA256withECDSA "$@" > "$work/sign.log" 2>&1; then
    echo "HarmonyOS 签名失败，请检查发布证书、Profile、密钥库和密码是否匹配。" >&2
    exit 1
  fi
}

sign -inFile "$work/entry-unsigned.hap" -compatibleVersion 12 -outFile "$work/entry-default.hap"
"$java" -jar "$tools/app_packing_tool.jar" --mode app --hap-path "$work/entry-default.hap" \
  --out-path "$work/assembled.app" --pack-info-path "$work/pack.info" --pac-json-path "$work/pac.json" \
  --replace-pack-info false
sign -inFile "$work/assembled.app" -outFile "$work/release.app"
for signed in "$work/entry-default.hap" "$work/release.app"; do
  "$java" -jar "$tools/hap-sign-tool.jar" verify-app -inFile "$signed" \
    -outCertChain "$work/chain.cer" -outProfile "$work/profile.p7b" > "$work/verify.log" 2>&1
  test -s "$work/chain.cer" && test -s "$work/profile.p7b" || exit 1
  rm "$work/chain.cer" "$work/profile.p7b"
done
cp "$work/release.app" "$output"
echo "已生成并验证鸿蒙发布包：$output"
