const { app, BrowserWindow, ipcMain, dialog, shell, Menu, net, screen, powerSaveBlocker, clipboard, ClipboardItem, nativeImage } = require('electron');

// без стандартного меню Electron: его горячие клавиши (Ctrl+R, Ctrl+=, F11…) перехватывали наши
Menu.setApplicationMenu(null);
const path = require('path');
const fs = require('fs');
const { createHash, randomUUID } = require('crypto');

const BOOK_RE = /\.(fb2|epub|fb2\.zip)$/i;
const DEBUG = !!process.env.POLKA_DEBUG;
let win = null;
let keepAwakeForReading = false;
let readingPowerBlock = null;

function syncReadingPower() {
  const active = keepAwakeForReading && win && win.isVisible() && win.isFocused() && !win.isMinimized();
  if (active && readingPowerBlock === null) {
    readingPowerBlock = powerSaveBlocker.start('prevent-display-sleep');
  } else if (!active && readingPowerBlock !== null) {
    powerSaveBlocker.stop(readingPowerBlock);
    readingPowerBlock = null;
  }
}
function resetReadingPower() {
  keepAwakeForReading = false;
  syncReadingPower();
}

// путь из командной строки — относительно папки, откуда запущена программа (у второй копии — своя папка)
function fileFromArgs(argv, cwd) {
  const a = argv.slice(1).find((x) => !x.startsWith('-') && !/^polka:/i.test(x) && BOOK_RE.test(x) && fs.existsSync(path.resolve(cwd || process.cwd(), x)));
  return a ? path.resolve(cwd || process.cwd(), a) : null;
}
function urlFromArgs(argv) {
  return argv.find((a) => /^polka:/i.test(a)) || null;
}

// =====================================================================
//  Разрешённые места на диске.
//  Окно программы может читать и писать только там, куда пользователь сам
//  указал: папка книг, папка дневника, книги, открытые вручную. Даже если в окно
//  попадёт чужой код (например, из испорченной книги), остальной диск ему недоступен.
// =====================================================================
const allowedFile = () => path.join(app.getPath('userData'), 'allowed.json');
let allowed = { roots: [], files: [] };
const sessionFiles = new Set();
const movingFiles = new Set();
const unfinishedMoves = new Map();
let bootstrapOpen = false; // первый запуск новой версии: принять уже выбранные раньше папки
function loadAllowed() {
  try { allowed = Object.assign({ roots: [], files: [] }, JSON.parse(fs.readFileSync(allowedFile(), 'utf8'))); }
  catch (e) { bootstrapOpen = true; }
}
function saveAllowed() {
  try { fs.mkdirSync(path.dirname(allowedFile()), { recursive: true }); fs.writeFileSync(allowedFile(), JSON.stringify(allowed, null, 1)); } catch (e) { /* ок */ }
}
const norm = (p) => { const r = path.resolve(String(p || '')); return process.platform === 'win32' ? r.toLowerCase() : r; };
const under = (p, root) => { const a = norm(p), r = norm(root); return a === r || a.startsWith(r.endsWith(path.sep) ? r : r + path.sep); };
function allowRoot(dir) { if (dir && !allowed.roots.some((r) => norm(r) === norm(dir))) { allowed.roots.push(path.resolve(dir)); saveAllowed(); } }
function allowFile(p) { if (p && !allowed.files.some((f) => norm(f) === norm(p))) { allowed.files.push(path.resolve(p)); allowed.files = allowed.files.slice(-500); saveAllowed(); } }
function allowSessionFile(p) { if (typeof p === 'string' && BOOK_RE.test(p)) sessionFiles.add(norm(p)); }
// Для нового файла разрешаем существующего родителя. Битую ссылку считаем недоступной.
function realDestination(p) {
  try { return fs.realpathSync.native(p); }
  catch (err) {
    if (err.code !== 'ENOENT') return null;
    try { fs.lstatSync(p); return null; }
    catch (statErr) { if (statErr.code !== 'ENOENT') return null; }
    const parent = path.dirname(p);
    if (parent === p) return null;
    const resolved = realDestination(parent);
    return resolved && path.join(resolved, path.basename(p));
  }
}
function withinRoot(p, root) {
  if (typeof p !== 'string' || !p || !under(p, root)) return false;
  const target = realDestination(path.resolve(p)), base = realDestination(path.resolve(root));
  return !!(target && base && under(target, base));
}
const inRoots = (p) => allowed.roots.some((r) => withinRoot(p, r));
const canRead = (p) => inRoots(p) || sessionFiles.has(norm(p)) || allowed.files.some((f) => norm(f) === norm(p));

// запросы принимаем только от нашего окна
const fromUs = (e) => { try { return !!win && e.sender === win.webContents && /^file:/.test(e.senderFrame.url); } catch (err) { return false; } };
function handle(ch, fn) {
  ipcMain.handle(ch, (e, ...args) => {
    if (!fromUs(e)) throw new Error('доступ запрещён');
    return fn(e, ...args);
  });
}

let cloud;
handle('cloud', async (e, ...args) => {
  if (e.senderFrame !== win.webContents.mainFrame) throw new Error('Нет доступа');
  try {
    cloud ||= require('./cloud')({dir:path.join(app.getPath('userData'),'cloud-library'),vault:require('electron').safeStorage,open:url=>shell.openExternal(url)});
    return await cloud(...args);
  } catch (error) {
    throw new Error(/^[А-ЯЁ]/.test(error.message) ? error.message : 'Не удалось подключиться. Проверьте сеть и повторите вход.');
  }
});
app.on('before-quit', () => { if (cloud) cloud('cancel'); });
let pendingFile = fileFromArgs(process.argv);
let pendingUrl = urlFromArgs(process.argv);

const MY_EXE = process.execPath;

// =====================================================================
//  Одна копия программы; более новая версия, запущенная поверх, забирает управление
// =====================================================================
const newer = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };
if (!app.requestSingleInstanceLock({ version: app.getVersion(), exe: MY_EXE, args: process.argv.slice(1).filter((a) => /^polka:/i.test(a) || BOOK_RE.test(a)) })) { app.quit(); return; }

// Протокол polka:// регистрирует установленная копия. Пробная — если установленной нет.
try {
  if (process.defaultApp) app.setAsDefaultProtocolClient('polka', process.execPath, [path.resolve(process.argv[1] || '.')]);
  else {
    const installed = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Polka', 'Polka.exe');
    if (process.platform !== 'win32' || norm(MY_EXE) === norm(installed) || !fs.existsSync(installed)) app.setAsDefaultProtocolClient('polka', MY_EXE, []);
  }
} catch (e) { /* не критично */ }

app.on('second-instance', (e, argv, cwd, data) => {
  if (data && data.version && data.exe && newer(data.version, app.getVersion())) {
    // штатное закрытие (окно успеет сохранить место чтения), затем запуск новой версии
    app.relaunch({ execPath: data.exe, args: data.args || [] });
    if (win && !win.isDestroyed()) win.close(); else app.quit();
    return;
  }
  const f = fileFromArgs(argv, cwd);
  const u = urlFromArgs(argv);
  if (f) allowSessionFile(f);
  if (win) {
    // Windows не даёт фоновому окну просто «украсть» фокус — поднимаем через «поверх всех»
    if (win.isMinimized()) win.restore();
    win.show();
    win.setAlwaysOnTop(true);
    win.focus();
    win.moveTop();
    setTimeout(() => { if (win && !win.isDestroyed()) win.setAlwaysOnTop(false); }, 300);
    if (f) win.webContents.send('open-file', f);
    if (u) win.webContents.send('open-url', u);
  }
});

// =====================================================================
//  Окно
// =====================================================================
const stateFile = () => path.join(app.getPath('userData'), 'window.json');
function loadState() { try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')); } catch (e) { return {}; } }
function writeJsonAtomic(p, obj) {
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj));
  fs.renameSync(tmp, p);
}

function createWindow() {
  const st = loadState();
  // окно на видимом экране (после отключения второго монитора — не «за краем»)
  let { x, y } = st;
  if (x != null && y != null) {
    const area = screen.getDisplayMatching({ x, y, width: st.width || 1280, height: st.height || 860 }).workArea;
    const visible = x < area.x + area.width - 80 && x + (st.width || 1280) > area.x + 80 && y >= area.y - 10 && y < area.y + area.height - 80;
    if (!visible) { x = undefined; y = undefined; }
  }
  win = new BrowserWindow({
    width: st.width || 1280, height: st.height || 860, x, y,
    minWidth: 480, minHeight: 420,
    backgroundColor: st.bg || '#ffffff',
    title: 'Полка',
    icon: path.join(__dirname, 'icon.png'),
    autoHideMenuBar: true,
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false, devTools: DEBUG },
  });
  win.setMenuBarVisibility(false);
  if (st.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());
  const indexUrl = require('url').pathToFileURL(path.join(__dirname, 'index.html')).href;
  win.loadFile(path.join(__dirname, 'index.html'));
  const save = () => {
    if (!win || win.isDestroyed()) return;
    try { writeJsonAtomic(stateFile(), Object.assign(loadState(), win.getNormalBounds(), { maximized: win.isMaximized() })); } catch (e) { /* ок */ }
  };
  win.on('close', save);
  for (const event of ['focus', 'blur', 'show', 'hide', 'minimize', 'restore']) win.on(event, syncReadingPower);
  win.on('closed', () => { win = null; resetReadingPower(); });
  win.webContents.on('render-process-gone', resetReadingPower);
  win.webContents.on('did-start-loading', resetReadingPower);
  win.on('enter-full-screen', () => win.webContents.send('fs-changed', true));
  win.on('leave-full-screen', () => win.webContents.send('fs-changed', false));
  // никаких новых окон и переходов: внешние ссылки — в браузере, всё остальное запрещено
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => {
    if (url.split('#')[0] === indexUrl) return;
    e.preventDefault();
    if (/^https:/.test(url)) shell.openExternal(url);
  });
  win.webContents.on('will-attach-webview', (e) => e.preventDefault());
  if (DEBUG) win.webContents.on('before-input-event', (e, input) => { if (input.type === 'keyDown' && input.key === 'F12') win.webContents.toggleDevTools(); });
}

async function scanDir(dir) {
  const out = [];
  async function walk(d, depth) {
    let items;
    try { items = await fs.promises.readdir(d, { withFileTypes: true }); } catch (e) { return; }
    for (const it of items) {
      const p = path.join(d, it.name);
      if (it.isDirectory()) { if (depth < 12 && !it.name.startsWith('.')) await walk(p, depth + 1); }
      else if (BOOK_RE.test(it.name) && (it.isFile() || withinRoot(p, dir))) {
        try { const s = await fs.promises.stat(p); out.push({ path: p, name: it.name, size: s.size, mtime: s.mtimeMs }); } catch (e) { /* skip */ }
      }
    }
  }
  if (!dir || !fs.existsSync(dir)) return { missing: true, files: [] };
  await walk(dir, 0);
  return { files: out };
}

// первый запуск новой версии: разрешить папки, выбранные раньше (одноразово, до открытия любой книги)
handle('bootstrap', (e, { folder, quotesDir, extra } = {}) => {
  if (!bootstrapOpen) return false;
  bootstrapOpen = false;
  if (folder) allowRoot(folder);
  if (quotesDir) allowRoot(quotesDir);
  for (const f of extra || []) allowFile(f);
  saveAllowed();
  return true;
});
handle('pick-folder', async (e, title) => {
  const r = await dialog.showOpenDialog(win, { title: title || 'Папка с книгами', properties: ['openDirectory'] });
  if (r.canceled) return null;
  allowRoot(r.filePaths[0]);
  return r.filePaths[0];
});
handle('pick-file', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Открыть книгу', properties: ['openFile', 'dontAddToRecent'], filters: [{ name: 'Книги', extensions: ['fb2', 'epub', 'zip'] }] });
  if (r.canceled) return null;
  allowSessionFile(r.filePaths[0]);
  return r.filePaths[0];
});
handle('allow-dropped', (e, p) => allowSessionFile(p));
handle('release-file', (e, p) => sessionFiles.delete(norm(p)));
handle('file-in-library', (e, p, dir) => typeof dir === 'string' && !!dir && inRoots(dir) && withinRoot(p, dir));
handle('scan', (e, dir) => (inRoots(dir) ? scanDir(dir) : { missing: !fs.existsSync(String(dir || '')), files: [], denied: true }));
handle('read', (e, p) => { if (!canRead(p)) throw new Error('нет доступа к файлу'); return fs.promises.readFile(p); });
async function hashBookFile(p) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(p)) hash.update(chunk);
  return hash.digest('hex');
}
handle('book-hash', (e, p) => {
  if (!canRead(p)) throw new Error('нет доступа к файлу');
  return hashBookFile(p);
});
handle('stat', async (e, p) => {
  if (!canRead(p)) return null;
  try { const s = await fs.promises.stat(p); return { name: path.basename(p), size: s.size, mtime: s.mtimeMs }; } catch (err) { return null; }
});
handle('initial-file', () => { const f = pendingFile; pendingFile = null; if (f) allowSessionFile(f); return f; });

function sameFileVersion(a, b) {
  return a.isFile() && b.isFile() && a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs;
}

async function moveBookFile(source, dir, expectedHash) {
  const before = await fs.promises.lstat(source);
  if (!before.isFile()) throw new Error('Для переноса выберите сам файл книги');
  if (!/^[a-f0-9]{64}$/.test(expectedHash)) throw new Error('Не удалось проверить выбранную книгу');
  if (withinRoot(source, dir)) {
    if (await hashBookFile(source) !== expectedHash) throw new Error('Исходный файл изменился. Откройте его заново');
    return { path: source };
  }
  const previous = unfinishedMoves.get(norm(source));
  if (previous && withinRoot(previous.path, dir) && previous.hash === expectedHash && sameFileVersion(before, previous.before)) {
    try {
      if (await hashBookFile(previous.path) === expectedHash && sameFileVersion(before, await fs.promises.lstat(source))) {
        try { await fs.promises.unlink(source); }
        catch (err) { return { path: previous.path, sourceKept: true }; }
        unfinishedMoves.delete(norm(source));
        return { path: previous.path };
      }
    } catch (err) { /* предыдущего файла уже нет — начнём перенос заново */ }
  }
  const ext = path.basename(source).match(BOOK_RE)[0];
  const name = path.basename(source).slice(0, -ext.length);
  const temporary = path.join(dir, '.polka-import-' + randomUUID() + '.tmp');
  try {
    await fs.promises.copyFile(source, temporary, fs.constants.COPYFILE_EXCL);
    const tempHandle = await fs.promises.open(temporary, 'r+');
    try { await tempHandle.sync(); } finally { await tempHandle.close(); }
    if (await hashBookFile(temporary) !== expectedHash || !sameFileVersion(before, await fs.promises.lstat(source))) {
      throw new Error('Исходный файл изменился. Откройте его заново');
    }
    for (let suffix = 1; suffix <= 10000; suffix++) {
      const candidate = path.join(dir, name + (suffix > 1 ? ' (' + suffix + ')' : '') + ext);
      try {
        // Жёсткая ссылка публикует целый файл сразу и не перезаписывает другой файл.
        await fs.promises.link(temporary, candidate);
      } catch (err) {
        if (err.code === 'EEXIST') continue;
        if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EINVAL'].includes(err.code)) throw err;
        try {
          // FAT и некоторые сетевые диски не поддерживают жёсткие ссылки.
          await fs.promises.copyFile(temporary, candidate, fs.constants.COPYFILE_EXCL);
        } catch (copyError) {
          if (copyError.code === 'EEXIST') continue;
          throw copyError;
        }
        const target = await fs.promises.open(candidate, 'r+');
        try { await target.sync(); } finally { await target.close(); }
        if (await hashBookFile(candidate) !== expectedHash) throw new Error('Запись книги в папку библиотеки не прошла проверку');
      }
      try {
        if (!sameFileVersion(before, await fs.promises.lstat(source))) return { path: candidate, sourceKept: true };
        await fs.promises.unlink(source);
      } catch (err) {
        if (err.code !== 'ENOENT') {
          unfinishedMoves.set(norm(source), { path: candidate, hash: expectedHash, before });
          return { path: candidate, sourceKept: true };
        }
      }
      unfinishedMoves.delete(norm(source));
      return { path: candidate };
    }
    throw new Error('Не удалось подобрать свободное имя файла');
  } finally {
    await fs.promises.unlink(temporary).catch(() => {});
  }
}

handle('move-book', async (e, source, dir, expectedHash) => {
  if (typeof source !== 'string' || !BOOK_RE.test(source) || !sessionFiles.has(norm(source)) ||
      typeof dir !== 'string' || !allowed.roots.some((root) => norm(root) === norm(dir))) {
    throw new Error('Выберите файл и папку с книгами');
  }
  const key = norm(source);
  if (movingFiles.has(key)) throw new Error('Книга уже переносится');
  movingFiles.add(key);
  try {
    const result = await moveBookFile(source, dir, expectedHash);
    if (!result.sourceKept && !withinRoot(source, dir)) {
      const keep = allowed.files.filter((file) => norm(file) !== key);
      if (keep.length !== allowed.files.length) { allowed.files = keep; saveAllowed(); }
    }
    return result;
  } finally {
    movingFiles.delete(key);
  }
});
handle('version', () => app.getVersion());
handle('pad-clipboard-read', async () => {
  for (const item of await clipboard.read()) {
    const type = item.types.find((type) => type.startsWith('image/'));
    if (!type) continue;
    const data = await item.getType(type);
    const image = nativeImage.createFromBuffer(Buffer.from(await data.arrayBuffer()));
    if (image.isEmpty()) continue;
    const { width, height } = image.getSize();
    const longest = Math.max(width, height);
    const scaled = longest > 1600 ? image.resize(width >= height ? { width: 1600 } : { height: 1600 }) : image;
    return { image: new Uint8Array(scaled.toPNG()) };
  }
  return { text: await clipboard.readText() };
});
handle('pad-clipboard-write', async (e, { text, image } = {}) => {
  if (typeof text === 'string') { await clipboard.writeText(text); return true; }
  if (!(image instanceof Uint8Array) || image.length > 12 * 1024 * 1024) return false;
  const data = nativeImage.createFromBuffer(Buffer.from(image));
  if (data.isEmpty()) return false;
  await clipboard.write([new ClipboardItem({ 'image/png': new Blob([data.toPNG()], { type: 'image/png' }) })]);
  return true;
});
async function saveCardPng({ name, bytes }, options) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 33 || bytes.length > options.maxBytes) throw new Error('Некорректное изображение');
  const png = Buffer.from(bytes);
  if (png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || png.toString('ascii', 12, 16) !== 'IHDR' ||
      !options.validSize(png.readUInt32BE(16), png.readUInt32BE(20))) throw new Error('Некорректное изображение');
  const filename = typeof name === 'string' ? name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '').slice(0, 120).trim() : '';
  const result = await dialog.showSaveDialog(win, {
    title: options.title,
    defaultPath: path.join(app.getPath('pictures'), filename || options.filename),
    filters: [{ name: 'PNG', extensions: ['png'] }],
  });
  if (result.canceled || !result.filePath) return false;
  await fs.promises.writeFile(result.filePath, png);
  return true;
}
handle('save-quote-png', (e, data = {}) => saveCardPng(data, {
  title: 'Сохранить цитату как PNG', filename: 'Цитата.png', maxBytes: 8 * 1024 * 1024,
  validSize: (width, height) => width === 1080 && height === 1350,
}));
handle('save-impression-png', (e, data = {}) => saveCardPng(data, {
  title: 'Сохранить впечатление как PNG', filename: 'Впечатление.png', maxBytes: 8 * 1024 * 1024,
  validSize: (width, height) => width === 1080 && height === 1350,
}));
handle('save-notebook-png', (e, data = {}) => saveCardPng(data, {
  title: 'Сохранить разворот как PNG', filename: 'Разворот.png', maxBytes: 12 * 1024 * 1024,
  validSize: (width, height) => width === 1402 && height >= 400 && height <= 8192,
}));
// встроенная книга-путеводитель (лежит рядом с программой)
const guideFile = () => path.join(__dirname, 'guide.fb2');
handle('guide-stat', async () => { try { const s = await fs.promises.stat(guideFile()); return { size: s.size }; } catch (err) { return null; } });
handle('guide-read', () => fs.promises.readFile(guideFile()));
handle('initial-url', () => { const u = pendingUrl; pendingUrl = null; return u; });
handle('open-default-apps', () => {
  const build = Number(require('node:os').release().split('.')[2]);
  return shell.openExternal('ms-settings:defaultapps' + (build >= 22000 ? '?registeredAppUser=Polka' : ''));
});
handle('open-external', (e, url) => { if (/^https:/.test(String(url))) shell.openExternal(url); });

// ---------- сеть: только переводчик и Википедия/Викисловарь ----------
const NET_OK = /^https:\/\/(translate\.googleapis\.com|[a-z-]+\.(wikipedia|wiktionary)\.org)\//;
// картинки статей Википедии — только с её файлового сервера
const IMG_OK = /^https:\/\/upload\.wikimedia\.org\//;
const IMG_TYPES = /^image\/(jpeg|png|gif|webp)$/;
const IMG_MAX = 3 * 1024 * 1024;
const NET_TIMEOUT = 12000;
// Викимедиа требует понятный User-Agent (без него или с «безымянным» отвечает 403)
const NET_UA = () => 'PolkaReader/' + app.getVersion() + ' (personal offline e-book reader for Windows; Electron)';
handle('net-get', async (e, url) => {
  if (typeof url !== 'string' || !NET_OK.test(url)) return { ok: false, status: 0, text: '' };
  try {
    const r = await net.fetch(url, { headers: { 'User-Agent': NET_UA(), 'Accept': 'application/json' }, signal: AbortSignal.timeout(NET_TIMEOUT) });
    // после перенаправления — тоже только разрешённые адреса
    if (r.url && !NET_OK.test(r.url)) return { ok: false, status: 0, text: '' };
    return { ok: r.ok, status: r.status, text: await r.text() };
  } catch (err) {
    const timeout = !!err && (err.name === 'TimeoutError' || err.name === 'AbortError');
    return { ok: false, status: 0, timeout, text: String(err && err.message || err) };
  }
});
// картинка → data: URL (окно само в сеть за картинками не ходит: так не мешают ни CSP,
// ни прокси, ни требования Викимедиа к User-Agent и Referer)
handle('net-image', async (e, url) => {
  if (typeof url !== 'string' || !IMG_OK.test(url)) return null;
  try {
    const r = await net.fetch(url, { headers: { 'User-Agent': NET_UA(), 'Accept': 'image/webp,image/png,image/jpeg,image/gif;q=0.9' }, signal: AbortSignal.timeout(NET_TIMEOUT) });
    if (!r.ok || (r.url && !IMG_OK.test(r.url))) return null;
    const type = String(r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!IMG_TYPES.test(type) || Number(r.headers.get('content-length') || 0) > IMG_MAX) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (!buf.length || buf.length > IMG_MAX) return null;
    return 'data:' + type + ';base64,' + buf.toString('base64');
  } catch (err) { return null; }
});

// ---------- читательский дневник (Obsidian) ----------
// имя файла: без запрещённых символов, без «..» и без зарезервированных имён Windows (CON, NUL…)
const safeName = (s) => {
  let n = String(s).replace(/[\\/:*?"<>|#^\[\]\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^[. ]+|[. ]+$/g, '').slice(0, 120);
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(n)) n += '_';
  return n || 'Без названия';
};
const diaryPath = (dir, sub, name) => path.join(dir, ...(sub || []).map(safeName), ...(name != null ? [safeName(name) + '.md'] : []));
handle('quotes-default-dir', (e, booksDir) => (booksDir && inRoots(booksDir) ? path.join(booksDir, 'Читательский дневник') : null));
// папка дневника рядом с книгами; старая «Цитаты» переименовывается (если Windows позволит)
handle('diary-dir', async (e, booksDir) => {
  if (!inRoots(booksDir)) return { dir: null };
  const dir = path.join(booksDir, 'Читательский дневник'), old = path.join(booksDir, 'Цитаты');
  if (fs.existsSync(dir) || !fs.existsSync(old) || !withinRoot(old, booksDir)) return { dir };
  try { await fs.promises.rename(old, dir); return { dir, renamed: true, old }; }
  catch (err) { return { dir: old, kept: true }; }
});
// атомарная запись: во временный файл, затем переименование — файл не останется «наполовину»
// у каждой записи свой временный файл: две одновременные записи одного файла не смешиваются
let tmpSeq = 0;
async function writeAtomic(p, content) {
  const tmp = p + '.' + process.pid + '-' + (++tmpSeq) + '.polka-tmp';
  try {
    await fs.promises.writeFile(tmp, content, 'utf8');
    await fs.promises.rename(tmp, p);
  } catch (err) { fs.promises.unlink(tmp).catch(() => {}); throw err; }
}
// создаёт файл; если имя занято — добавляет (2), (3)…; возвращает полный путь
handle('note-create', async (e, { dir, sub, name, content, onlyIfMissing }) => {
  if (!inRoots(dir)) throw new Error('папка дневника не разрешена');
  const folder = diaryPath(dir, sub);
  if (!withinRoot(folder, dir)) throw new Error('папка дневника не разрешена');
  await fs.promises.mkdir(folder, { recursive: true });
  const base = safeName(name);
  let p = path.join(folder, base + '.md');
  if (onlyIfMissing) {
    if (!withinRoot(p, dir)) throw new Error('файл вне дневника');
    try { await fs.promises.writeFile(p, content, { encoding: 'utf8', flag: 'wx' }); }
    catch (err) { if (err.code !== 'EEXIST') throw err; }
    return p;
  }
  for (let i = 2; fs.existsSync(p); i++) p = path.join(folder, base + ' (' + i + ').md');
  await writeAtomic(p, content);
  return p;
});
handle('note-resolve', (e, { dir, sub, name }) => diaryPath(dir, sub, name));
handle('note-rmdir', async (e, { dir, sub }) => {
  if (!sub || !sub.length) return false;
  const d = diaryPath(dir, sub);
  if (!inRoots(dir) || !inRoots(d)) return false;
  try { await fs.promises.rmdir(d); return true; } catch (err) { return false; }
});
const mdOk = (p) => /\.md$/i.test(String(p)) && inRoots(p);
handle('note-read', async (e, p) => {
  if (!mdOk(p)) throw new Error('файл вне дневника');
  try { return (await fs.promises.readFile(p, 'utf8')).replace(/\r\n/g, '\n'); }
  catch (err) { if (err.code === 'ENOENT') return null; throw err; }
});
handle('note-write', async (e, p, content) => { if (!mdOk(p)) throw new Error('файл вне дневника'); await writeAtomic(p, content); return true; });
handle('note-delete', async (e, p) => { if (!mdOk(p)) return false; try { await fs.promises.unlink(p); return true; } catch (err) { return false; } });
// служебный файл «Полки» в папке дневника (.polka/…json): место чтения, закладки, копия записей
const dataPath = (dir, name) => {
  if (!inRoots(dir) || !/^[a-z0-9-]+\.json$/.test(name)) return null;
  const p = path.join(dir, '.polka', name);
  return withinRoot(p, dir) ? p : null;
};
handle('data-read', async (e, dir, name) => { const p = dataPath(dir, name); if (!p) return null; try { return await fs.promises.readFile(p, 'utf8'); } catch (err) { return null; } });
handle('data-write', async (e, dir, name, content) => {
  const p = dataPath(dir, name);
  if (!p) throw new Error('файл вне дневника');
  await fs.promises.mkdir(path.dirname(p), { recursive: true });
  await writeAtomic(p, content);
  return true;
});
// граф Obsidian: включить показ тегов и раскрасить «Авторы»/«Книги» в хранилище, где лежит дневник
handle('obsidian-graph', async (e, dir, done) => {
  if (!inRoots(dir)) return { vault: null };
  let d = dir;
  for (let i = 0; i < 6 && d; i++) {
    if (fs.existsSync(path.join(d, '.obsidian'))) break;
    const up = path.dirname(d); d = up === d ? null : up;
  }
  if (!d || !fs.existsSync(path.join(d, '.obsidian'))) return { vault: null };
  if ((done || []).includes(d)) return { vault: d, stuck: true };
  const gp = path.join(d, '.obsidian', 'graph.json');
  if (!withinRoot(gp, d)) return { vault: null };
  let g = {};
  if (fs.existsSync(gp)) {
    // файл есть, но не читается (Obsidian как раз пишет его) — не трогаем, попробуем в другой раз
    try { g = JSON.parse(fs.readFileSync(gp, 'utf8')); } catch (err) { return { vault: d, stuck: false }; }
  }
  const stuck = g.showTags === true && Array.isArray(g.colorGroups) && g.colorGroups.some((c) => /path:Книги/.test(c.query));
  if (!stuck) {
    g.showTags = true;
    const groups = Array.isArray(g.colorGroups) ? g.colorGroups.filter((c) => !/path:(Книги|Авторы)/.test(c.query)) : [];
    g.colorGroups = [{ query: 'path:Авторы', color: { a: 1, rgb: 0xE8603C } }, { query: 'path:Книги', color: { a: 1, rgb: 0x4A7FC4 } }].concat(groups);
    await writeAtomic(gp, JSON.stringify(g, null, 2));
  }
  return { vault: d, stuck };
});
handle('fullscreen', (e, on) => { if (!win) return false; win.setFullScreen(on === undefined ? !win.isFullScreen() : !!on); return win.isFullScreen(); });
handle('reading-keep-awake', (e, on) => {
  keepAwakeForReading = on === true;
  syncReadingPower();
});
handle('set-theme', (e, bg) => {
  if (!win || !/^#[0-9a-f]{6}$/i.test(String(bg))) return;
  win.setBackgroundColor(bg);
  try { const st = loadState(); st.bg = bg; writeJsonAtomic(stateFile(), st); } catch (err) { /* ok */ }
});

app.whenReady().then(() => { loadAllowed(); createWindow(); });
app.on('window-all-closed', () => app.quit());
