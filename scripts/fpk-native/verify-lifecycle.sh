#!/bin/bash
# 在隔离的 Debian 测试容器内运行，使用真实的 FPK 运行时和合成数据。
set -euo pipefail
app="$1"
node=/opt/appdest/bin/$2/node
if [ ! -x "$node" ]; then node=/opt/appdest/bin/node; fi
useradd -m -s /bin/bash "$app"
share="/tmp/test volume/$app"
data="$share/data"
state=/tmp/pkgvar
export TRIM_APPDEST=/opt/appdest TRIM_PKGVAR="$state" TRIM_PKGETC=/tmp/pkgetc
export TRIM_APPNAME="$app" TRIM_USERNAME="$app" TRIM_GROUPNAME="$app"
TRIM_UID="$(id -u "$app")"
TRIM_GID="$(id -g "$app")"
export TRIM_UID TRIM_GID
export TRIM_SERVICE_PORT="$3" TRIM_DATA_SHARE_PATHS="$share:$data" TRIM_TEMP_LOGFILE=/tmp/app-error
mkdir -p "$data" "$state" "$TRIM_PKGETC"
chown "$app:$app" "$data" "$state" "$TRIM_PKGETC"

as_app() { runuser -u "$app" -- "$@"; }
stopped() {
    local rc=0
    as_app /opt/cmd/main status || rc=$?
    test "$rc" = 3
}
start_and_check() {
    as_app /opt/cmd/main start
    as_app /opt/cmd/main status
    test "$(stat -c %u "/proc/$(cat "$state/$app.pid")")" = "$TRIM_UID"
    test "$(readlink "$state/runtime/data")" = "$data"
    if as_app /opt/cmd/upgrade_callback 2>/dev/null; then exit 1; fi
    grep -q '停止旧服务' "$TRIM_TEMP_LOGFILE"
    as_app "$node" --input-type=module <<'NODE'
const url = 'http://127.0.0.1:' + process.env.TRIM_SERVICE_PORT;
for (const path of ['/api/health', '/api/version', '/']) {
    const response = await fetch(url + path);
    if (response.status !== 200) throw new Error(path + ' ' + response.status);
    if (path === '/') {
        if (!(await response.text()).includes('<html')) throw new Error('首页异常');
    } else await response.json();
}
console.log('[debian-smoke] 健康检查、版本接口和首页通过', url);
NODE
    as_app /opt/cmd/main stop
    stopped
}

stopped
as_app /opt/cmd/install_callback
start_and_check
test "$(stat -c %a "$data/.jwt_secret")" = 600
if grep -Fq -f "$data/.jwt_secret" "$state/$app.log"; then exit 1; fi

# 写入真实 SQLite 笔记及关联附件，每次重启后验证正文、附件字节和可写性。
check_data() {
    as_app "$node" - "$data" "$1" <<'NODE'
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const [data, action] = process.argv.slice(2);
const db = new DatabaseSync(data + '/nowen-note.db');
db.function("nowen_search_normalize", value => value);
const file = data + '/attachments/fixture.txt';
if (action === 'seed') {
    db.exec(`
        INSERT INTO users(id,username,passwordHash) VALUES('fixture','fixture','disabled');
        INSERT INTO notebooks(id,userId,name) VALUES('fixture','fixture','fixture');
        INSERT INTO notes(id,userId,notebookId,content) VALUES('fixture','fixture','fixture','{"text":"retained"}');
        INSERT INTO attachments(id,noteId,userId,filename,mimeType,size,path)
            VALUES('fixture','fixture','fixture','fixture.txt','text/plain',7,'fixture.txt');
    `);
    fs.writeFileSync(file, 'fixture');
}
assert.equal(db.prepare("SELECT content FROM notes WHERE id='fixture'").get().content, '{"text":"retained"}');
assert.equal(db.prepare("SELECT path FROM attachments WHERE id='fixture'").get().path, 'fixture.txt');
assert.equal(fs.readFileSync(file, 'utf8'), 'fixture');
fs.accessSync(file, fs.constants.W_OK);
db.exec("UPDATE notes SET version=version+1 WHERE id='fixture'");
db.close();
NODE
}
check_data seed
sha256sum "$data/.jwt_secret" "$state/data-dir.conf" "$data/attachments/fixture.txt" > /tmp/retained.sha256
echo retained > "$TRIM_PKGETC/settings.json"

# root 持有、包用户可读的旧文件无需提权，分别验证保留数据重装与覆盖升级。
for callback in install_callback upgrade_callback; do
    for file in "$state/data-dir.conf" "$state/$app.log" "$TRIM_PKGETC/settings.json" "$data/nowen-note.db" "$data/.jwt_secret" "$data/attachments/fixture.txt"; do
        chown root:"$app" "$file"
        chmod 640 "$file"
    done
    as_app "/opt/cmd/$callback"
    test "$(stat -c %u:%g:%a "$data/.jwt_secret")" = "$TRIM_UID:$TRIM_GID:600"
    test "$(stat -c %u:%g:%a "$TRIM_PKGETC/settings.json")" = "$TRIM_UID:$TRIM_GID:600"
    start_and_check
    sha256sum --check --status /tmp/retained.sha256
    check_data verify
done

# 权限不足时应保留 data-dir.conf，不允许另建数据库。
chown root:root "$state/data-dir.conf"
if as_app /opt/cmd/upgrade_callback; then exit 1; fi
if as_app /opt/cmd/main start; then exit 1; fi
test ! -e "$state/data/nowen-note.db"
chown "$app:$app" "$state/data-dir.conf"

# 文件完全不可读时禁止换库、重置密钥；管理员离线迁移后再以包用户重试。
chown root:root "$data/.jwt_secret"
chmod 600 "$data/.jwt_secret"
if as_app /opt/cmd/install_callback; then exit 1; fi
grep -q '管理员' "$TRIM_TEMP_LOGFILE"
if as_app /opt/cmd/main start; then exit 1; fi
sha256sum --check --status /tmp/retained.sha256
# 管理员工具只支持正式包名。用飞牛目录结构验证入口软链与外部路径隔离。
if [ "$app" != nowen-note ]; then exit 0; fi
base="/var/apps/$app"
mkdir -p "$base/shares" /vol1/{@appdata,@appconf,@appshare}
mv "$state" "/vol1/@appdata/$app"
mv "$TRIM_PKGETC" "/vol1/@appconf/$app"
mv "$share" "/vol1/@appshare/$app"
ln -s "/vol1/@appdata/$app" "$base/var"
ln -s "/vol1/@appconf/$app" "$base/etc"
ln -s "/vol1/@appshare/$app" "$base/shares/$app"
ln -s "$base/var" "$state"
ln -s "$base/etc" "$TRIM_PKGETC"
ln -s "$base/shares/$app" "$share"
chown -Rh root:root "$state/" "$data" "$TRIM_PKGETC/"
chmod 700 "$state" "$data" "$TRIM_PKGETC"
touch "$share/outside"
chmod 400 "$share/outside"
ln -s "$share/outside" "$data/link"
repair() { "$node" /opt/cmd/migrate-state.cjs --repair; }
if repair; then exit 1; fi
test "$(stat -c %u:%a "$share/outside")" = 0:400
unlink "$data/link"
ln "$share/outside" "$data/hardlink"
if repair; then exit 1; fi
test "$(stat -c %u:%a "$share/outside")" = 0:400
unlink "$data/hardlink"
repair
repair
test "$(stat -c %u:%g:%a "$data/.jwt_secret")" = "$TRIM_UID:$TRIM_GID:600"
test "$(stat -c %u:%g:%a "$state/data-dir.conf")" = "$TRIM_UID:$TRIM_GID:600"
as_app /opt/cmd/upgrade_callback
start_and_check
sha256sum --check --status /tmp/retained.sha256
check_data verify
echo '[debian-smoke] 保留数据重装、升级、拒绝越界和权限修复通过'
