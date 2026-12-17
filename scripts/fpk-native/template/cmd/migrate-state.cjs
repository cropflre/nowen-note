// 安装、升级时服务已停。只处理本包私有目录和 resource 声明的 data 子目录。
// 不从 data-dir.conf、NOWEN_DATA_DIR 或用户授权目录取得需要改属主的路径。
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { O_RDONLY, O_DIRECTORY, O_NOFOLLOW, O_NONBLOCK, R_OK, W_OK, X_OK } = fs.constants;

const admin = process.argv[2] === '--repair';
const env = process.env;
const app = admin ? 'nowen-note' : env.TRIM_APPNAME;
let uid = process.getuid();
let gid = process.getgid();

function check(ok) {
    if (!ok) throw new Error('UNSAFE_STATE');
}

// 包用户无法 chown。旧文件可读、父目录可写时，在同一目录完成复制再原子替换。
// 原文件不可读、复制失败、空间不足或源文件变化都不能用空文件替代。
function takeCopy(file, fd, before, mode) {
    const temp = fs.mkdtempSync(path.join(path.dirname(file), '.nowen-migrate-'));
    const copy = path.join(temp, 'copy');
    try {
        fs.copyFileSync(`/proc/self/fd/${fd}`, copy, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
        fs.chmodSync(copy, mode);
        fs.utimesSync(copy, before.atime, before.mtime);
        const output = fs.openSync(copy, O_RDONLY | O_NOFOLLOW);
        try {
            fs.fsyncSync(output);
        } finally {
            fs.closeSync(output);
        }
        const after = fs.lstatSync(file);
        check(after.dev === before.dev && after.ino === before.ino && after.ctimeMs === before.ctimeMs &&
            fs.statSync(copy).size === before.size);
        fs.renameSync(copy, file);
    } finally {
        fs.rmSync(copy, { force: true });
        fs.rmdirSync(temp);
    }
}

function migrate(file, parentDevice, recurse = true) {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return;
    const dir = stat.isDirectory();
    check(dir || (stat.isFile() && stat.nlink === 1));
    check(parentDevice === undefined || stat.dev === parentDevice);

    // 用打开的描述符修改权限、遍历子目录，防止跟随目录内的链接改到程序或外部文件。
    const fd = fs.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | (dir ? O_DIRECTORY : 0));
    try {
        const opened = fs.fstatSync(fd);
        check(opened.dev === stat.dev && opened.ino === stat.ino && opened.nlink === stat.nlink);
        const privateFile = ['.jwt_secret', 'data-dir.conf'].includes(path.basename(file));
        const mode = dir || (!privateFile && (stat.mode & 0o100)) ? 0o700 : 0o600;
        if (admin || stat.uid === uid) {
            if (stat.uid !== uid || stat.gid !== gid) fs.fchownSync(fd, uid, gid);
            if ((stat.mode & 0o7777) !== mode) fs.fchmodSync(fd, mode);
        } else if (dir) {
            // fnOS 的共享目录可能由系统持有，通过 ACL 赋予包用户读写权限。
            fs.accessSync(file, R_OK | W_OK | X_OK);
        } else {
            takeCopy(file, fd, stat, mode);
        }
        if (dir && recurse) {
            const base = process.platform === 'linux' ? `/proc/self/fd/${fd}` : file;
            for (const name of fs.readdirSync(base)) migrate(path.join(base, name), stat.dev);
        }
    } finally {
        fs.closeSync(fd);
    }
}

// 管理员单独运行可信副本，忽略环境变量和旧配置中的路径。只接受飞牛管理的本包目录。
function repairPaths() {
    check(process.getuid() === 0 && process.argv.length === 3);
    const id = flag => Number(execFileSync('/usr/bin/id', [flag, app], { encoding: 'utf8' }).trim());
    uid = id('-u');
    gid = id('-g');
    check(uid > 0 && gid > 0);
    const base = '/var/apps/' + app;
    function managed(name, kind) {
        const location = path.join(base, name);
        const real = fs.realpathSync(location);
        check(real === location || (/^\/vol[0-9]+$/.test(path.dirname(path.dirname(real))) &&
            path.basename(path.dirname(real)) === kind && path.basename(real) === app));
        check(fs.statSync(real).isDirectory());
        return real;
    }
    const state = managed('var', '@appdata');
    const config = managed('etc', '@appconf');
    const share = fs.existsSync(path.join(base, 'shares', app)) ? 'shares' : 'share';
    const data = path.join(managed(path.join(share, app), '@appshare'), 'data');
    return { state, config, dataDirs: [data] };
}

function packagePaths() {
    check(process.getuid() !== 0 && /^[a-z0-9][a-z0-9-]{1,47}$/.test(app || ''));
    check(!env.TRIM_UID || Number(env.TRIM_UID) === uid);
    check(!env.TRIM_GID || Number(env.TRIM_GID) === gid);
    // var、etc 本身可以是飞牛维护的链接。
    function resolveRoot(location) {
        check(path.isAbsolute(location));
        const root = fs.realpathSync(location);
        check(root !== '/' && fs.statSync(root).isDirectory());
        return root;
    }
    const dataDirs = new Set();
    for (const share of (env.TRIM_DATA_SHARE_PATHS || '').split(':')) {
        if (!share) continue;
        check(path.isAbsolute(share));
        const base = path.basename(share) === 'data' ? path.dirname(share) : share;
        if (path.basename(base) === app) dataDirs.add(path.join(base, 'data'));
    }
    return {
        state: resolveRoot(env.TRIM_PKGVAR),
        config: env.TRIM_PKGETC && resolveRoot(env.TRIM_PKGETC),
        dataDirs,
    };
}

function migrateState({ state, config, dataDirs }) {
    // 替换正在使用的 SQLite 文件会让后续写入落到旧 inode，必须停服后再处理。
    const pidFile = path.join(state, app + '.pid');
    const pidStat = fs.lstatSync(pidFile, { throwIfNoEntry: false });
    if (pidStat) {
        check(pidStat.isFile() && pidStat.nlink === 1 && pidStat.size <= 32);
        const pid = fs.readFileSync(pidFile, 'utf8').trim();
        if (/^[1-9][0-9]*$/.test(pid) && fs.existsSync('/proc/' + pid)) throw new Error('STOP_FIRST');
    }
    migrate(state, undefined, false);
    for (const name of ['data-dir.conf', app + '.log', app + '.log.1', app + '.pid', 'updater', 'data']) {
        migrate(path.join(state, name));
    }
    // runtime 下是指向程序和数据的链接，不能递归改权。
    migrate(path.join(state, 'runtime'), undefined, false);
    if (config) migrate(config);
    for (const data of dataDirs) migrate(data);
}

try {
    migrateState(admin ? repairPaths() : packagePaths());
    if (admin) console.log('弄文笔记权限已修复，请回到应用中心重试安装或升级。');
} catch (err) {
    let reason = admin ? '请检查管理员身份、包用户、应用目录及挂载' : '请检查包用户权限，root 独占文件需管理员停服后修复';
    if (err.code === 'ENOSPC') reason = '存储空间不足';
    if (err.message === 'STOP_FIRST') reason = '请先停止旧服务再重试';
    if (err.message === 'UNSAFE_STATE') reason = '请检查运行身份、应用目录、异常链接或嵌套挂载';
    const message = '弄文笔记权限迁移未完成，' + reason + '。请勿清空旧数据。';
    console.error(message);
    if (process.getuid() !== 0 && !admin && env.TRIM_TEMP_LOGFILE) fs.writeFileSync(env.TRIM_TEMP_LOGFILE, message);
    process.exitCode = 1;
}
