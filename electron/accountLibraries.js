const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const DEFAULT = "default";
const directory = "account-libraries-v1";

function descriptor(value) {
  if (!value || typeof value.id !== "string" || !/^[a-f0-9]{64}$/.test(value.id)
    || typeof value.username !== "string" || !value.username.trim() || value.username.length > 100
    || typeof value.serverUrl !== "string" || /[\u0000-\u001f\u007f]/.test(value.username + value.serverUrl)) {
    throw new Error("INVALID_LIBRARY");
  }
  const url = new URL(value.serverUrl);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("INVALID_LIBRARY_URL");
  }
  return { id: value.id, username: value.username.trim(), serverUrl: url.href.replace(/\/+$/, "") };
}

function overlapsLibraryRoot(userData, target) {
  function canonical(p) {
    const absolute = path.resolve(p);
    if (fs.existsSync(absolute)) return fs.realpathSync(absolute);
    if (path.dirname(absolute) === absolute) throw new Error("INVALID_PATH");
    return path.join(canonical(path.dirname(absolute)), path.basename(absolute));
  }
  const root = canonical(path.join(userData, directory));
  const other = canonical(target);
  return root === other || root.startsWith(other + path.sep) || other.startsWith(root + path.sep);
}

function checkDirectory(dir, create) {
  if (create && !fs.existsSync(dir)) fs.mkdirSync(dir, { mode: 0o700 });
  if (!fs.lstatSync(dir).isDirectory()) throw new Error("INVALID_LIBRARY_DIRECTORY");
}

// Resolve the active paths once per process. Selecting a library only changes the next launch.
function openLibraries(userData) {
  const root = path.join(userData, directory);
  const catalog = path.join(root, "libraries.json");
  let activeId = DEFAULT;
  let libraries = [];
  if (fs.existsSync(root)) {
    checkDirectory(root, false);
    if (fs.existsSync(catalog)) {
      if (!fs.lstatSync(catalog).isFile()) throw new Error("INVALID_LIBRARY_CATALOG");
      const data = JSON.parse(fs.readFileSync(catalog, "utf8"));
      activeId = data.activeId;
      libraries = data.libraries.map(descriptor);
    }
  }

  function pathsFor(id, create = false) {
    if (id === DEFAULT) return null;
    if (!create && !libraries.some(item => item.id === id)) throw new Error("UNKNOWN_LIBRARY");
    const dir = path.join(root, id);
    const data = path.join(dir, "data");
    const browser = path.join(dir, "browser");
    checkDirectory(root, create);
    checkDirectory(dir, create);
    checkDirectory(data, create);
    checkDirectory(browser, create);
    return { id, data, browser };
  }

  function resolve(target) {
    if (target === DEFAULT) return { id: DEFAULT };
    if (typeof target !== "string") return descriptor(target);
    const item = libraries.find(entry => entry.id === target);
    if (!item) throw new Error("UNKNOWN_LIBRARY");
    return item;
  }

  function select(target) {
    const item = resolve(target);
    const isNew = item.id !== DEFAULT && !libraries.some(entry => entry.id === item.id);
    if (isNew && fs.existsSync(path.join(root, item.id))) throw new Error("UNREGISTERED_LIBRARY");
    pathsFor(item.id, isNew);
    const next = libraries.filter(entry => entry.id !== item.id);
    if (item.id !== DEFAULT) next.push(item);
    const tmp = catalog + "." + randomUUID();
    fs.writeFileSync(tmp, JSON.stringify({ activeId: item.id, libraries: next }), { flag: "wx", mode: 0o600 });
    fs.renameSync(tmp, catalog);
  }

  return {
    active: pathsFor(activeId),
    list: () => ({ activeId, libraries }),
    dataDirectories: () => libraries.map(item => pathsFor(item.id).data),
    resolve, select,
  };
}

module.exports = { openLibraries, overlapsLibraryRoot };
