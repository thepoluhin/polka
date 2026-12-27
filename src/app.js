/* Полка — домашняя читалка FB2/EPUB */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const esc = BookParser.esc;
  const { BOOK_SEC, PAD_SEC, PAD_END, bookThoughtsRange, padRange, sectionStart } = DiaryMarkdown;
  const BUILD_DATE = '__BUILD_DATE__';
  const native = window.shelf || null;
  const LS = {
    mem: {},
    cached: new Set(['quotes', 'notes']),
    // испорченные элементы внутри списков (null, числа) — отбрасываем, а не падаем на них
    clean: (() => {
      const obj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
      const lists = (o) => { if (!obj(o)) return null; for (const k of Object.keys(o)) { if (Array.isArray(o[k])) o[k] = o[k].filter(obj); else delete o[k]; } return o; };
      const records = (o, valid) => { for (const k of Object.keys(o)) if (!valid(o[k])) delete o[k]; return o; };
      return { quotes: lists, notes: lists, bookmarks: lists,
        progress: (o) => records(o, obj),
        pads: (o) => records(o, (x) => obj(x) && Array.isArray(x.pages) && x.pages.length > 0 && x.pages.every((pg) => typeof pg === 'string')),
        shelves: (l) => l.filter((x) => obj(x) && typeof x.id === 'string' && Array.isArray(x.books)).map((x) => (typeof x.name === 'string' ? x : Object.assign(x, { name: String(x.name == null ? 'Полка' : x.name) }))) };
    })(),
    get(k, d) {
      if (k in this.mem) return this.mem[k] == null ? d : this.mem[k];
      let v;
      try { const raw = localStorage.getItem('polka.' + k); v = raw == null ? null : JSON.parse(raw); } catch (e) { v = null; }
      // испорченное значение другого типа (число вместо списка и т.п.) — как будто его нет
      if (v != null && d != null && (typeof v !== typeof d || Array.isArray(v) !== Array.isArray(d))) v = null;
      if (v != null && this.clean[k]) { try { v = this.clean[k](v); } catch (e) { v = null; } }
      if (this.cached.has(k)) this.mem[k] = v;
      return v == null ? d : v;
    },
    set(k, v) {
      if (this.cached.has(k)) this.mem[k] = v;
      try { localStorage.setItem('polka.' + k, JSON.stringify(v)); return true; }
      catch (e) {
        console.error(e);
        if (!LS.warned) { LS.warned = true; setTimeout(() => { LS.warned = false; }, 15000); try { window.__toast && window.__toast('Не удалось сохранить данные программы: ' + (e.name === 'QuotaExceededError' ? 'хранилище переполнено' : e.message), 6000); } catch (x) { /* ок */ } }
        return false;
      }
    },
  };
  let idSequence = 0;
  const newId = (prefix) => {
    const sequence = (idSequence++).toString(36).padStart(6, '0');
    const random = crypto.getRandomValues(new Uint32Array(1))[0].toString(36).padStart(7, '0');
    return prefix + Date.now().toString(36) + sequence + random;
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  const plural = (n, a, b, c) => { const m = n % 10, h = n % 100; return (m === 1 && h !== 11) ? a : (m >= 2 && m <= 4 && (h < 10 || h >= 20)) ? b : c; };

  // ============================================================
  //                      Хранилище (IndexedDB)
  // ============================================================
  const DB = {
    db: null,
    open() {
      if (this.db) return Promise.resolve(this.db);
      return new Promise((res, rej) => {
        const r = indexedDB.open('polka', 1);
        r.onupgradeneeded = () => {
          r.result.createObjectStore('meta', { keyPath: 'id' });
          r.result.createObjectStore('kv');
        };
        r.onsuccess = () => { this.db = r.result; res(this.db); };
        r.onerror = () => rej(r.error);
      });
    },
    async tx(store, mode, fn) {
      const db = await this.open();
      return new Promise((res, rej) => {
        const t = db.transaction(store, mode);
        const req = fn(t.objectStore(store));
        t.oncomplete = () => res(req && req.result);
        t.onerror = () => rej(t.error);
      });
    },
    get(store, key) { return this.tx(store, 'readonly', (s) => s.get(key)); },
    put(store, val, key) { return this.tx(store, 'readwrite', (s) => key === undefined ? s.put(val) : s.put(val, key)); },
    del(store, key) { return this.tx(store, 'readwrite', (s) => s.delete(key)); },
    all(store) { return this.tx(store, 'readonly', (s) => s.getAll()); },
  };

  // ============================================================
  //                         Настройки
  // ============================================================
  const THEMES = [
    { id: 'light', name: 'Белая', bg: '#ffffff', fg: '#1d1d1f' },
    { id: 'sepia', name: 'Сепия', bg: '#f7f0e3', fg: '#3a2e22' },
    { id: 'dusk', name: 'Сумерки', bg: '#3b3b3e', fg: '#e4e2de' },
    { id: 'night', name: 'Ночь', bg: '#1b1b1d', fg: '#cfcac2' },
    { id: 'black', name: 'Чёрная', bg: '#000000', fg: '#a9a59e' },
  ];
  const FONTS = [
    { id: 'Literata', name: 'Literata' },
    { id: 'PT Serif', name: 'PT Serif' },
    { id: 'Lora', name: 'Lora' },
    { id: 'IBM Plex Serif', name: 'Plex Serif' },
    { id: 'Georgia', name: 'Georgia' },
    { id: 'Palatino Linotype', name: 'Palatino' },
    { id: 'PT Sans', name: 'PT Sans' },
    { id: 'Segoe UI', name: 'Segoe UI' },
  ];
  const S = Object.assign({
    theme: 'light', font: 'Literata', size: 20, lh: 1.55, width: 680, cols: 'auto',
    justify: true, hyph: true, anim: true, sort: 'recent', focus: 'off', typo: true, remember: true, keepAwake: false,
  }, LS.get('settings', {}));
  // испорченные настройки: неизвестная тема и нечисловые размеры — значения по умолчанию
  if (!THEMES.some((t) => t.id === S.theme)) S.theme = 'light';
  for (const [k, d] of [['size', 20], ['lh', 1.55], ['width', 680]]) if (typeof S[k] !== 'number' || !isFinite(S[k])) S[k] = d;
  if (S.focus === 'shade') S.focus = 'sheet'; // «Полутень» 1.9.0 стала «Листом»
  if (!S.flip) S.flip = S.anim === false ? 'off' : 'turn'; // листание: off | slide | turn | curl
  S.anim = S.flip !== 'off';
  if (!S.sound) S.sound = 'soft'; // звук листания: off | soft | loud
  if (!S.auto) S.auto = 'off'; // автопрокрутка: off | слов в минуту
  if (!S.setTab) S.setTab = 'text';
  const saveSettings = () => LS.set('settings', S);

  function applyTheme() {
    document.documentElement.dataset.theme = S.theme;
    document.documentElement.classList.toggle('typo', S.typo !== false);
    const r = document.documentElement.style;
    r.setProperty('--book-font', '"' + S.font + '"');
    r.setProperty('--book-size', S.size + 'px');
    r.setProperty('--book-lh', S.lh);
    r.setProperty('--book-align', S.justify ? 'justify' : 'left');
    r.setProperty('--book-hyph', S.hyph ? 'manual' : 'none');
    if (native && native.setTheme) native.setTheme(THEMES.find((t) => t.id === S.theme).bg);
  }
  applyTheme();

  // ============================================================
  //                       Источник книг
  // ============================================================
  const BOOK_RE = /\.(fb2|epub|fb2\.zip)$/i;
  const GUIDE_ID = 'polka-guide', GUIDE_NAME = 'Полка — как здесь всё устроено.fb2';
  const Src = {
    kind: native ? 'native' : ('showDirectoryPicker' in window ? 'fsa' : 'input'),
    handle: null, // FSA
    files: null,  // input
    folderName() {
      if (this.kind === 'native') { const p = LS.get('folder', ''); return p ? p.split(/[\\/]/).filter(Boolean).pop() : ''; }
      if (this.kind === 'fsa') return this.handle ? this.handle.name : '';
      return this.files ? 'выбранная папка' : '';
    },
    async restore() {
      if (this.kind === 'native') {
        // первый запуск 1.8: сообщить программе уже выбранные раньше папки (дальше доступ только к ним)
        if (native.bootstrap) { try { await native.bootstrap({ folder: LS.get('folder', ''), quotesDir: S.quotesDir || '', extra: LS.get('extra', []) }); } catch (e) { /* ок */ } }
        if (LS.get('folder', '')) return 'ok';
        const sources = native.cloud ? await native.cloud('status').catch(() => []) : [];
        return sources.some(source => source.folder) ? 'ok' : 'none';
      }
      if (this.kind === 'fsa') {
        try { this.handle = await DB.get('kv', 'dir'); } catch (e) { this.handle = null; }
        if (!this.handle) return 'none';
        const p = await this.handle.queryPermission({ mode: 'read' });
        return p === 'granted' ? 'ok' : 'need-permission';
      }
      return 'none';
    },
    async reconnect() {
      const p = await this.handle.requestPermission({ mode: 'read' });
      return p === 'granted';
    },
    async pick() {
      if (this.kind === 'native') {
        const p = await native.pickFolder();
        if (!p) return false;
        LS.set('folder', p); return true;
      }
      if (this.kind === 'fsa') {
        try {
          const h = await window.showDirectoryPicker({ id: 'polka-books', mode: 'read' });
          this.handle = h; await DB.put('kv', h, 'dir'); return true;
        } catch (e) { return false; }
      }
      return new Promise((res) => {
        const inp = $('dir-input');
        inp.onchange = () => { this.files = Array.from(inp.files); res(this.files.length > 0); inp.value = ''; };
        inp.click();
      });
    },
    async list() {
      let out = [];
      if (this.kind === 'native') {
        const res = LS.get('folder','') ? await native.scan(LS.get('folder', '')) : [];
        const files = Array.isArray(res) ? res : (res.files || []);
        this.missing = !Array.isArray(res) && (res.missing || res.denied);
        out = files.map((f) => ({ name: f.name, size: f.size, mtime: f.mtime, path: f.path }));
      } else if (this.kind === 'fsa' && this.handle) {
        const walk = async (dir, depth) => {
          for await (const h of dir.values()) {
            if (h.kind === 'directory' && depth < 12) await walk(h, depth + 1);
            else if (h.kind === 'file' && BOOK_RE.test(h.name)) {
              const f = await h.getFile();
              out.push({ name: h.name, size: f.size, mtime: f.lastModified, handle: h });
            }
          }
        };
        await walk(this.handle, 0);
      } else if (this.files) {
        out = this.files.filter((f) => BOOK_RE.test(f.name)).map((f) => ({ name: f.name, size: f.size, mtime: f.lastModified, file: f }));
      }
      // книги, открытые вручную (только в приложении)
      if (native) {
        for (const p of LS.get('extra', [])) {
          if (out.some((o) => o.path === p)) continue;
          const st = await native.stat(p);
          if (st) out.push({ name: st.name, size: st.size, mtime: st.mtime, path: p, extra: true });
        }
      }
      // встроенная книга-путеводитель: не файл в папке, а часть программы (можно убрать с полки)
      if (native && native.guideStat && !this.missing && LS.get('folder', '') && !LS.get('guideHidden', false)) {
        const st = await native.guideStat().catch(() => null);
        if (st && st.size) out.push({ name: GUIDE_NAME, size: st.size, mtime: Date.now(), builtin: true });
      }
      const cache = new Map(await DB.get('kv', 'bookHashes').catch(() => null) || []);
      for (const e of out) {
        try { await identifyBook(e, cache); }
        catch (err) { console.warn(e.name, err); }
      }
      const paths = new Set(out.filter((e) => e.path).map((e) => e.path));
      if (!this.missing && paths.size) {
        DB.put('kv', Array.from(cache).filter(([p]) => paths.has(p)), 'bookHashes').catch(console.warn);
      }
      if(out.length) migrateBookKeys(out);
      if(native?.cloud){
        const sources=await native.cloud('status').catch(()=>{toast('Список облачных книг недоступен');return [];});
        for(const s of sources)out.push(...s.books);
      }
      return [...new Map(out.filter((e) => e.id).map((e) => [e.id, e])).values()];
    },
    async read(e) {
      if(e.cloud)return readCloud(e);
      if (e.bytes) return e.bytes;
      if (e.builtin) return new Uint8Array(await native.guideRead());
      if (e.path) return new Uint8Array(await native.read(e.path));
      const f = e.file || await e.handle.getFile();
      return new Uint8Array(await f.arrayBuffer());
    },
  };

  const legacyBookKey = (e) => e.name + '|' + e.size;
  async function identifyBook(e, cache = new Map()) {
    if (e.builtin) { e.id = GUIDE_ID; return; }
    const cached = e.path && cache.get(e.path);
    let hash;
    if (cached && cached.size === e.size && cached.mtime === e.mtime) hash = cached.hash;
    else {
      if (e.path && native.bookHash) hash = await native.bookHash(e.path);
      else {
        const digest = await crypto.subtle.digest('SHA-256', await Src.read(e));
        hash = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
      }
      if (e.path) cache.set(e.path, { size: e.size, mtime: e.mtime, hash });
    }
    e.id = 'sha256-' + hash;
  }

  function migrateBookKeys(entries) {
    const aliases = LS.get('bookAliases', {});
    const groups = new Map();
    for (const e of entries) {
      if (e.builtin || e.cloud) continue;
      const key = legacyBookKey(e);
      if (!groups.has(key)) groups.set(key, new Set());
      groups.get(key).add(e.id || null);
    }
    for (const [key, ids] of groups) {
      if (ids.has(null)) continue;
      const id = ids.values().next().value;
      aliases[key] = ids.size === 1 && (!Object.hasOwn(aliases, key) || aliases[key] === id) ? id : null;
    }
    LS.set('bookAliases', aliases);
    for (const store of ['progress', 'bookmarks', 'bookmarksT', 'quotes', 'notes', 'bookNotes', 'bookRatings', 'archivedBooks', 'archivedPads', 'pads', 'padOptions', 'notePaths']) {
      const records = LS.get(store, {});
      let changed = false;
      for (const key of Object.keys(records)) {
      const id = Object.hasOwn(aliases, key) && aliases[key];
        if (!id) continue;
        if (Object.hasOwn(records, id)) continue;
        records[id] = records[key];
        delete records[key];
        changed = true;
      }
      if (changed) LS.set(store, records);
    }
    const list = shelves();
    let changed = false;
    for (const shelf of list) {
      if (!Array.isArray(shelf.books) || !shelf.books.some((id) => aliases[id])) continue;
      shelf.books = [...new Set(shelf.books.map((id) => aliases[id] || id))];
      changed = true;
    }
    if (changed) saveShelves(list);
    const arrangement = padArrangement();
    const remap = (ids) => [...new Set(ids.map((id) => aliases[id] || id))];
    if (arrangement.order.some((id) => aliases[id]) || arrangement.stacks.some((stack) => stack.ids.some((id) => aliases[id]))) {
      LS.set('padArrangement', { order: remap(arrangement.order), stacks: arrangement.stacks.map((stack) => ({ ...stack, ids: remap(stack.ids) })) });
    }
  }

  async function identifyOpenedBook(e) {
    try { await identifyBook(e); }
    catch (err) { console.warn(err); toast('Не удалось прочитать файл книги'); return false; }
    migrateBookKeys([...L.entries, e]);
    return true;
  }

  // ============================================================
  //                          Библиотека
  // ============================================================
  const L = { entries: [], metas: {}, scanning: false, query: '' };
  const progress = () => LS.get('progress', {});

  const PALETTE = [
    ['#e8603c', '#b8432a'], ['#3d6e94', '#244a68'], ['#5d8a58', '#3b6138'], ['#8e5a9b', '#5f3a6b'],
    ['#c79a3b', '#946f22'], ['#2f7f7a', '#1d5653'], ['#a8455a', '#76293a'], ['#56607a', '#353c50'],
    ['#b5734a', '#82502f'], ['#4d7fbf', '#30598f'],
  ];
  const hash = (s) => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return Math.abs(h); };

  function coverHtml(meta, name, marks = '') {
    if (meta && meta.cover) {
      // обложка в своих настоящих пропорциях: узкая — ниже и уже, широкая — ниже; стоит «на полке» по нижнему краю
      const r = meta.ratio ? Math.max(0.45, Math.min(1, meta.ratio)) : 2 / 3;
      return '<div class="cover cover-img"><span class="ci" data-mid="' + esc(meta.id || '') + '" data-fit="' + (r < 2 / 3 ? 'tall' : 'wide') + '" style="aspect-ratio:' + r.toFixed(3) + '">' + marks + '<img src="' + meta.cover + '" alt="" loading="lazy" decoding="async"></span></div>';
    }
    const title = (meta && meta.title) || name.replace(BOOK_RE, '');
    const author = meta && meta.authors && meta.authors[0] || '';
    const [a, b] = PALETTE[hash(title) % PALETTE.length];
    return '<div class="cover' + (marks ? ' has-stk' : '') + '">' + marks + '<div class="gen-cover" style="background:linear-gradient(155deg,' + a + ',' + b + ')">' +
      '<div class="gc-author">' + esc(author) + '</div><div class="gc-title">' + esc(title) + '</div><div class="gc-rule"></div></div></div>';
  }

  // пропорции обложки узнаём, когда картинка загрузилась, и запоминаем
  document.addEventListener('load', (ev) => {
    const img = ev.target;
    if (!img || img.localName !== 'img' || !img.parentNode || !img.parentNode.classList || !img.parentNode.classList.contains('ci')) return;
    const ci = img.parentNode, r = img.naturalWidth / img.naturalHeight;
    if (!r || !isFinite(r)) return;
    const rr = Math.max(0.45, Math.min(1, r));
    ci.style.aspectRatio = rr.toFixed(3); ci.dataset.fit = rr < 2 / 3 ? 'tall' : 'wide';
    const m = L.metas[ci.dataset.mid];
    if (m && Math.abs((m.ratio || 0) - r) > 0.005) { m.ratio = r; DB.put('meta', m).catch(() => {}); }
  }, true);

  // средний цвет картинки — для корешка книги на полке (чуть темнее, чтобы светлые обложки не терялись)
  function avgColor(source, w, h) {
    try {
      const c = document.createElement('canvas'); c.width = 6; c.height = 9;
      const x = c.getContext('2d'); x.drawImage(source, 0, 0, w, h, 0, 0, 6, 9);
      const d = x.getImageData(0, 0, 6, 9).data; let r = 0, g = 0, b = 0;
      for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
      const n = d.length / 4, k = 0.82;
      return '#' + [r, g, b].map((v) => Math.round(v / n * k).toString(16).padStart(2, '0')).join('');
    } catch (e) { return null; }
  }
  function colorOfDataUrl(src) {
    return new Promise((res) => { const i = new Image(); i.onload = () => res(avgColor(i, i.naturalWidth, i.naturalHeight)); i.onerror = () => res(null); i.src = src; });
  }
  const genColor = (title) => PALETTE[hash(title) % PALETTE.length][1];
  const htmlToText = (html, max) => { const d = document.createElement('template'); d.innerHTML = String(html || ''); return (d.content.textContent || '').replace(/\s+/g, ' ').trim().slice(0, max || 700); };
  // описание и цвет корешка (версия метаданных 2)
  async function metaExtras(m, raw, bytes, e) {
    m.annot = htmlToText(raw.annotation, 700);
    m.open = m.annot ? '' : BookParser.opening(e.name, bytes);
    m.color = (m.cover && await colorOfDataUrl(m.cover)) || genColor(m.title || e.name);
    m.mv = 2;
  }

  async function makeThumb(bytes, type) {
    let img, url;
    try {
      const blob = new Blob([bytes], { type: type || 'image/jpeg' });
      try { img = await createImageBitmap(blob); }
      catch (e) {
        url = URL.createObjectURL(blob);
        img = new Image();
        img.src = url;
        await img.decode();
      }
      const w = 320, h = Math.round(img.height * w / img.width);
      if (!h || h > 2000) return null;
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      c.getContext('2d').drawImage(img, 0, 0, w, h);
      return c.toDataURL('image/jpeg', 0.86);
    } catch (e) { return null; }
    finally {
      img?.close?.();
      if (url) URL.revokeObjectURL(url);
    }
  }

  async function ensureMeta(e) {
    if (L.metas[e.id]) return L.metas[e.id];
    let m;
    try {
      const bytes = await Src.read(e);
      const raw = BookParser.meta(e.name, bytes);
      m = { id: e.id, title: raw.title, authors: raw.authors, series: raw.series, format: raw.format, lang: raw.lang,
        cover: raw.coverBytes ? await makeThumb(raw.coverBytes, raw.coverType) : null, added: Date.now() };
      if (e.builtin) m.gsize = e.size;
      await metaExtras(m, raw, bytes, e);
    } catch (err) {
      console.warn('meta', e.name, err);
      m = { id: e.id, title: e.name.replace(BOOK_RE, ''), authors: [], format: /epub$/i.test(e.name) ? 'epub' : 'fb2', cover: null, broken: true, added: Date.now(), mv: 2 };
      m.color = genColor(m.title);
    }
    L.metas[e.id] = m;
    DB.put('meta', m).catch(() => {});
    return m;
  }

  const cloudIcon = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M6 18a4 4 0 0 1-1-7.9 7 7 0 0 1 13.6-.9A4.5 4.5 0 0 1 18 18Z"/></svg>';
  const cloudMark = e => e.cloud && !e.offline ? '<span class="cloud-mark" role="img" aria-label="В облаке. Скачается при открытии" title="Скачается при открытии">'+cloudIcon+'</span>' : '';
  const remoteArg = e => ({id:e.id,version:e.version});
  async function cloudMeta(e,bytes) {
    const previous=L.metas[e.id];
    let raw={};
    try {
      if(!bytes){
        const part=await native.cloud('preview',e.cloud,remoteArg(e));
        if(part.files?.length) {
          const files=Object.create(null);
          for(const [name,data] of part.files) files[name]=new Uint8Array(data);
          raw=BookParser.meta(e.name,fflate.zipSync(files,{level:0}));
        } else if(part.head) {
          const head=new Uint8Array(part.head),tail=new Uint8Array(part.tail||[]);
          const chunk=new Uint8Array(head.length+tail.length+1);
          chunk.set(head);chunk[head.length]=10;chunk.set(tail,head.length+1);
          raw=BookParser.meta('preview.fb2',chunk);
        }
      } else raw=BookParser.meta(e.name,bytes);
    } catch { /* Временная карточка остаётся доступной до скачивания. */ }
    const cover=raw.coverBytes ? await makeThumb(raw.coverBytes,raw.coverType) : null;
    if(!bytes && e.offline) return;
    const m={id:e.id,title:raw.title||e.name.replace(BOOK_RE,''),authors:raw.authors||[],cover,
      format:raw.format||(/epub$/i.test(e.name)?'epub':'fb2'),series:raw.series||'',lang:raw.lang||'',
      added:previous?.added||Date.now(),mv:2,cloudVersion:e.version,partial:!bytes,retry:!bytes && !raw.title && !cover};
    m.annot=htmlToText(raw.annotation,700);
    m.color=(cover && await colorOfDataUrl(cover))||genColor(m.title);
    if(!bytes && e.offline) return;
    L.metas[e.id]=m;
    if(bytes||raw.title||cover) await DB.put('meta',m).catch(()=>{});
  }
  async function readCloud(e) {
    if(!e.offline)toast('Скачиваю книгу для чтения без сети…',3000);
    const bytes=new Uint8Array(await native.cloud('read',e.cloud,remoteArg(e)));
    if(!e.offline)toast('Книга доступна без сети');
    e.offline=true;
    if(!L.metas[e.id]||L.metas[e.id].partial||L.metas[e.id].cloudVersion!==e.version)await cloudMeta(e,bytes);
    if(reader.hidden) renderLibrary();
    return bytes;
  }
  let previewGeneration=0;
  async function previewCloud() {
    const gen=++previewGeneration;
    let updated=0;
    for(const e of L.entries){
      if(!e.cloud || L.metas[e.id] && !(e.offline && L.metas[e.id].partial))continue;
      if(gen!==previewGeneration)return;
      try { if(e.offline) await cloudMeta(e,new Uint8Array(await native.cloud('cached',e.cloud,remoteArg(e))));
        else await cloudMeta(e); } catch { continue; }
      if(++updated%6===0 && reader.hidden && $('ctx-menu').hidden) renderLibrary();
      await sleep(35);
    }
    if(updated && reader.hidden && gen===previewGeneration && $('ctx-menu').hidden)renderLibrary();
  }

  if(native?.cloud){
    const dialog=$('cloud-dialog'),box=$('cloud-list'),msg=$('cloud-message');
    let generation=0;
    function button(text,fn,primary=false){
      const b=document.createElement('button'); b.type='button';b.textContent=text;
      b.className=primary?'primary-btn':'cloud-option';
      b.onclick=async()=>{
        const current=++generation;
        box.querySelectorAll('button').forEach(el=>el.disabled=true);
        msg.textContent='Подождите…';
        try{await fn(current);}catch(err){
          if(current!==generation)return;
          msg.textContent=err.message.replace(/^Error invoking remote method .*?Error: /,'');
          box.replaceChildren();button('К списку облаков',home);
        }
      };
      box.appendChild(b);return b;
    }
    async function apply(op,key,arg){
      msg.textContent='Обновляю список книг…';
      await native.cloud(op,key,arg);
      for(const e of L.entries) if(e.cloud===key && !e.offline && L.metas[e.id]?.retry) delete L.metas[e.id];
      dialog.close();
      while(L.scanning)await sleep(50);
      SH.tab='later';SH.page=0;
      await scan();
      if(op!=='disconnect')toast('Список обновлён. Новые книги на полке «Отложенные».');
    }
    function browse(key,stack,children){
      box.replaceChildren();
      msg.textContent=stack.map(x=>x.name).join(' / ');
      button('Подключить эту папку с подпапками',()=>apply('choose',key,stack.at(-1).id),true);
      if(stack.length>1)button('← На уровень выше',async n=>{
        const up=stack.slice(0,-1),dirs=await native.cloud('browse',key,up.at(-1).id);
        if(n===generation)browse(key,up,dirs);
      });
      for(const dir of children.sort((a,b)=>a.name.localeCompare(b.name,'ru')))button(dir.name,async n=>{
        const dirs=await native.cloud('browse',key,dir.id);
        if(n===generation)browse(key,[...stack,dir],dirs);
      });
      button('К списку облаков',home);
    }
    async function home(n){
      await native.cloud('cancel');
      const sources=await native.cloud('status');
      if(n!==generation)return;
      box.replaceChildren();
      msg.textContent='Вход откроется в браузере. Доступ на чтение распространяется на весь диск. На полку попадут книги из выбранной папки и подпапок. Для описания нужны фрагменты файлов, для чтения — вся книга. Чтобы увидеть изменения, нажмите «Обновить список».';
      if(!sources.some(s=>s.ready)) {
        msg.textContent='Прямой вход не настроен. Если на компьютере есть папка облачного диска, сделайте книги доступными без интернета и выберите её как папку библиотеки.';
        button('Выбрать папку на компьютере',()=>{dialog.close();$('btn-folder-empty').click();},true);
      }
      for(const s of sources){
        if(!s.ready&&!s.folder)continue;
        const label=document.createElement('strong');label.textContent=s.label+(s.key==='yandex'?'':' · ограниченный доступ')+(s.folder?' · '+s.folder+' ('+s.books.length+')':'');
        box.appendChild(label);
        if(s.folder){
          if(s.ready)button('Обновить список',()=>apply('refresh',s.key));
          button('Отключить',()=>{box.replaceChildren();msg.textContent='Книги этой папки исчезнут с полок. Записи и скачанные файлы останутся на компьютере. Доступ можно отозвать у провайдера.';
            button('Отключить '+s.label,()=>apply('disconnect',s.key),true);button('Отмена',home);});
        }
        if(!s.ready)continue;
        button(s.folder?'Войти и заменить папку':'Войти и выбрать папку',async current=>{
          msg.textContent='Завершите вход в браузере. Затем выберите папку здесь.';
          const dirs=await native.cloud('login',s.key);
          if(current!==generation)return;
          if(dirs.manual){
            box.replaceChildren();
            const prompt='Введите код целиком со страницы Яндекса. Код действует 10 минут.';
            msg.textContent=prompt;
            const input=document.createElement('input');
            input.type='password';input.autocomplete='off';
            input.placeholder='Код Яндекса';input.setAttribute('aria-label',input.placeholder);
            input.className='cloud-option';box.appendChild(input);
            const readCode=()=>input.value.replace(/[\s\u200b\u200e\u200f]/g,'');
            const submit=button('Подтвердить код',async n=>{
              const code=readCode();input.value='';input.disabled=true;
              const folders=await native.cloud('confirmCode',s.key,code);
              if(n===generation)browse(s.key,[{id:'root',name:s.label}],folders);
            },true);
            submit.disabled=true;
            input.oninput=()=>{
              const code=readCode();
              submit.disabled=!/^[a-zA-Z0-9._~-]{1,512}$/.test(code);
              msg.textContent=code&&submit.disabled?'Проверьте ввод. Вставьте только код со страницы Яндекса, без адреса страницы.':prompt;
            };
            input.onkeydown=ev=>{if(ev.key==='Enter'&&!ev.isComposing){ev.preventDefault();submit.click();}};
            button('К списку облаков',home);input.focus();return;
          }
          if(current===generation)browse(s.key,[{id:'root',name:s.label}],dirs);
        });
      }
    }
    dialog.onclose=()=>{generation++;box.replaceChildren();native.cloud('cancel').catch(()=>{});};
    $('cloud-close').onclick=()=>dialog.close();
    $('cloud-open').innerHTML=cloudIcon;
    for(const b of [$('cloud-open'),$('cloud-empty')]){
      b.hidden=false;b.onclick=()=>{
        box.replaceChildren();msg.textContent='Открываю настройки…';dialog.showModal();
        home(++generation).catch(()=>msg.textContent='Не удалось открыть настройки облака.');
      };
    }
  }

  async function loadLibrary() {
    const state = await Src.restore();
    $('folder-name').textContent = Src.folderName() || 'Выбрать папку';
    if (state === 'none') { renderLibrary(); return; }
    if (state === 'need-permission') {
      $('reconnect-name').textContent = '«' + Src.folderName() + '»';
      showOnly('reconnect');
      return;
    }
    // место чтения и закладки из дневника (свежее — например, с другого компьютера через OneDrive)
    if (window.__loadState) { try { await window.__loadState(); } catch (e) { console.warn(e); } }
    await scan();
  }

  async function scan(quiet) {
    if (L.scanning) return;
    L.scanning = true; L.lastScan = Date.now();
    const st = $('scan-status');
    const before = new Set(L.entries.map((e) => e.id));
    if (!quiet) { st.hidden = false; st.innerHTML = '<div class="spinner" style="width:16px;height:16px;border-width:2px"></div> Ищу книги…'; }
    try {
      // сведения о книгах из базы читаем один раз за запуск (дальше L.metas — их точная копия),
      // и параллельно с обходом папки: на 1000+ книг с обложками это заметные доли секунды
      const [metas, list] = await Promise.all([L.metasLoaded ? null : DB.all('meta').catch(() => null), Src.list()]);
      if (metas) { for (const m of metas) if (!L.metas[m.id]) L.metas[m.id] = m; L.metasLoaded = true; }
      L.entries = list;
      for(const e of list)if(e.cloud && L.metas[e.id]?.cloudVersion!==e.version)delete L.metas[e.id];
      // путеводитель обновляется вместе с программой — обложку и название перечитываем
      const g = L.entries.find((e) => e.builtin);
      if (g && L.metas[GUIDE_ID] && L.metas[GUIDE_ID].gsize !== g.size) delete L.metas[GUIDE_ID];
      if (Src.missing && !list.some(e=>e.cloud)) {
        // папки нет (отключён диск, флешка, сеть) — не путаем это с «новой установкой»
        L.scanning = false; st.hidden = true;
        showFolderMissing();
        return;
      }
      renderLibrary();
      const todo = L.entries.filter((e) => !e.cloud && !L.metas[e.id]);
      let done = 0, last = Date.now();
      for (const e of todo) {
        st.innerHTML = 'Добавляю книги: ' + (done + 1) + ' из ' + todo.length + ' <div class="bar"><i style="width:' + Math.round(done / todo.length * 100) + '%"></i></div>';
        await ensureMeta(e);
        done++;
        if (Date.now() - last > 700) { renderLibrary(); last = Date.now(); await sleep(0); }
      }
    } catch (err) {
      console.error(err);
      toast('Не удалось прочитать папку: ' + (err.message || err));
    }
    st.hidden = true;
    L.scanning = false;
    renderLibrary();
    upgradeMetas();
    if(native?.cloud)previewCloud().catch(console.warn);
    if (quiet && before.size) { const n = L.entries.filter((e) => !before.has(e.id) && !e.builtin).length; if (n) toast('В папке ' + plural(n, 'появилась', 'появились', 'появилось') + ' ' + n + ' ' + plural(n, 'новая книга', 'новые книги', 'новых книг')); }
  }
  // книги, добавленные до 1.13: тихо дочитываем описание и цвет корешка
  let upgrading = false;
  async function upgradeMetas() {
    if (upgrading) return; upgrading = true;
    let last = Date.now(), n = 0;
    try {
      for (const e of L.entries.slice()) {
        const m = L.metas[e.id];
        if (e.cloud || !m || (m.mv || 0) >= 2) continue;
        if (m.broken) { m.mv = 2; m.color = genColor(m.title || e.name); DB.put('meta', m).catch(() => {}); continue; }
        try { const bytes = await Src.read(e); await metaExtras(m, BookParser.meta(e.name, bytes), bytes, e); }
        catch (err) { m.mv = 2; m.color = m.color || genColor(m.title || e.name); }
        DB.put('meta', m).catch(() => {}); n++;
        if (Date.now() - last > 1500) { if (reader.hidden) renderLibrary(); last = Date.now(); }
        await sleep(0);
      }
    } finally { upgrading = false; }
    if (n && reader.hidden) renderLibrary();
  }
  window.__upgradeMetas = upgradeMetas;
  // папку пересматриваем сами: при возвращении в окно и при выходе из книги
  const quietRescan = (minAge) => { if (Src.kind === 'native' && Src.folderName() && !L.scanning && !Src.missing && Date.now() - (L.lastScan || 0) > minAge) scan(true); };
  window.addEventListener('focus', () => { if (reader.hidden) quietRescan(10000); });

  function showFolderMissing() {
    showOnly('reconnect');
    document.querySelector('#reconnect h1').textContent = 'Папка с книгами недоступна';
    document.querySelector('#reconnect p').innerHTML = 'Не получается открыть <b>' + esc(LS.get('folder', '')) + '</b>.<br>Возможно, отключён диск, флешка или сетевая папка.';
    $('btn-reconnect').textContent = 'Повторить';
  }
  function showOnly(which) {
    for (const id of ['empty', 'reconnect', 'shelves', 'remember', 'notebook', 'pads', 'archive']) $(id).hidden = true;
    if (which) $(which).hidden = false;
  }

  function bookInfo(e) {
    const m = L.metas[e.id] || {};
    return {
      e, m,
      title: m.title || e.name.replace(BOOK_RE, ''),
      author: (m.authors || []).join(', '),
      fmt: m.format || (/epub$/i.test(e.name) ? 'epub' : 'fb2'),
    };
  }

  function renderLibrary(refreshRemember = false) {
    syncLibTabs();
    if (NB.view === 'notebook') { showOnly('notebook'); renderNotebook(); return; }
    if (NB.view === 'pads') { showOnly('pads'); renderPads(); return; }
    if (NB.view === 'archive') { showOnly('archive'); renderArchive(); return; }
    if (!L.entries.length) {
      if (L.scanning) { showOnly(null); return; }
      if (Src.missing) { showFolderMissing(); return; }
      showOnly('empty');
      return;
    }
    showOnly('shelves');
    renderRemember(refreshRemember);
    renderShelves();
  }

  // ---------- полки: «Читаю сейчас», «Отложенные», «Прочитано» и свои ----------
  // Три основные заполняются сами по месту чтения; свои полки — ярлыки (книга может стоять на нескольких).
  const SH = { tab: null, page: 0, pages: 1, edit: null };
  const AUTO_SHELVES = [['reading', 'Читаю сейчас'], ['later', 'Отложенные'], ['done', 'Прочитано']];
  const shelves = () => LS.get('shelves', []);
  const saveShelves = (list) => { LS.set('shelves', list); LS.set('shelvesT', Date.now()); if (window.__saveStateSoon) window.__saveStateSoon(); };
  const bookStatus = (p) => (!p ? 'later' : p.later ? 'later' : (p.done || p.pct >= 0.995) ? 'done' : p.pct > 0.001 ? 'reading' : 'later');
  const archiveKey = (kind) => kind === 'book' ? 'archivedBooks' : 'archivedPads';
  const archivedItems = (kind) => LS.get(archiveKey(kind), {});
  const isArchived = (kind, id) => Object.hasOwn(archivedItems(kind), id);
  function setArchived(kind, id, archived) {
    const all = archivedItems(kind);
    if (archived) all[id] = Date.now();
    else delete all[id];
    return LS.set(archiveKey(kind), all);
  }
  function archiveItem(kind, id) {
    closeCtx();
    if (!setArchived(kind, id, true)) { toast('Не удалось убрать в архив'); return; }
    renderLibrary();
  }
  function restoreArchivedItem(kind, id) {
    closeCtx();
    if (!setArchived(kind, id, false)) { toast('Не удалось вернуть из архива'); return; }
    renderLibrary();
  }
  function setBookStatus(id, st) {
    const all = progress(), p = Object.assign({ ch: 0, off: 0, pct: 0 }, all[id]);
    p.t = Date.now();
    if (st === 'later') { p.later = true; delete p.done; } else { delete p.later; p.done = Date.now(); }
    all[id] = p; LS.set('progress', all);
    if (window.__saveStateSoon) window.__saveStateSoon();
  }

  // вид полки: «обложки» или «с описанием»; запоминается для каждой полки
  const shelfView = (id) => { const v = S.shelfView || {}; return v[id] || (id === 'reading' ? 'list' : 'grid'); };
  function setShelfView(id, mode) { S.shelfView = Object.assign({}, S.shelfView, { [id]: mode }); saveSettings(); SH.page = 0; renderShelves(); }

  // сколько книг помещается на странице полки без прокрутки
  function shelfPageStarts(mode, items, progress, notebooks) {
    const grid = $('grid'), main = $('lib-main');
    const style = getComputedStyle(grid);
    const tracks = style.gridTemplateColumns.match(/[\d.]+px/g) || [];
    const columns = Math.max(1, tracks.length);
    const coverWidth = parseFloat(tracks[0]) || grid.clientWidth;
    const coverHeight = coverWidth * 1.5 + 92;
    const listHeight = parseFloat(style.getPropertyValue('--book-row-height'));
    const detailHeight = parseFloat(style.getPropertyValue('--book-row-detail-height'));
    const gap = parseFloat(style.rowGap);
    const top = grid.getBoundingClientRect().top - main.getBoundingClientRect().top + main.scrollTop;
    const available = main.clientHeight - top - parseFloat(getComputedStyle(main).paddingBottom);
    // Высота ряда зависит от самой высокой карточки, включая прогресс и кнопку блокнота.
    const rows = [];
    for (let start = 0; start < items.length; start += columns) {
      const detailed = mode === 'list' && items.slice(start, start + columns).some(({ e }) =>
        bookStatus(progress[e.id]) !== 'later' || !padEmpty(notebooks[e.id]));
      rows.push({ start, height: mode === 'list' ? (detailed ? detailHeight : listHeight) : coverHeight });
    }
    const totalHeight = rows.reduce((sum, row) => sum + row.height, 0) + Math.max(0, rows.length - 1) * gap;
    if (totalHeight <= available) return [0, items.length];

    const folio = getComputedStyle($('sh-folio'));
    const limit = available - parseFloat(folio.marginTop) - parseFloat(folio.minHeight);
    const starts = [0];
    let used = 0;
    for (const row of rows) {
      if (used && used + gap + row.height > limit) {
        starts.push(row.start);
        used = 0;
      }
      used += row.height + (used ? gap : 0);
    }
    starts.push(items.length);
    return starts;
  }

  function folioHtml(pages, cur) {
    let nums = [];
    if (pages <= 9) nums = Array.from({ length: pages }, (_, i) => i);
    else {
      const set = new Set([0, pages - 1, cur - 1, cur, cur + 1].filter((i) => i >= 0 && i < pages));
      let prev = -1;
      for (const i of [...set].sort((a, b) => a - b)) { if (i - prev > 1) nums.push(-1); nums.push(i); prev = i; }
    }
    return nums.map((i) => i < 0 ? '<span class="fo-gap">…</span>' : i === cur ? '<b>— ' + (i + 1) + ' —</b>' : '<button data-shpage="' + i + '">' + (i + 1) + '</button>').join('');
  }

  // корешки полки: цвета обложек, высота и толщина чуть разные у каждой книги
  function spinesHtml(list) {
    return '<span class="spines" aria-hidden="true">' + list.slice(0, 14).map((b) => {
      const h = hash(b.e.id), color = b.m.color || genColor(b.title);
      return '<i style="width:' + (9 + (h % 4) * 2) + 'px;height:' + (44 + ((h >> 3) % 4) * 4) + 'px;background:' + color + '"></i>';
    }).join('') + '</span>';
  }


  // «I» или «3» — это номер главы, добавим слово
  const chapLabel = (c) => !c ? '' : /^[IVXLCDM\d]+\.?$/i.test(String(c).trim()) ? 'глава ' + String(c).trim() : c;
  // что написать о книге: начатая — «где вы остановились»;
  // не начатая — аннотация, иначе начало текста
  function bookBlurb(b, p) {
    if (bookStatus(p) === 'reading') {
      // цитаты и мысли начатой книги — стикерами на обложке, в тексте только место чтения
      if (p && p.snip) return { kind: 'Где вы остановились', text: p.snip, serif: true };
      return b.m.annot ? { kind: 'О книге', text: b.m.annot } : null;
    }
    if (bookStatus(p) === 'done') {
      const impression = allBookThoughts()[b.e.id]?.body?.replace(/\s+/g, ' ').trim();
      if (impression) return { kind: 'Моё впечатление', text: shorten(impression, 180) };
    }
    if (b.m.annot) return { kind: 'О книге', text: b.m.annot };
    if (b.m.open) return { kind: 'Начало книги', text: b.m.open };
    return null;
  }
  // ---------- стикеры: цитаты и мысли торчат из книги, высота — место в книге ----------
  const STK = {};
  function stickers(id) {
    const items = [].concat(((LS.get('quotes', {}) || {})[id] || []).map((x) => Object.assign({ kind: 'quote' }, x)), ((LS.get('notes', {}) || {})[id] || []).map((x) => Object.assign({ kind: 'note' }, x)))
      .filter((x) => typeof x.pct === 'number').sort((a, b) => a.pct - b.pct);
    if (!items.length) return '';
    // близкие склеиваются в один стикер; больше 12 на книгу не показываем
    // расстояние считаем от первой записи стикера, чтобы склейка не тянулась цепочкой через всю книгу
    let gap = 0.045, groups;
    do {
      groups = [];
      for (const it of items) { const g = groups[groups.length - 1]; if (g && it.pct - g[0].pct < gap) g.push(it); else groups.push([it]); }
      gap += 0.015;
    } while (groups.length > 12);
    STK[id] = groups;
    return '<span class="stk">' + groups.map((g, i) => {
      const p = Math.max(0, Math.min(1, g[0].pct));
      return '<i data-stk="' + esc(id) + '" data-g="' + i + '" style="top:calc(4% + ' + (p * 86).toFixed(2) + '%);--sx:' + ((hash(g[0].id || String(i)) % 3) * 3) + 'px;background:' + itemColor(g[0]) + '"></i>';
    }).join('') + '</span>';
  }
  const stkTip = () => $('stk-tip');
  let stkHide = null, stkHot = null;
  function showStkTip(el) {
    clearTimeout(stkHide);
    const id = el.dataset.stk, g = (STK[id] || [])[+el.dataset.g];
    if (!g) return;
    if (stkHot) stkHot.classList.remove('hot');
    stkHot = el; el.classList.add('hot');
    const tip = stkTip();
    tip.innerHTML = g.slice(0, 3).map((it) => {
      const text = it.text || it.body || '';
      const tags = (it.tags || []).slice(0, 2).map((t) => '<span style="background:' + tagColor(t) + '">#' + esc(t) + '</span>').join('');
      return '<button class="st-item" data-stkopen="' + esc(id) + '" data-item="' + esc(it.id) + '"><span class="st-q">' + (it.text ? '«' : '') + esc(text.slice(0, 220)) + (text.length > 220 ? '…' : '') + (it.text ? '»' : '') + '</span>' +
        '<span class="st-m">' + tags + esc((it.chapter ? chapLabel(it.chapter) + ' · ' : '') + Math.round(it.pct * 100) + '% книги') + '</span></button>';
    }).join('') + (g.length > 3 ? '<div class="st-more">и ещё ' + (g.length - 3) + '</div>' : '');
    tip.hidden = false;
    const r = el.getBoundingClientRect(), tr = tip.getBoundingClientRect();
    let x = r.right + 10, side = 'r';
    if (x + tr.width > innerWidth - 8) { x = r.left - tr.width - 10; side = 'l'; }
    tip.dataset.side = side;
    tip.style.left = Math.max(8, x) + 'px';
    tip.style.top = Math.max(8, Math.min(innerHeight - tr.height - 8, r.top + r.height / 2 - 26)) + 'px';
  }
  function hideStkTip(now) {
    clearTimeout(stkHide);
    const go = () => { stkTip().hidden = true; if (stkHot) { stkHot.classList.remove('hot'); stkHot = null; } };
    if (now) go(); else stkHide = setTimeout(go, 260);
  }
  function openSticker(id, itemId) {
    const it = [].concat((LS.get('quotes', {}) || {})[id] || [], (LS.get('notes', {}) || {})[id] || []).find((x) => x.id === itemId);
    hideStkTip(true);
    if (it) openLibraryItem(id, it);
  }

  function coverBookmark(id) {
    const count = bookmarksFor(id).length;
    if (!count) return '';
    const label = 'Закладки: ' + count;
    return '<button type="button" class="cover-bookmark" data-cover-bookmark="' + esc(id) + '" aria-label="' + label + '" title="' + label + '"' +
      ' aria-controls="ctx-menu" aria-expanded="false"></button>';
  }
  function openShelfBookmark(id, mark) {
    const entry = L.entries.find((book) => book.id === id);
    if (entry && mark) openEntry(entry, { ch: mark.ch, off: mark.off, libraryReturn: { scrollTop: $('lib-main').scrollTop } });
  }
  function clickCoverBookmark(trigger) {
    const id = trigger.dataset.coverBookmark, list = bookmarksFor(id);
    if (trigger === bookmarkMenuTrigger) { closeCtx(); return; }
    if (!list.length) { closeCtx(); return; }
    const { left, bottom } = trigger.getBoundingClientRect();
    const items = list.map((mark, i) =>
      '<button type="button" data-act="open-bookmark" data-book="' + esc(id) + '" data-index="' + i + '">' +
      '<span>' + esc(mark.text || mark.chapter || 'Страница ' + (i + 1)) + '</span>' +
      '<small>' + esc([mark.chapter, Number.isFinite(mark.pct) ? Math.round(mark.pct * 100) + '%' : ''].filter(Boolean).join(' · ')) + '</small></button>');
    openCtx('<div class="cx-bookmarks" role="group" aria-label="Закладки"><div class="cx-label" aria-hidden="true">Закладки</div>' + items.join('') + '</div>', left, bottom + 4);
    bookmarkMenuTrigger = trigger;
    trigger.setAttribute('aria-expanded', 'true');
    $('ctx-menu').querySelector('button').focus({ preventScroll: true });
  }
  function shelfOpenButton(title) {
    return '<button type="button" class="shelf-open" aria-label="' + esc(title) + '"></button>';
  }

  // большая карточка книги, которую читаете (1–2 книги в «Читаю сейчас», вид «с описанием»).
  // Строки сетки — название, автор, текст, кнопка — общие у соседних карточек, поэтому всё стоит ровно.
  const notebookCoverSrc = 'data:image/webp;base64,__NOTEBOOK_COVER__';
  function notebookCover(stamp = false, caption = '') {
    return '<span class="hb-pad-cover" aria-hidden="true"><img src="' + notebookCoverSrc + '" alt="" draggable="false">' +
      (stamp ? '<span class="hb-pad-stamp">Блокнот</span>' : caption) + '</span>';
  }
  function heroHtml(b, p, size) {
    const pct = Math.round((p.pct || 0) * 100), bl = bookBlurb(b, p);
    const chapter = bl?.serif ? chapLabel(p.chap) : '';
    let excerpt = bl?.text || '';
    if (chapter) {
      const clean = (text) => String(text || '').replace(/\u00ad/g, '').replace(/\s+/g, ' ').trim();
      const heading = clean(p.chap), text = clean(excerpt);
      if (heading && text.toLowerCase().startsWith(heading.toLowerCase()) && /^(?:[\s.:…—–-]|$)/.test(text.slice(heading.length))) {
        excerpt = text.slice(heading.length).replace(/^[\s.:…—–-]+/, '');
      }
    }
    const hasPad = !padEmpty(padOf(b.e.id));
    const notebook = hasPad
      ? '<div class="hb-pad">' + notebookCover(true) + '<button type="button" class="hb-pad-action" data-open-pad="' + esc(b.e.id) + '" aria-label="Открыть блокнот">Открыть</button></div>'
      : '<div class="hb-pad hb-pad-empty"><span class="hb-pad-cover">Нет блокнота</span></div>';
    return '<div class="hb' + (size === 1 ? ' big' : '') + '" data-id="' + esc(b.e.id) + '">' +
      '<div class="hb-book"><div class="hb-cover">' + coverHtml(b.m, b.e.name, cloudMark(b.e) + stickers(b.e.id) + coverBookmark(b.e.id)) + '</div>' +
      '<button type="button" class="hb-go" title="Продолжить чтение"><i style="width:' + Math.max(pct, 2) + '%"></i><b>Продолжить</b><em>' + pct + '%</em></button></div>' +
      '<div class="hb-t">' + esc(b.title) + '</div>' +
      '<div class="hb-a">' + (b.author ? '<span>Автор</span> ' + esc(b.author) : '') + '</div>' +
      '<div class="hb-sec"><div class="hb-position">' + (bl ? '<div class="hb-k">' + bl.kind + '</div>' +
        (chapter ? '<div class="hb-ch">' + esc(chapter) + '</div>' : '') +
        (excerpt ? '<div class="' + (bl.serif ? 'hb-q' : 'hb-anno') + '">' + esc(excerpt) + '</div>' : '') : '') + '</div>' + notebook + '</div>' +
      '</div>';
  }

  function alignHeroNotebooks(grid) {
    for (const title of grid.querySelectorAll('.hb-t')) {
      const bounds = title.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(title);
      let edge = bounds.left;
      for (const line of range.getClientRects()) {
        if ((line.top + line.bottom) / 2 < bounds.bottom) edge = Math.max(edge, line.right);
      }
      if (edge > bounds.left) {
        const width = Math.min(edge, bounds.right) - bounds.left;
        title.closest('.hb').style.setProperty('--hb-title-width', width + 'px');
      }
    }
  }

  function renderShelves() {
    if (bookmarkMenuTrigger) closeCtx();
    const prog = progress();
    const q = L.query.trim().toLowerCase().replace(/ё/g, 'е');
    const archived = archivedItems('book');
    const all = L.entries.filter((e) => !Object.hasOwn(archived, e.id)).map(bookInfo);
    const mine = shelves();
    // «Отложенные» — только неразложенное: книга, поставленная на свою полку, живёт там
    const placed = new Set([].concat(...mine.map((x) => x.books)));
    // книги с «тихих» полок (стихи и всё, к чему возвращаются всю жизнь) живут только на своей полке
    const quiet = quietBooks(mine);
    const by = { reading: [], later: [], done: [] };
    for (const b of all) { const st = bookStatus(prog[b.e.id]); if (st === 'later' ? !placed.has(b.e.id) : !quiet.has(b.e.id)) by[st].push(b); }

    // какая полка открыта: при запуске — «Читаю сейчас», если на ней что-то есть
    const valid = (t) => t === 'later' || (by[t] && by[t].length) || mine.some((x) => x.id === t);
    if (!SH.tab || !valid(SH.tab)) { SH.tab = by.reading.length ? 'reading' : 'later'; SH.page = 0; }

    const coll = new Intl.Collator('ru', { sensitivity: 'base', numeric: true });
    const surname = (a) => { const parts = a.split(',')[0].trim().split(/\s+/); return parts[parts.length - 1] || ''; };
    const recent = (a, b) => ((prog[b.e.id] || {}).t || 0) - ((prog[a.e.id] || {}).t || 0) || (b.e.mtime || 0) - (a.e.mtime || 0);
    const sorted = (list, id) => {
      list = list.slice();
      if (id === 'reading') list.sort(recent);
      else if (S.sort === 'title') list.sort((a, b) => coll.compare(a.title, b.title));
      else if (S.sort === 'author') list.sort((a, b) => coll.compare(surname(a.author) || 'я', surname(b.author) || 'я') || coll.compare(a.title, b.title));
      else list.sort(recent);
      if (id === 'later') list.sort((a, b) => (b.e.builtin ? 1 : 0) - (a.e.builtin ? 1 : 0)); // путеводитель — первым
      return list;
    };
    const shelfBooks = (id) => by[id] ? by[id] : (() => { const sh = mine.find((x) => x.id === id), ids = new Set(sh ? sh.books : []); return all.filter((b) => ids.has(b.e.id)); })();

    // колонка полок справа
    const side = (id, name, custom) => {
      const list = sorted(shelfBooks(id), id);
      if (SH.edit === id) return '<div class="sh-tab editing"><input class="sh-input" id="sh-input" data-shelf="' + esc(id) + '" value="' + esc(name) + '" maxlength="40" spellcheck="false"></div>';
      return '<button class="sh-tab' + (!q && SH.tab === id ? ' on' : '') + '" data-shelf="' + esc(id) + '" aria-pressed="' + String(!q && SH.tab === id) + '"' + (custom ? ' data-custom="1"' : '') + '>' +
        '<span class="st-name">' + esc(name) + '</span><small>' + list.length + '</small>' + spinesHtml(list) + '</button>';
    };
    let col = '';
    for (const [id, name] of AUTO_SHELVES) if (id === 'later' || by[id].length) col += side(id, name);
    if (mine.length) col += '<div class="sh-sep"></div>';
    for (const x of mine) col += side(x.id, x.name, true);
    col += SH.edit === 'new' ? '<input class="sh-input sh-input-new" id="sh-input" data-shelf="new" placeholder="Название полки" maxlength="40" spellcheck="false">'
      : '<button class="sh-new" id="sh-new">+ Новая полка</button>';
    $('sh-tabs').innerHTML = col;
    $('shelves').hidden = false;
    if (SH.edit) { const inp = $('sh-input'); if (inp) { inp.focus(); inp.select(); } }

    // открытая полка слева
    let items, title, emptyText = 'Ничего не найдено', viewKey;
    if (q) {
      items = sorted(all.filter((b) => (b.title + ' ' + b.author + ' ' + (b.m.series || '') + ' ' + b.e.name).toLowerCase().replace(/ё/g, 'е').includes(q)), '');
      title = 'Найдено'; viewKey = 'search';
    } else {
      items = sorted(shelfBooks(SH.tab), SH.tab); viewKey = SH.tab;
      title = (AUTO_SHELVES.find((x) => x[0] === SH.tab) || [0, (mine.find((x) => x.id === SH.tab) || {}).name || ''])[1];
      emptyText = SH.tab === 'later' ? 'Здесь пусто: все книги уже начаты, прочитаны или разложены по вашим полкам' : by[SH.tab] ? 'На этой полке пока пусто' : 'На этой полке пока пусто. Правый клик по книге → «На полку».';
    }
    const mode = shelfView(viewKey);
    $('sh-title').innerHTML = esc(title) + '<span>' + items.length + '</span>';
    $('sh-view').dataset.key = viewKey;
    $('sh-view').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.shview === mode));
    const heroMode = !q && SH.tab === 'reading' && mode === 'list' && items.length && items.length <= 2;
    const grid = $('grid');
    grid.className = heroMode ? 'grid hb-list n' + items.length : mode === 'list' ? 'grid rows' : 'grid';

    const notebookRecords = mode === 'list' ? pads() : {};
    const starts = heroMode ? [0, items.length] : shelfPageStarts(mode, items, prog, notebookRecords);
    SH.pages = starts.length - 1;
    SH.page = Math.max(0, Math.min(SH.page, SH.pages - 1));
    const pageItems = items.slice(starts[SH.page], starts[SH.page + 1]);
    $('nothing-found').hidden = items.length > 0;
    $('nothing-found').textContent = emptyText;
    const more = '<span class="bc-more" data-more="1" title="На полку, отложить, прочитано">⋯</span>';
    grid.innerHTML = heroMode ? pageItems.map((b) => heroHtml(b, prog[b.e.id] || {}, items.length)).join('') : pageItems.map((b) => {
      const p = prog[b.e.id], st = bookStatus(p);
      const rating = st === 'done' ? bookRating(b.e.id) : 0;
      let metaLine = '';
      if (st === 'reading') metaLine = '<div class="progress"><i style="width:' + (p.pct * 100).toFixed(1) + '%"></i></div><span>' + Math.round(p.pct * 100) + '%</span>';
      else if (rating) metaLine = '<span class="book-stars-static" role="img" aria-label="Оценка ' + rating + ' из 5">' + '★'.repeat(rating) + '☆'.repeat(5 - rating) + '</span>';
      else if (st === 'done' && (q || !by[SH.tab])) metaLine = '<span class="done">Прочитано</span>';
      const bookmark = cloudMark(b.e) + coverBookmark(b.e.id);
      if (mode === 'list') {
        const bl = bookBlurb(b, p);
        const text = bl ? '<div class="br-text' + (bl.serif ? ' br-snip' : '') + '"><span class="br-label">' + bl.kind + ' · </span>' + esc(bl.text) + '</div>' : '';
        const hasPad = !padEmpty(notebookRecords[b.e.id]);
        const row = '<div class="book-row" data-id="' + esc(b.e.id) + '" data-book-name="' + esc(b.e.name) + '">' +
          shelfOpenButton(b.title) + '<div class="br-cover">' + (hasPad ? notebookCover() : '') + coverHtml(b.m, b.e.name, stickers(b.e.id) + bookmark) + more + '</div><div class="br-info">' +
          '<div class="br-title">' + esc(b.title) + '</div><div class="br-author">' + esc(b.author || ' ') + '</div>' +
          (metaLine ? '<div class="bc-meta">' + metaLine + '</div>' : '') + text + '</div></div>';
        if (!hasPad) return row;
        return '<div class="br-with-pad">' + row + '<button type="button" class="br-pad-action" data-open-pad="' + esc(b.e.id) + '" aria-label="Открыть блокнот к книге «' + esc(b.title) + '»">Блокнот <span aria-hidden="true">›</span></button></div>';
      }
      const cover = coverHtml(b.m, b.e.name, bookmark);
      return '<div class="book-card" data-id="' + esc(b.e.id) + '" data-book-name="' + esc(b.e.name) + '" title="' + esc(b.title + (b.author ? ' — ' + b.author : '')) + '">' +
        shelfOpenButton(b.title) + cover + more +
        '<div class="bc-title">' + esc(b.title) + '</div><div class="bc-author">' + esc(b.author || ' ') + '</div>' +
        '<div class="bc-meta">' + metaLine + '</div></div>';
    }).join('');
    if (heroMode) {
      alignHeroNotebooks(grid);
      if (document.fonts.status === 'loading') document.fonts.ready.then(() => alignHeroNotebooks(grid));
    }
    $('sh-folio').hidden = SH.pages < 2;
    $('sh-folio').innerHTML = SH.pages < 2 ? '' : folioHtml(SH.pages, SH.page);
  }
  function shelfTurn(d) {
    const n = Math.max(0, Math.min(SH.pages - 1, SH.page + d));
    if (n === SH.page) return false;
    SH.page = n; renderShelves(); return true;
  }

  // меню книги и меню полки
  let bookmarkMenuTrigger = null;
  function closeCtx() {
    bookmarkMenuTrigger?.setAttribute('aria-expanded', 'false');
    bookmarkMenuTrigger = null;
    $('ctx-menu').hidden = true;
    $('ctx-menu').innerHTML = '';
  }
  function openCtx(html, x, y) {
    closeCtx();
    const m = $('ctx-menu');
    m.innerHTML = html; m.hidden = false;
    const r = m.getBoundingClientRect();
    m.style.left = Math.max(8, Math.min(x, innerWidth - r.width - 8)) + 'px';
    m.style.top = Math.max(8, Math.min(y, innerHeight - r.height - 8)) + 'px';
  }
  function bookMenu(id, x, y) {
    const st = bookStatus(progress()[id]);
    let h = '';
    const remote=L.entries.find(e=>e.id===id && e.cloud && !e.offline);
    if(remote)h+='<button data-act="cloud-detail" data-book="'+esc(id)+'">Уточнить данные…</button>';
    if (st !== 'later') h += '<button data-act="later" data-book="' + esc(id) + '">Отложить</button>';
    if (st !== 'done') h += '<button data-act="done" data-book="' + esc(id) + '">Прочитано</button>';
    if (id === GUIDE_ID) h += '<button data-act="hideguide">Убрать с полки</button>';
    else h += '<button data-act="archive" data-book="' + esc(id) + '">В архив</button>';
    h += '<div class="cx-label">На полку</div>';
    for (const x2 of shelves()) h += '<button class="cx-check' + (x2.books.includes(id) ? ' on' : '') + '" data-act="toggle" data-shelf="' + esc(x2.id) + '" data-book="' + esc(id) + '">' + esc(x2.name) + '</button>';
    h += '<input class="cx-input" id="cx-new" data-book="' + esc(id) + '" placeholder="+ Новая полка" maxlength="40" spellcheck="false">';
    openCtx(h, x, y);
  }
  const quietBooks = (list) => new Set([].concat(...(list || shelves()).filter((x) => x.quiet).map((x) => x.books)));
  function shelfMenu(id, x, y) {
    const sh = shelves().find((s2) => s2.id === id);
    openCtx('<button class="cx-check cx-quiet' + (sh && sh.quiet ? ' on' : '') + '" data-act="quiet" data-shelf="' + esc(id) + '">Не показывать в «Читаю сейчас»<small>для книг, к которым возвращаетесь всю жизнь</small></button><div class="cx-sep"></div>' +
      '<button data-act="rename" data-shelf="' + esc(id) + '">Переименовать</button><button data-act="remove" data-shelf="' + esc(id) + '">Убрать полку</button>', x, y);
  }
  function newShelf(name, bookId) {
    name = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!name) return null;
    const list = shelves();
    let sh = list.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!sh) { sh = { id: newId('s'), name, books: [] }; list.push(sh); }
    if (bookId && !sh.books.includes(bookId)) sh.books.push(bookId);
    saveShelves(list);
    return sh;
  }
  function shelfAct(el) {
    const act = el.dataset.act, list = shelves();
    if(act==='cloud-detail'){
      closeCtx();
      const entry=L.entries.find(e=>e.id===el.dataset.book && e.cloud);
      if(entry && confirm('Для уточнения данных «Полка» скачает всю книгу «'+entry.name+'» ('+Math.ceil(entry.size/1024)+' КБ) и сохранит её для чтения без сети. Продолжить?'))
        readCloud(entry).catch(()=>toast('Не удалось скачать книгу. Проверьте подключение и обновите список.'));
      return;
    }
    if (act === 'open-bookmark') {
      const id = el.dataset.book, mark = bookmarksFor(id)[Number(el.dataset.index)];
      closeCtx();
      openShelfBookmark(id, mark);
      return;
    }
    if (act === 'archive') { archiveItem('book', el.dataset.book); return; }
    if (act === 'restore-archive') { restoreArchivedItem(el.dataset.archiveKind, el.dataset.archiveId); return; }
    if (act === 'delete-pad') { confirmPadDeletion(el.dataset.archiveId); return; }
    if (act === 'later' || act === 'done') setBookStatus(el.dataset.book, act);
    else if (act === 'toggle') {
      const sh = list.find((x) => x.id === el.dataset.shelf); if (!sh) return;
      const i = sh.books.indexOf(el.dataset.book);
      if (i >= 0) sh.books.splice(i, 1); else sh.books.push(el.dataset.book);
      saveShelves(list);
    } else if (act === 'quiet') {
      const sh = list.find((x) => x.id === el.dataset.shelf); if (!sh) return;
      if (sh.quiet) delete sh.quiet; else sh.quiet = true;
      saveShelves(list);
    } else if (act === 'rename') { SH.edit = el.dataset.shelf; }
    else if (act === 'hideguide') { closeCtx(); setGuide(false); toastAction('Книга о Полке убрана с полки', 'Вернуть', () => setGuide(true), 6000); return; }
    else if (act === 'remove') {
      const sh = list.find((x) => x.id === el.dataset.shelf); if (!sh) return;
      saveShelves(list.filter((x) => x !== sh));
      if (SH.tab === sh.id) SH.tab = null;
      toastAction('Полка «' + sh.name + '» убрана, книги остались', 'Вернуть', () => { const l = shelves(); l.push(sh); saveShelves(l); renderLibrary(); }, 6000);
    }
    closeCtx(); renderLibrary();
  }
  function setGuide(on) { LS.set('guideHidden', !on); L.lastScan = 0; scan(true); }
  function shelfInputDone(inp, ok) {
    const id = inp.dataset.shelf, name = inp.value.replace(/\s+/g, ' ').trim().slice(0, 40);
    SH.edit = null;
    if (ok && name) {
      if (id === 'new') { const sh = newShelf(name); if (sh) { SH.tab = sh.id; SH.page = 0; } }
      else { const list = shelves(), sh = list.find((x) => x.id === id); if (sh) { sh.name = name; saveShelves(list); } }
    }
    renderLibrary();
  }

  // ============================================================
  //                            Читалка
  // ============================================================
  const R = {
    book: null, entry: null, id: null,
    ch: 0, page: 0, pages: 1, off: 0,
    geo: null, nodes: null, domLen: 1, rendering: false, renderToken: 0,
    history: [], previewReturn: null, filePreview: false, notebookSelection: null, padCaret: null,
  };
  const flow = $('flow'), viewport = $('viewport'), stage = $('stage'), reader = $('reader');

  async function openEntry(e, at, { withPad = false, padAnchor = null, filePreview = false } = {}) {
    if (R.opening) return; // двойной клик не разбирает книгу дважды
    const opening = R.opening = Symbol();
    try { await openEntryInner(e, at, opening, withPad, padAnchor, filePreview); }
    finally {
      if (R.opening === opening) {
        document.body.style.cursor = '';
        R.opening = false;
      }
    }
  }
  async function openEntryInner(e, at, opening, withPad, padAnchor, filePreview) {
    const lib = $('library');
    document.body.style.cursor = 'progress';
    try {
      const bytes = await Src.read(e);
      if (R.opening !== opening) return;
      const book = BookParser.parse(e.name, bytes);
      if (!book.chapters.length) { for (const u of book.urls || []) URL.revokeObjectURL(u); throw new Error('В книге нет текста'); }
      if (R.book) closeBook(true);
      R.book = book; R.entry = e; R.id = e.id; R.history = [];
      R.filePreview = filePreview;
      reader.classList.toggle('file-preview', filePreview);
      if (!filePreview && !L.metas[e.id]) ensureMeta(e);
      const pos = filePreview ? null : progress()[e.id];
      lib.hidden = true; reader.hidden = false;
      syncReadingPower();
      document.title = (book.title || e.name) + ' — Полка';
      $('r-book-title').textContent = book.title || e.name;
      $('r-book-author').textContent = book.authors.join(', ');
      flow.lang = book.lang || 'ru';
      buildToc();
      soundWarm();
      // Новая отрисовка во время загрузки шрифта не должна отменять повторную запись в дневник.
      if (!filePreview && window.__migrateQuotes) window.__migrateQuotes().catch((err) => console.warn(err));
      const renderToken = R.renderToken;
      if (document.fonts && document.fonts.load) await document.fonts.load(S.size + 'px "' + S.font + '"').catch(() => {});
      if (R.book !== book || R.renderToken !== renderToken) return;
      if (at?.libraryReturn?.archivePreview) startLinkedPreview(at.libraryReturn);
      if (at && at.ch < book.chapters.length) {
        const resume = pos && pos.ch < book.chapters.length ? pos : { ch: 0, off: 0 };
        startLinkedPreview(at.libraryReturn || { ch: resume.ch, off: resume.off });
        if (!await renderChapter(at.ch, { off: at.off || 0, keepOff: true })) return;
      }
      else {
        const ch = pos && pos.ch < book.chapters.length ? pos.ch : 0;
        if (!await renderChapter(ch, pos ? { off: pos.off || 0, keepOff: true } : { page: 0 })) return;
      }
      if (withPad) {
        await openPad(padAnchor);
        if (R.book !== book || R.opening !== opening) return;
      }
      showUi(true);
      hideUiSoon();
    } catch (err) {
      if (R.opening !== opening) return;
      console.error(err);
      const msg = String((err && err.message) || err);
      // файл исчез, пока программа была открыта (удалили, переименовали, отключили флешку)
      toast('Не получилось открыть книгу: ' + (/ENOENT|no such file/i.test(msg) ? 'файл не найден — его переместили, переименовали или удалили' : msg.replace(/^Error invoking remote method '[^']*': (Error: )?/, '')));
    }
  }

  function closeBook(silent) {
    if (!silent && R.opening) {
      R.opening = false;
      document.body.style.cursor = '';
    }
    if (!R.book) return;
    const libraryScroll = R.previewReturn?.scrollTop;
    const filePreview = R.filePreview;
    if (filePreview) {
      const dialog = $('external-book');
      if (dialog.open) dialog.close();
      releaseExternalBook(R.entry.path);
    }
    if (typeof PADE !== 'undefined' && PADE) { PADE.save(); PADE = null; $('pad').hidden = true; reader.classList.remove('pad-on'); $('btn-pad').classList.remove('active'); }
    dropClones(); autoStop();
    savePos.flush();
    if (R.endShown) hideBookEnd(true);
    R.renderToken++; R.rendering = false;
    // из книги возвращаемся туда, где она теперь стоит: начатая — в «Читаю сейчас»
    if (!filePreview && !silent && libraryScroll == null && !shelves().some((x) => x.id === SH.tab)) {
      const qs = shelves().find((x) => x.quiet && x.books.includes(R.id)); // книга с «тихой» полки — обратно на неё
      if (qs) { SH.tab = qs.id; SH.page = 0; }
      else if (bookStatus(progress()[R.id]) === 'reading' && SH.tab !== 'reading') { SH.tab = 'reading'; SH.page = 0; }
    }
    for (const u of R.book.urls) URL.revokeObjectURL(u);
    R.book = null; R.nodes = null; R.noteCache = null;
    R.snipText = null; R.units = null; R.fxEl = null;
    resetBookSearch();
    $('toc-list').replaceChildren();
    $('toc-cover').replaceChildren();
    R.filePreview = false;
    if (filePreview) { R.entry = null; R.id = null; }
    reader.classList.remove('file-preview');
    syncReadingPower();
    flow.innerHTML = '';
    R.previewReturn = null;
    R.notebookSelection = null;
    R.padCaret = null;
    dropBackPill();
    if ($('pins')) $('pins').innerHTML = '';
    if (CSS.highlights) CSS.highlights.clear();
    if (!silent) {
      reader.hidden = true; $('library').hidden = false;
      document.title = 'Полка';
      closePanels();
      renderLibrary(true);
      if (libraryScroll != null) $('lib-main').scrollTop = libraryScroll;
      quietRescan(60000);
    }
  }

  // ---------- геометрия ----------
  function computeGeo() {
    // «Лист»: у страницы поля сверху и снизу, как в книге (снизу чуть больше)
    const sheet = S.focus === 'sheet';
    let insT = sheet ? 54 : 0, insB = sheet ? 58 : 0;
    const W = sheet ? reader.clientWidth : stage.clientWidth;
    let H = stage.clientHeight - insT - insB;
    if (sheet) {
      // высота — ровно под целое число строк, остаток поровну сверху и снизу (иначе внизу пусто на полстроки)
      const lh = S.size * S.lh, lines = Math.max(1, Math.floor(H / lh)), rem = H - lines * lh;
      insT += Math.floor(rem / 2); insB += Math.ceil(rem / 2) - 1;
      H = Math.ceil(lines * lh) + 1;
    }
    // у «Листа» поля стола по бокам шире, чтобы лист не уходил под кнопки панели
    const side = W < 700 ? 22 : sheet && W >= 900 ? 150 : 56;
    let cols = S.cols === 'auto' ? (W >= 1180 ? 2 : 1) : S.cols === 'scroll' ? 1 : +S.cols;
    if (W < 820 || S.focus === 'sheet') cols = 1;
    const gap = cols === 2 ? Math.round(Math.max(72, Math.min(120, W * 0.07))) : 60;
    const maxCol = S.width * Math.max(1, S.size / 20) ** 0.5;
    const colW = Math.floor(Math.min(maxCol, (W - side * 2 - gap * (cols - 1)) / cols));
    const vw = colW * cols + gap * (cols - 1);
    return { W, H, cols, gap, colW, vw, step: vw + gap, insT, insB };
  }

  const isScroll = () => S.cols === 'scroll';
  const HANG_PAD = 28;
  // прямоугольник колонки текста (в ленте у области прокрутки есть поля)
  function textRect() {
    const r = viewport.getBoundingClientRect();
    if (!isScroll()) return r;
    return { left: r.left + HANG_PAD, right: r.right - HANG_PAD, top: r.top, bottom: r.bottom, width: r.width - HANG_PAD * 2, height: r.height };
  }
  function applyGeo() {
    const g = R.geo = computeGeo();
    R.cpp = null;
    const sc = isScroll();
    reader.classList.toggle('scroll-mode', sc);
    // в ленте у прокрутки свои края — даём полям место для висячих кавычек
    const hp = sc ? HANG_PAD : 0;
    viewport.style.width = g.vw + hp * 2 + 'px';
    viewport.style.marginLeft = -Math.round(g.vw / 2) - hp + 'px';
    viewport.style.paddingLeft = viewport.style.paddingRight = hp ? hp + 'px' : '';
    // «Лист»: светлый лист под колонкой текста
    const sheetWidth = Math.min(g.W, g.vw + 2 * Math.round(Math.max(48, Math.min(84, g.vw * 0.11))));
    $('sheet').style.width = sheetWidth + 'px'; $('sheet').style.marginLeft = -Math.round(sheetWidth / 2) + 'px';
    reader.style.setProperty('--sheet-w', sheetWidth + 'px');
    reader.style.setProperty('--text-w', g.vw + 'px'); // строка состояния — по ширине текста
    viewport.style.top = g.insT ? g.insT + 'px' : ''; viewport.style.bottom = g.insB ? g.insB + 'px' : '';
    flow.style.width = g.vw + 'px';
    flow.style.height = sc ? '' : g.H + 'px';
    flow.style.columnWidth = sc ? '' : g.colW + 'px';
    flow.style.columnCount = sc ? '' : g.cols;
    flow.style.columnGap = sc ? '' : g.gap + 'px';
    if (sc) { flow.style.left = '0px'; flow.style.transform = ''; R.x = 0; }
    flow.style.setProperty('--page-h', g.H + 'px');
  }

  function countPages() {
    if (isScroll()) { R.pages = 1; R.page = 0; return; }
    const m = flow.querySelector('.end-marker');
    const fr = flow.getBoundingClientRect();
    const r = m.getBoundingClientRect();
    const col = Math.max(0, Math.floor((r.left - fr.left + 2) / (R.geo.colW + R.geo.gap)));
    // если маркер — первая строка новой колонки, а колонка пустая, не считаем её
    R.pages = Math.floor(col / R.geo.cols) + 1;
  }

  const pageOfX = (x) => Math.max(0, Math.floor((x + 2) / R.geo.step));

  // Страница в покое стоит через left на целых пикселях (без слоя видеокарты),
  // поэтому Windows рисует текст с ClearType. Слой нужен только на время анимации.
  function setPage(p, animate) {
    if (isScroll()) { R.page = 0; return; }
    const prevX = R.x || 0;
    const np = Math.max(0, Math.min(R.pages - 1, p));
    const fancy = animate && Math.round(np * R.geo.step) !== prevX && fancyFlip();
    // копия должна показать ещё старую страницу
    const flip = fancy ? flipStart(np > R.page ? 1 : -1) : null;
    R.page = np;
    const x = Math.round(R.page * R.geo.step);
    R.x = x;
    clearTimeout(R.animT);
    const settle = () => {
      flow.classList.remove('anim');
      flow.style.transform = '';
      flow.style.left = -x + 'px';
    };
    if (flip) {
      // «Поворот» и «Загиб»: старая страница уходит копией, под ней сразу новая
      settle();
      flip.play();
      return;
    }
    if (animate && x !== prevX) turnSound('slide', 0.44);
    if (animate && S.anim && x !== prevX) {
      flow.classList.remove('anim');
      flow.style.left = -prevX + 'px';
      flow.style.transform = 'translateX(0px)';
      void flow.offsetWidth;
      flow.classList.add('anim');
      flow.style.transform = 'translateX(' + (prevX - x) + 'px)';
      R.animT = setTimeout(settle, 440);
    } else settle();
  }

  // ---------- текстовые узлы и смещения ----------
  // Смещения считаются в «чистом» тексте, без мягких переносов (U+00AD),
  // поэтому сохранённые позиции, закладки и поиск не зависят от расстановки переносов.
  const SHY = /­/g;
  const logLen = (v) => v.indexOf('­') < 0 ? v.length : v.replace(SHY, '').length;
  function rawToLog(node, i) {
    const v = node.nodeValue;
    if (v.indexOf('­') < 0) return i;
    let c = 0; for (let k = 0; k < i && k < v.length; k++) if (v.charCodeAt(k) !== 173) c++;
    return c;
  }
  function logToRaw(node, j) {
    const v = node.nodeValue;
    if (v.indexOf('­') < 0) return Math.min(j, v.length);
    let c = 0;
    for (let k = 0; k < v.length; k++) { if (v.charCodeAt(k) === 173) continue; if (c === j) return k; c++; }
    return v.length;
  }

  function buildNodes() {
    const nodes = [], starts = [], lens = [];
    let total = 0;
    const tw = document.createTreeWalker(flow, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = tw.nextNode())) {
      const l = logLen(n.nodeValue);
      if (/\S/.test(n.nodeValue)) { nodes.push(n); starts.push(total); lens.push(l); }
      total += l;
    }
    R.nodes = { nodes, starts, lens };
    R.domLen = Math.max(1, total);
  }

  const range = document.createRange();
  function pageOfChar(node, i) {
    const len = node.nodeValue.length;
    i = Math.max(0, Math.min(len - 1, i));
    range.setStart(node, i); range.setEnd(node, i + 1);
    let r = range.getClientRects()[0];
    if (!r || (!r.width && !r.height)) r = range.getBoundingClientRect();
    if (!r || (!r.width && !r.height && !r.left)) return null;
    const fr = flow.getBoundingClientRect();
    return pageOfX(r.left - fr.left);
  }

  // первое смещение (в символах главы), попадающее на страницу p
  function offsetOfPage(p) {
    const { nodes, starts } = R.nodes;
    if (!nodes.length || p <= 0) return 0;
    let lo = 0, hi = nodes.length - 1, k = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const pg = pageOfChar(nodes[mid], nodes[mid].nodeValue.length - 1);
      if (pg !== null && pg >= p) { k = mid; hi = mid - 1; } else lo = mid + 1;
    }
    if (k < 0) return R.domLen;
    const node = nodes[k];
    let a = 0, b = node.nodeValue.length - 1, idx = b;
    while (a <= b) {
      const mid = (a + b) >> 1;
      const pg = pageOfChar(node, mid);
      if (pg !== null && pg >= p) { idx = mid; b = mid - 1; } else a = mid + 1;
    }
    // начало слова (мягкий перенос — часть слова)
    while (idx > 0 && /\S/.test(node.nodeValue[idx - 1]) && pageOfChar(node, idx - 1) >= p) idx--;
    return starts[k] + rawToLog(node, idx);
  }

  function nodeIndexAt(off) {
    const { starts } = R.nodes;
    let lo = 0, hi = starts.length - 1, k = 0;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (starts[mid] <= off) { k = mid; lo = mid + 1; } else hi = mid - 1; }
    return k;
  }

  function pageOfOffset(off) {
    const { nodes, starts } = R.nodes;
    if (!nodes.length) return 0;
    const k = nodeIndexAt(off);
    const node = nodes[k];
    const i = Math.min(logToRaw(node, Math.max(0, off - starts[k])), node.nodeValue.length - 1);
    let pg = pageOfChar(node, i);
    if (pg === null) pg = pageOfChar(node, 0);
    return pg || 0;
  }

  // ---------- лента (прокрутка сверху вниз) ----------
  function yOfChar(node, i) {
    const len = node.nodeValue.length;
    i = Math.max(0, Math.min(len - 1, i));
    range.setStart(node, i); range.setEnd(node, i + 1);
    let r = range.getClientRects()[0];
    if (!r || (!r.width && !r.height)) r = range.getBoundingClientRect();
    if (!r || (!r.width && !r.height && !r.top)) return null;
    return { top: r.top - flow.getBoundingClientRect().top, bottom: r.bottom - flow.getBoundingClientRect().top };
  }
  // первое смещение, чья строка видна ниже отметки y (в координатах ленты)
  function offsetAtY(y) {
    const { nodes, starts } = R.nodes;
    if (!nodes.length || y <= 0) return 0;
    let lo = 0, hi = nodes.length - 1, k = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const r = yOfChar(nodes[mid], nodes[mid].nodeValue.length - 1);
      if (r && r.bottom > y + 2) { k = mid; hi = mid - 1; } else lo = mid + 1;
    }
    if (k < 0) return R.domLen;
    const node = nodes[k];
    let a = 0, b = node.nodeValue.length - 1, idx = b;
    while (a <= b) {
      const mid = (a + b) >> 1;
      const r = yOfChar(node, mid);
      if (r && r.bottom > y + 2) { idx = mid; b = mid - 1; } else a = mid + 1;
    }
    while (idx > 0 && /\S/.test(node.nodeValue[idx - 1])) { const r = yOfChar(node, idx - 1); if (r && r.bottom > y + 2) idx--; else break; }
    return starts[k] + rawToLog(node, idx);
  }
  function yOfOffset(off) {
    const { nodes, starts } = R.nodes;
    if (!nodes.length) return 0;
    const k = nodeIndexAt(off);
    const r = yOfChar(nodes[k], Math.min(logToRaw(nodes[k], Math.max(0, off - starts[k])), nodes[k].nodeValue.length - 1));
    return r ? r.top : 0;
  }
  const elRect = (el) => el.getClientRects()[0] || el.getBoundingClientRect();
  // показать место по смещению — в любом режиме
  function showOffset(off) {
    if (isScroll()) viewport.scrollTop = off <= 0 ? 0 : Math.max(0, yOfOffset(off) - 6);
    else setPage(pageOfOffset(off), false);
  }
  function showElement(el) {
    if (isScroll()) viewport.scrollTop = Math.max(0, elRect(el).top - flow.getBoundingClientRect().top - 6);
    else setPage(pageOfX(elRect(el).left - flow.getBoundingClientRect().left), false);
  }
  function currentOffset() { return isScroll() ? offsetAtY(viewport.scrollTop) : offsetOfPage(R.page); }
  const atEnd = () => isScroll() ? viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - 4 : R.page >= R.pages - 1;
  const atStart = () => isScroll() ? viewport.scrollTop <= 2 : R.page <= 0;
  function elPassed(el) {
    if (isScroll()) return elRect(el).top - viewport.getBoundingClientRect().top <= 48;
    return pageOfX(elRect(el).left - flow.getBoundingClientRect().left) <= R.page;
  }

  function rangeAt(off, len) {
    const { nodes, starts, lens } = R.nodes;
    const k = nodeIndexAt(off);
    const r = document.createRange();
    r.setStart(nodes[k], logToRaw(nodes[k], Math.max(0, off - starts[k])));
    const end = off + len;
    const m = Math.max(k, nodeIndexAt(Math.max(off, end - 1)));
    r.setEnd(nodes[m], logToRaw(nodes[m], Math.min(lens[m], end - starts[m])));
    return r;
  }

  function textAt(off, n) {
    const { nodes, starts, lens } = R.nodes;
    let out = '';
    for (let i = 0; i < nodes.length && out.length < n; i++) {
      if (starts[i] + lens[i] <= off) continue;
      const from = logToRaw(nodes[i], Math.max(0, off - starts[i]));
      out += (out ? ' ' : '') + nodes[i].nodeValue.slice(from).replace(SHY, '');
    }
    return out.replace(/\s+/g, ' ').trim().slice(0, n);
  }

  // ---------- переносы слов (свои словари: в Windows-версии Chromium их нет) ----------
  const hyphCache = new Map();
  function hyphWord(w) {
    let h = hyphCache.get(w);
    if (h === undefined) {
      h = /[a-z]/i.test(w[0]) ? window.Hyph.en(w) : window.Hyph.ru(w);
      if (hyphCache.size < 200000) hyphCache.set(w, h);
    }
    return h;
  }
  function hyphenateHtml(html) {
    const d = document.implementation.createHTMLDocument('');
    const div = d.createElement('div');
    div.innerHTML = html;
    const tw = d.createTreeWalker(div, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = tw.nextNode())) {
      const p = n.parentNode;
      if (p && p.closest && p.closest('pre,code,h1,h2,h3,h4,h5,h6,.title,.subtitle,.btp-title')) continue;
      if (n.nodeValue.length < 5) continue;
      n.nodeValue = n.nodeValue.replace(/[A-Za-z]{5,}|[А-Яа-яЁё]{5,}/g, hyphWord);
    }
    return div.innerHTML;
  }

  // ---------- типографика ----------
  // Только замены «пробел → неразрывный пробел» (длина текста та же) и обёртки вокруг кавычек,
  // поэтому смещения цитат, закладок и места чтения не меняются.
  const T_SHORT = /(?<=^|[\s\u00a0(«„“"'—–-])([ВвКкСсУуОоИиАаЯя]|[Нн][аеои]|[Пп]о|[Зз]а|[Ии]з|[Оо]т|[Дд]о|[Оо]б|[Вв]о|[Сс]о|[Кк]о|[Дд]а|[Пп]ри|[Пп]ро|[Бб]ез|[Дд]ля|[Пп]од|[Нн]ад) (?=[^\s—–])/g;
  const T_PART = / (же|ж|ли|ль|бы|б)(?=$|[\s\u00a0.,:;!?…»“")])/g;
  const T_INIT = /(?<=(?:^|[\s\u00a0(«])[А-ЯЁA-Z]\.) (?=[А-ЯЁA-Z])/g;
  function typoText(v) {
    return v.replace(T_SHORT, '$1\u00a0').replace(T_PART, '\u00a0$1')
      .replace(/(?<=\S) (?=[—–](?:\s|$))/g, '\u00a0') // тире не начинает строку
      .replace(/^([—–]) /, '$1\u00a0')               // реплика: тире не остаётся одно в конце строки
      .replace(/(№|§) (?=\d)/g, '$1\u00a0')
      .replace(T_INIT, '\u00a0');
  }
  const OPENQ = /[«„“]/;
  function typoHtml(html) {
    const d = document.implementation.createHTMLDocument('');
    const div = d.createElement('div');
    div.innerHTML = html;
    const tw = d.createTreeWalker(div, NodeFilter.SHOW_TEXT);
    const quotes = [];
    let n;
    while ((n = tw.nextNode())) {
      const p = n.parentNode;
      if (p && p.closest && p.closest('pre,code')) continue;
      const v = n.nodeValue;
      if (v.length < 2 && !OPENQ.test(v)) continue;
      const t = typoText(v);
      if (t !== v) n.nodeValue = t;
      if (OPENQ.test(t) && !(p.closest && p.closest('h1,h2,h3,h4,h5,h6,.title,.subtitle,.btp-title,.epigraph,.poem,td,th'))) quotes.push(n);
    }
    // открывающие кавычки — в обёртку: если окажутся в начале строки, их вынесет за край
    for (const node of quotes) {
      const v = node.nodeValue;
      const frag = d.createDocumentFragment();
      let last = 0;
      v.replace(/[«„“]/g, (m, i) => {
        if (i > 0 && !/[\s\u00a0(—–-]/.test(v[i - 1])) return m;
        if (i > last) frag.appendChild(d.createTextNode(v.slice(last, i)));
        const sp = d.createElement('span'); sp.className = 'hq'; sp.textContent = m;
        frag.appendChild(sp);
        last = i + 1;
        return m;
      });
      if (!last) continue;
      if (last < v.length) frag.appendChild(d.createTextNode(v.slice(last)));
      node.parentNode.replaceChild(frag, node);
    }
    return div.innerHTML;
  }
  function chapterHtml(c) {
    if (!S.typo) return c.html;
    if (!c.typo) { try { c.typo = typoHtml(c.html); } catch (e) { console.warn(e); c.typo = c.html; } }
    return c.typo;
  }
  // висячая пунктуация: кавычка в начале строки уходит на поля (Chromium сам этого не умеет)
  function applyHang() {
    const qs = flow.getElementsByClassName('hq');
    if (!qs.length) return;
    for (const q of Array.from(flow.querySelectorAll('.hq.hang'))) { q.classList.remove('hang'); q.style.marginLeft = ''; }
    if (!S.typo) return;
    const step = isScroll() ? 0 : R.geo.colW + R.geo.gap;
    const colStart = (x) => step ? Math.round(x / step) * step : 0;
    const fl = flow.getBoundingClientRect().left;
    const hits = [];
    for (const q of qs) {
      const r = q.getClientRects()[0];
      if (!r || !r.width) continue;
      const x = r.left - fl;
      if (Math.abs(x - colStart(x)) < 1.5) hits.push([q, r.width, colStart(x)]);
    }
    if (!hits.length) return;
    for (const [q, w] of hits) { q.classList.add('hang'); q.style.marginLeft = -w + 'px'; }
    // после переноса строк кавычка могла уехать с начала строки — тогда возвращаем как было
    const fl2 = flow.getBoundingClientRect().left;
    for (const [q, w, cs] of hits) {
      const r = q.getClientRects()[0];
      if (!r || Math.abs(r.left - fl2 - (cs - w)) > 1.5) { q.classList.remove('hang'); q.style.marginLeft = ''; }
    }
  }

  // ---------- рендер главы ----------
  async function renderChapter(ch, target, flip) {
    if (!R.book) return false;
    if (!(ch >= 0 && ch < R.book.chapters.length)) { ch = 0; target = { page: 0 }; }
    savePos.flush();
    const token = ++R.renderToken;
    R.rendering = true;
    try { return await renderChapterInner(ch, target, token, flip) && R.renderToken === token; }
    finally { if (R.renderToken === token) R.rendering = false; }
  }
  async function renderChapterInner(ch, target, token, flip) {
    if (R.endShown) hideBookEnd(true);
    if (!flip) dropClones();
    R.ch = ch;
    const c = R.book.chapters[ch];
    flow.classList.remove('anim');
    clearTimeout(R.animT); flow.style.transform = ''; flow.style.left = '0px'; R.x = 0;
    applyGeo();
    if (window.Hyph && !c.hyph) { try { c.html = hyphenateHtml(c.html); } catch (e) { console.warn(e); } c.hyph = true; }
    flow.innerHTML = chapterHtml(c) + '<span class="end-marker"></span>';
    R.units = null; R.fxEl = null;
    const imgs = Array.from(flow.querySelectorAll('img'));
    if (imgs.length) await Promise.race([Promise.all(imgs.map((i) => i.decode().catch(() => {}))), sleep(1500)]);
    if (R.renderToken !== token) return false;
    applyHang();
    countPages();
    buildNodes();
    updateChapterNext();
    if (isScroll()) {
      viewport.scrollTop = 0;
      if (target === 'last') viewport.scrollTop = viewport.scrollHeight;
      else if (target && target.anchor) { const el = document.getElementById(target.anchor); if (el && flow.contains(el)) showElement(el); }
      else if (target && target.off) showOffset(target.off);
    } else {
      let p = 0;
      if (target === 'last') p = R.pages - 1;
      else if (target && target.anchor) {
        const el = document.getElementById(target.anchor);
        if (el && flow.contains(el)) p = pageOfX(elRect(el).left - flow.getBoundingClientRect().left);
      } else if (target && target.off) p = pageOfOffset(target.off);
      else if (target && target.page) p = target.page;
      setPage(p, false);
    }
    void flow.offsetWidth;
    flow.classList.add('fade');
    R.rendering = false;
    afterMove(target && target.off != null && target.keepOff ? target.off : null);
    return true;
  }

  async function relayout() {
    if (!R.book || R.rendering) return;
    dropClones();
    const off = R.off, token = R.renderToken;
    applyGeo();
    updateChapterNext();
    await sleep(0);
    if (!R.book || R.renderToken !== token || R.rendering || !R.nodes) return; // пока ждали, могла начаться отрисовка другой главы — она сама всё разложит
    applyHang();
    countPages();
    showOffset(off);
    if (R.endShown) positionBookEnd($('book-end'));
    else afterMove(off);
  }

  function afterMove(keepOff) {
    hideSelBar();
    R.off = keepOff != null ? keepOff : currentOffset();
    updateStatus();
    savePos();
    updateBookmarkFlag();
    if (window.__paintQuotes) window.__paintQuotes();
    if (R.notebookSelection) paintNotebookSelection();
    if (fxOn()) fxPick();
    flipPrepare();
    autoSchedule();
  }

  function currentPct() {
    const b = R.book;
    if (R.ch === b.chapters.length - 1 && atEnd()) return 1;
    const c = b.chapters[R.ch];
    return Math.min(1, (b.offsets[R.ch] + c.len * (R.off / R.domLen)) / b.totalLen);
  }

  function chapterTitle() {
    const b = R.book;
    let best = null;
    for (const t of b.toc) { if (t.ch < R.ch || (t.ch === R.ch && !t.anchor)) best = t; else if (t.ch === R.ch && t.anchor) { const el = document.getElementById(t.anchor); if (el && flow.contains(el) && elPassed(el)) best = t; } }
    return best;
  }

  const chapterNumber = (title) => title?.match(/^(?:(?:глава|гл\.?|chapter)\s+)?(\d+)(?=[\s.:—–-]|$)/iu)?.[1];

  function updateStatus() {
    const pct = currentPct();
    const cs = R.book.chapters, cur = cs[R.ch];
    let left, partPages;
    if (isScroll()) {
      const h = Math.max(1, viewport.clientHeight);
      partPages = Math.max(1, Math.round(viewport.scrollHeight / h));
      left = Math.ceil(Math.max(0, viewport.scrollHeight - viewport.scrollTop - h - 4) / h);
    } else { partPages = R.pages; left = R.pages - R.page - 1; }
    for (let i = R.ch + 1; i < cs.length && cs[i].src === cur.src; i++) left += Math.max(1, Math.round(cs[i].len / (cur.len / partPages)));
    const pagesText = left > 0 ? 'ещё ' + left + ' ' + plural(left, 'страница', 'страницы', 'страниц') + ' в главе' : (R.ch < cs.length - 1 ? 'последняя страница главы' : 'конец книги');
    // страниц до конца книги — по тому, сколько текста помещается на страницу
    if (partPages >= 3 && cur.len > 2000) R.cpp = cur.len / partPages;
    const g = R.geo || computeGeo();
    const cpp = R.cpp || Math.max(200, (g.colW / (S.size * 0.52)) * ((isScroll() ? viewport.clientHeight : g.H) / (S.size * S.lh)) * (isScroll() ? 1 : g.cols));
    const restChars = Math.max(0, R.book.totalLen - (R.book.offsets[R.ch] + cur.len * (R.off / R.domLen)));
    const bookLeft = pct >= 1 ? 0 : Math.max(left, Math.round(restChars / cpp));
    const t = chapterTitle();
    R.tocCurrent = t;
    let title = t ? t.title : (cur.title || '');
    if (title === R.book.title) title = '';
    // показывается только вместе с панелью (движение мыши к краю или клик по центру)
    const headText = title || R.book.title || '', newHead = $('sheet-head').textContent !== headText;
    $('sheet-head').textContent = headText;
    // низ листа: полоска главы и сколько осталось; ярче сразу после листания, потом почти исчезает
    if (S.focus === 'sheet') {
      let before = isScroll() ? Math.floor(viewport.scrollTop / Math.max(1, viewport.clientHeight)) : R.page;
      for (let i = R.ch - 1; i >= 0 && cs[i].src === cur.src; i--) before += Math.max(1, Math.round(cs[i].len / (cur.len / partPages)));
      $('sf-fill').style.width = ((before + 1) / (before + 1 + left) * 100).toFixed(1) + '%';
      $('sf-text').textContent = pagesText;
      // верх и низ листа: ярче сразу после листания (название новой главы — подольше), потом почти исчезают
      const sf = $('sheet-foot'), sh = $('sheet-head');
      sf.classList.add('lit'); clearTimeout(R.sfT); R.sfT = setTimeout(() => sf.classList.remove('lit'), 1600);
      sh.classList.add('lit'); clearTimeout(R.shT); R.shT = setTimeout(() => sh.classList.remove('lit'), newHead ? 3200 : 1600);
    }
    const number = chapterNumber(title);
    const status = left > 0 ? 'ещё ' + left + ' стр.' + (number ? '' : ' в главе') : pagesText;
    $('r-left').textContent = number && status !== 'конец книги' ? 'Глава ' + number + ' · ' + status : status.charAt(0).toUpperCase() + status.slice(1);
    $('r-right').textContent = (bookLeft > 0 ? bookLeft + ' стр. до конца книги · ' : '') + Math.floor(pct * 100) + '%';
    $('r-progress-fill').style.width = (pct * 100).toFixed(2) + '%';
  }

  // две-три строки с того места, где остановились (для карточки на главной)
  function snippetHere() {
    try {
      if (!R.book) return '';
      if (!R.snipText || R.snipText.ch !== R.ch || R.snipText.book !== R.book) {
        // заголовки глав пропускаем, между абзацами — пробел (иначе «IV» слипается с текстом)
        const html = R.book.chapters[R.ch].html.replace(/<(h[1-6])[\s>][\s\S]*?<\/\1>/gi, (m) => ' '.repeat(plainText(m).length)).replace(/<\/(p|div|li|blockquote)>|<br\s*\/?>/gi, (m) => m + ' ');
        R.snipText = { ch: R.ch, book: R.book, text: plainText(html).replace(/\u00ad/g, '') };
      }
      const t = R.snipText.text;
      let i = Math.max(0, Math.min(t.length, R.off || 0));
      if (i > 0 && /\S/.test(t[i - 1])) { const sp = t.slice(i).search(/\s/); i = sp < 0 ? i : i + sp + 1; }
      const raw = t.slice(i, i + 600).replace(/\s+/g, ' ').trim();
      let s = raw.slice(0, 260);
      if (s.length < 40) return '';
      if (raw.length > 260) s = s.replace(/\s+\S*$/, '') + '…';
      return (i > 0 ? '…' : '') + s;
    } catch (e) { return ''; }
  }
  const savePos = (() => {
    let t = null;
    const write = () => {
      t = null;
      if (!R.book || R.rendering || R.previewReturn || R.filePreview) return;
      const all = progress();
      const was = all[R.id] || {}, pct = R.endShown ? 1 : currentPct();
      // «прочитано» держится, пока книгу не начали заново
      all[R.id] = { ch: R.ch, off: R.off, pct, t: Date.now() };
      if (R.endShown || (was.done && pct >= 0.9)) all[R.id].done = was.done || Date.now();
      const sn = snippetHere();
      if (sn) { all[R.id].snip = sn; const tc = R.book.toc.filter((x) => x.ch <= R.ch).pop(); if (tc && tc.title) all[R.id].chap = String(tc.title).slice(0, 80); }
      else if (was.snip) { all[R.id].snip = was.snip; if (was.chap) all[R.id].chap = was.chap; }
      LS.set('progress', all);
      if (window.__saveStateSoon) window.__saveStateSoon();
    };
    const fn = () => { if (t) clearTimeout(t); t = setTimeout(write, 400); };
    fn.flush = () => { if (t) { clearTimeout(t); write(); } };
    return fn;
  })();
  window.addEventListener('beforeunload', () => savePos.flush());
  // программа закрывается/скрывается — сразу записать место чтения
  window.addEventListener('pagehide', () => { savePos.flush(); if (window.__saveStateNow) window.__saveStateNow(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) { savePos.flush(); if (window.__saveStateNow) window.__saveStateNow(); } });

  // ---------- листание ----------
  async function turnChapter(ch, target, dir) {
    const flip = dir && fancyFlip() ? flipStart(dir) : null;
    let rendered = false;
    try {
      rendered = await renderChapter(ch, target, flip);
      if (rendered && dir) {
        if (flip) flip.play(); else turnSound('slide', 0.44);
      }
    } finally {
      if (flip && !rendered) flip.stop();
    }
  }
  function scrollStep(dir, amount) {
    const h = viewport.clientHeight;
    viewport.scrollBy({ top: dir * (amount || Math.round(h * 0.88)), behavior: S.anim ? 'smooth' : 'auto' });
  }
  async function next(amount) {
    if (!R.book || R.rendering || !R.nodes) return;
    readingResumed();
    if (isScroll()) {
      if (!atEnd()) { scrollStep(1, amount); return; }
      if (R.ch < R.book.chapters.length - 1) { await turnChapter(R.ch + 1, { page: 0 }); return; }
      showBookEnd(); return;
    }
    if (R.endShown) return;
    if (R.page < R.pages - 1) { setPage(R.page + 1, true); afterMove(); return; }
    if (R.ch < R.book.chapters.length - 1) { await turnChapter(R.ch + 1, { page: 0 }, 1); return; }
    showBookEnd(true);
  }
  async function prev(amount) {
    if (!R.book || R.rendering || !R.nodes) return;
    readingResumed();
    if (R.endShown) { hideBookEnd(); return; }
    if (isScroll()) {
      if (!atStart()) { scrollStep(-1, amount); return; }
      if (R.ch > 0) await turnChapter(R.ch - 1, 'last');
      return;
    }
    if (R.page > 0) { setPage(R.page - 1, true); afterMove(); return; }
    if (R.ch > 0) await turnChapter(R.ch - 1, 'last', -1);
  }
  async function goTo(ch, target, remember) {
    if (!R.book) return false;
    if (!R.nodes || R.rendering) return renderChapter(ch, target || { page: 0 });
    if (remember) pushHistory();
    if (ch === R.ch && target && target.anchor) {
      const el = document.getElementById(target.anchor);
      if (el && flow.contains(el)) { showElement(el); afterMove(); return true; }
    }
    if (ch === R.ch && target && target.off != null) { showOffset(target.off); afterMove(target.keepOff ? target.off : null); return true; }
    if (ch === R.ch && target && target.page === 0 && isScroll()) { viewport.scrollTop = 0; afterMove(); return true; }
    return renderChapter(ch, target || { page: 0 });
  }

  // кнопка в конце главы (только в ленте)
  function updateChapterNext() {
    const el = $('chapter-next');
    if (!isScroll() || !R.book) { el.hidden = true; return; }
    const cs = R.book.chapters, nxt = cs[R.ch + 1];
    el.hidden = false;
    if (!nxt) { el.innerHTML = '<div class="cn-end">Конец книги</div>'; return; }
    const cont = nxt.src === cs[R.ch].src;
    el.innerHTML = '<button class="cn-btn" id="cn-btn">' + (cont ? '<span class="cn-title">Читать дальше</span>'
      : '<span class="cn-label">Следующая глава</span><span class="cn-title">' + esc(nxt.title || 'Без названия') + '</span>') +
      '<svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg></button>';
    $('cn-btn').onclick = () => next();
  }
  // при автопрокрутке пересчёт места и подсветки — не чаще раза в секунду (иначе каждый шаг — рывок)
  let scrollMoveT = 0;
  const scrollMove = debounce(() => { if (R.book && isScroll() && !R.rendering) { scrollMoveT = Date.now(); afterMove(); } }, 120);
  viewport.addEventListener('scroll', () => {
    if (AUTO.raf) { if (Date.now() - scrollMoveT > 1000 && R.book && !R.rendering) { scrollMoveT = Date.now(); afterMove(); } return; }
    scrollMove();
  });

  // ---------- листание как в книге: «Поворот» и «Загиб» ----------
  // Вне экрана всегда лежат две уже свёрстанные копии главы. При листании копия показывает старую
  // страницу поверх новой и уходит: поворачивается вокруг корешка или загибается от угла.
  // Копии готовы заранее, поэтому анимация есть при каждом листании, даже очень быстром.
  const FLIP = { slots: null, key: '', cur: null, last: 0, idle: 0, cast: null, cv: null };
  // на сверхдлинной главе копии слишком дороги — там листаем сдвигом
  const fancyFlip = () => (S.flip === 'turn' || S.flip === 'curl') && !isScroll() && !!R.geo && !!R.book && R.domLen < 250000;
  const cloneKey = () => R.geo ? [R.id, R.ch, R.geo.W, R.geo.H, R.geo.colW, R.geo.cols, R.geo.gap, R.pages, S.size, S.font, S.lh, S.width, S.typo, S.justify, S.hyph, S.focus === 'sheet'].join('|') : '';
  function pageRegion() {
    const sr = stage.getBoundingClientRect();
    if (S.focus === 'sheet') { const r = $('sheet').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, spread: false, sheet: true }; }
    const vr = viewport.getBoundingClientRect();
    const spread = R.geo.cols === 2;
    const pad = Math.round(Math.min(spread ? R.geo.gap / 2 : 44, (sr.width - vr.width) / 2));
    return { x: vr.left - pad, y: sr.top, w: vr.width + 2 * pad, h: sr.height, spread };
  }
  const paperColor = () => getComputedStyle(stage).getPropertyValue('--bg').trim() || getComputedStyle(document.body).backgroundColor;
  function makeSlot(parent = reader) {
    const slot = document.createElement('div');
    slot.className = 'flip-slot';
    slot.innerHTML = '<div class="fs-front"><div class="fs-sheet"><div class="sheet-head"></div><div class="sheet-foot"></div></div><div class="fs-vp"></div><div class="fs-shade"></div></div><div class="fs-back"><div class="fs-bshade"></div></div>';
    parent.appendChild(slot);
    return slot;
  }
  function flipPrepare() {
    if (!fancyFlip() || FLIP.key === cloneKey()) return;
    cancelFlipPreparation();
    FLIP.idle = window.requestIdleCallback ? requestIdleCallback(buildClones, { timeout: 500 }) : setTimeout(buildClones, 200);
  }
  function buildClones() {
    if (!fancyFlip() || FLIP.cur || R.rendering) return;
    const key = cloneKey();
    if (FLIP.key === key) return;
    if (!FLIP.slots) {
      FLIP.slots = [makeSlot(), makeSlot()];
      FLIP.cast = document.createElement('div'); FLIP.cast.className = 'flip-cast'; reader.appendChild(FLIP.cast);
      FLIP.cv = document.createElement('canvas'); FLIP.cv.className = 'flip-cv'; reader.appendChild(FLIP.cv);
    }
    for (const slot of FLIP.slots) {
      const f = flow.cloneNode(true);
      f.removeAttribute('id'); f.classList.remove('anim', 'fx-para');
      for (const e of f.querySelectorAll('[id]')) e.removeAttribute('id');
      for (const e of f.querySelectorAll('.fx-cur')) e.classList.remove('fx-cur');
      f.style.transform = '';
      const vp = slot.querySelector('.fs-vp');
      vp.style.width = R.geo.vw + 'px'; vp.style.height = R.geo.H + 'px';
      vp.replaceChildren(f);
    }
    FLIP.key = key;
  }
  function finishFlip() { if (FLIP.cur) FLIP.cur.stop(); }
  // убрать копии (перед сменой вёрстки), чтобы браузер не пересчитывал их вместе с главой
  function cancelFlipPreparation() {
    if (window.cancelIdleCallback) cancelIdleCallback(FLIP.idle);
    else clearTimeout(FLIP.idle);
    FLIP.idle = 0;
  }
  function dropClones() {
    finishFlip();
    cancelFlipPreparation();
    if (FLIP.cv && FLIP.cv.width) FLIP.cv.width = 0;
    if (FLIP.slots) for (const s of FLIP.slots) s.querySelector('.fs-vp').replaceChildren();
    FLIP.key = '';
  }
  function hideSlots() {
    if (!FLIP.slots) return;
    for (const s of FLIP.slots) {
      s.classList.remove('on'); s.style.transform = ''; s.style.opacity = '';
      const fr = s.firstChild; fr.style.clipPath = ''; fr.style.boxShadow = '';
    }
    FLIP.cast.style.display = 'none'; FLIP.cv.style.display = 'none';
  }
  // накрыть экран старой страницей; play() — увести её
  function flipStart(dir) {
    finishFlip();
    if (!fancyFlip() || anyPanel() || R.rendering) return null;
    // копии ещё не готовы (только что сменилась глава) — делаем сразу
    if (FLIP.key !== cloneKey() && R.domLen < 30000) buildClones();
    if (!FLIP.slots || FLIP.key !== cloneKey()) return null;
    const reg = pageRegion(), vr = viewport.getBoundingClientRect();
    const paper = paperColor();
    const half = reg.spread ? reg.w / 2 : reg.w;
    const lx = reg.spread ? (dir > 0 ? reg.x + half : reg.x) : reg.x;
    const [leaf, stat] = FLIP.slots;
    const page = R.page;
    const place = (slot, x, w) => {
      slot.style.left = x + 'px'; slot.style.top = reg.y + 'px'; slot.style.width = w + 'px'; slot.style.height = reg.h + 'px';
      slot.style.transform = ''; slot.style.opacity = '';
      const fr = slot.firstChild;
      fr.style.background = paper;
      fr.style.clipPath = '';
      fr.style.boxShadow = reg.sheet ? '0 0 0 1px var(--sheet-edge), 0 8px 30px var(--sheet-shadow)' : '';
      slot.lastChild.style.background = paper;
      const vp = fr.querySelector('.fs-vp');
      vp.style.left = (vr.left - x) + 'px'; vp.style.top = (vr.top - reg.y) + 'px';
      vp.firstChild.style.left = -Math.round(page * R.geo.step) + 'px';
      const sh = fr.querySelector('.fs-sheet');
      sh.hidden = !reg.sheet;
      if (reg.sheet) { sh.style.left = (reg.x - x) + 'px'; sh.style.width = reg.w + 'px'; sh.firstChild.textContent = $('sheet-head').textContent; sh.lastChild.innerHTML = $('sheet-foot').innerHTML; }
      fr.querySelector('.fs-shade').style.opacity = 0;
      slot.classList.add('on');
    };
    place(leaf, lx, half);
    if (reg.spread) place(stat, dir > 0 ? reg.x : reg.x + half, half);
    // быстрое листание подряд — анимация короче
    const now = Date.now(), quick = now - FLIP.last < 700;
    FLIP.last = now;
    let anims = [], raf = 0, curl = null, stopped = false;
    const ctl = {
      stop() {
        if (stopped) return; stopped = true;
        cancelAnimationFrame(raf); anims.forEach((a) => a.cancel());
        if (FLIP.cur === ctl) FLIP.cur = null;
        hideSlots();
        flipPrepare();
      },
      play() {
        if (stopped) return;
        const k = quick ? 0.62 : 1;
        turnSound(S.flip === 'curl' ? 'curl' : 'turn', (S.flip === 'curl' ? 760 : 660) * k / 1000);
        if (S.flip === 'curl') curl = playCurl(leaf, reg, lx, half, dir, paper, 760 * k, (id) => { raf = id; }, () => ctl.stop(), FLIP.cv, stat);
        else anims = playTurn(leaf, reg, lx, half, dir, 660 * k, () => ctl.stop());
      },
      // для автотестов: остановить на доле анимации
      seek(f) {
        if (f >= 1) { ctl.stop(); return; }
        if (curl) { cancelAnimationFrame(raf); curl(f); }
        anims.forEach((a) => { a.pause(); a.currentTime = f * a.effect.getComputedTiming().duration; });
      },
    };
    FLIP.cur = ctl;
    return ctl;
  }
  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

  // «Поворот»: лист поворачивается вокруг корешка (на развороте — правая страница ложится на левую)
  function playTurn(leaf, reg, lx, half, dir, T, done) {
    const fr = leaf.firstChild, shade = fr.querySelector('.fs-shade'), bshade = leaf.querySelector('.fs-bshade');
    leaf.style.transformOrigin = (dir > 0 ? 'left' : 'right') + ' center';
    shade.style.background = 'linear-gradient(' + (dir > 0 ? 'to right' : 'to left') + ', rgba(0,0,0,0) 0%, rgba(0,0,0,.08) 55%, rgba(0,0,0,.28) 100%)';
    bshade.style.background = 'linear-gradient(' + (dir > 0 ? 'to left' : 'to right') + ', rgba(0,0,0,.18) 0%, rgba(0,0,0,.04) 30%, rgba(0,0,0,0) 100%)';
    const cast = FLIP.cast;
    cast.style.cssText = 'display:block;left:' + lx + 'px;top:' + reg.y + 'px;width:' + half + 'px;height:' + reg.h + 'px;background:linear-gradient(' + (dir > 0 ? 'to right' : 'to left') + ', rgba(0,0,0,.22), rgba(0,0,0,0) 70%)';
    const E = 'cubic-bezier(.42,.0,.3,1)', end = dir > 0 ? -180 : 180, P = 'perspective(2400px) ';
    const keys = reg.spread
      ? [{ transform: P + 'rotateY(0deg)' }, { transform: P + 'rotateY(' + end / 2 + 'deg) translateZ(14px)', offset: 0.5 }, { transform: P + 'rotateY(' + end + 'deg)' }]
      : [{ transform: P + 'rotateY(0deg)', opacity: 1 }, { transform: P + 'rotateY(' + end * 0.5 + 'deg) translateZ(14px)', opacity: 1, offset: 0.5 }, { transform: P + 'rotateY(' + end * 0.62 + 'deg)', opacity: 0 }];
    const a1 = leaf.animate(keys, { duration: T, easing: E, fill: 'forwards' });
    const a2 = shade.animate([{ opacity: 0 }, { opacity: 1, offset: 0.5 }, { opacity: 1 }], { duration: T, easing: E, fill: 'forwards' });
    const a3 = cast.animate([{ opacity: 1 }, { opacity: 0.7, offset: 0.4 }, { opacity: 0 }], { duration: T, easing: E, fill: 'forwards' });
    const stat = FLIP.slots[1];
    // оборот листа и неподвижная половина в конце «проявляются» в настоящую страницу
    const fade = [{ opacity: 1 }, { opacity: 1, offset: 0.86 }, { opacity: 0 }];
    const a4 = (reg.spread ? stat : leaf.lastChild).animate(fade, { duration: T + 90, fill: 'forwards' });
    const a5 = reg.spread ? leaf.lastChild.animate(fade, { duration: T + 90, fill: 'forwards' }) : null;
    a4.onfinish = done;
    return [a1, a2, a3, a4, a5].filter(Boolean);
  }

  // «Загиб»: страница загибается от нижнего угла, как в настоящей книге
  function playCurl(leaf, reg, lx, half, dir, paper, T, setRaf, done, cv, stat) {
    const dpr = window.devicePixelRatio || 1, P = (v) => v * dpr;
    cv.width = Math.round(window.innerWidth * dpr); cv.height = Math.round(window.innerHeight * dpr);
    cv.style.display = 'block'; cv.style.opacity = 1;
    const ctx = cv.getContext('2d');
    const fr = leaf.firstChild;
    const L = { x: lx, y: reg.y, w: half, h: reg.h };
    const C = dir > 0 ? { x: L.x + L.w, y: L.y + L.h } : { x: L.x, y: L.y + L.h };
    const D = dir > 0 ? { x: L.x - L.w, y: L.y + L.h } : { x: L.x + 2 * L.w, y: L.y + L.h };
    const rect = [{ x: L.x, y: L.y }, { x: L.x + L.w, y: L.y }, { x: L.x + L.w, y: L.y + L.h }, { x: L.x, y: L.y + L.h }];
    const clip = (poly, f) => { // часть многоугольника, где f >= 0
      const out = [];
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i], b = poly[(i + 1) % poly.length], fa = f(a), fb = f(b);
        if (fa >= 0) out.push(a);
        if ((fa >= 0) !== (fb >= 0)) { const t = fa / (fa - fb); out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }); }
      }
      return out;
    };
    const path = (poly) => { ctx.beginPath(); poly.forEach((p, i) => (i ? ctx.lineTo(P(p.x), P(p.y)) : ctx.moveTo(P(p.x), P(p.y)))); ctx.closePath(); };
    const draw = (t) => {
      const e = Math.max(0.002, ease(t));
      const Pt = { x: C.x + (D.x - C.x) * e, y: C.y + (D.y - C.y) * e - L.h * 0.22 * Math.sin(Math.PI * e) };
      const M = { x: (C.x + Pt.x) / 2, y: (C.y + Pt.y) / 2 };
      let nx = Pt.x - C.x, ny = Pt.y - C.y; const nl = Math.hypot(nx, ny) || 1; nx /= nl; ny /= nl;
      const f = (p) => (p.x - M.x) * nx + (p.y - M.y) * ny; // < 0 — сторона угла (загибается)
      const refl = (p) => { const d = 2 * f(p); return { x: p.x - d * nx, y: p.y - d * ny }; };
      const op = t > 0.88 ? Math.max(0, 1 - (t - 0.88) / 0.12) : 1;
      // ещё не загнутая часть — копия страницы, обрезанная по линии сгиба
      const flat = clip(rect, f);
      fr.style.clipPath = flat.length > 2 ? 'polygon(' + flat.map((p) => (p.x - L.x).toFixed(1) + 'px ' + (p.y - L.y).toFixed(1) + 'px').join(',') + ')' : 'inset(50%)';
      leaf.style.opacity = op; if (reg.spread) stat.style.opacity = op;
      cv.style.opacity = op;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, cv.width, cv.height);
      // тень от сгиба на открывшейся странице
      const open = clip(rect, (p) => -f(p));
      if (open.length > 2) {
        ctx.save(); path(open); ctx.clip();
        const gr = ctx.createLinearGradient(P(M.x), P(M.y), P(M.x - nx * 46), P(M.y - ny * 46));
        gr.addColorStop(0, 'rgba(0,0,0,.20)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = gr; ctx.fillRect(0, 0, cv.width, cv.height); ctx.restore();
      }
      // загнутый лист: изнанка бумаги с тенью
      const flap = open.map(refl);
      if (flap.length > 2) {
        ctx.save();
        ctx.shadowColor = 'rgba(0,0,0,.28)'; ctx.shadowBlur = P(18); ctx.shadowOffsetX = -nx * P(4); ctx.shadowOffsetY = -ny * P(4);
        path(flap); ctx.fillStyle = paper; ctx.fill();
        ctx.restore();
        ctx.save(); path(flap); ctx.clip();
        const gr = ctx.createLinearGradient(P(M.x), P(M.y), P(M.x + nx * 120), P(M.y + ny * 120));
        gr.addColorStop(0, 'rgba(0,0,0,.16)'); gr.addColorStop(0.18, 'rgba(255,255,255,.10)'); gr.addColorStop(1, 'rgba(0,0,0,.05)');
        ctx.fillStyle = gr; ctx.fillRect(0, 0, cv.width, cv.height);
        ctx.restore();
      }
    };
    const t0 = performance.now();
    const frame = (now) => {
      const t = Math.min(1, (now - t0) / T);
      draw(t);
      if (t < 1) setRaf(requestAnimationFrame(frame)); else done();
    };
    draw(0);
    setRaf(requestAnimationFrame(frame));
    return draw;
  }

  // ---------- звук листания ----------
  // «Плавное скольжение» — одна запись в исходном темпе для всех анимаций.
  const SND = { ctx: null, bufs: null, loading: null };
  function soundWarm() {
    if (SND.ctx || !window.POLKA_SOUNDS || S.sound === 'off') return;
    try {
      const C = window.AudioContext || window.webkitAudioContext; if (!C) return;
      SND.ctx = new C();
      SND.loading = Promise.all(window.POLKA_SOUNDS.map((b64) => {
        const bin = atob(b64), u = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
        return SND.ctx.decodeAudioData(u.buffer);
      })).then((b) => { SND.bufs = b; }).catch(() => { SND.bufs = []; });
    } catch (e) { /* без звука */ }
  }
  // один и тот же мягкий шелест каждый раз — привычный, не отвлекает
  function turnSound(kind, dur, force) {
    if (!force && (S.sound === 'off' || isScroll() || reader.hidden)) return;
    soundWarm();
    if (!SND.ctx) return;
    if (!SND.bufs) { SND.loading.then(() => turnSound(kind, dur, force)); return; }
    if (!SND.bufs.length) return;
    try {
      const ctx = SND.ctx;
      if (ctx.state === 'suspended') ctx.resume();
      const src = ctx.createBufferSource(); src.buffer = SND.bufs[0];
      const g = ctx.createGain(); g.gain.value = S.sound === 'loud' ? 0.95 : 0.5;
      src.connect(g); g.connect(ctx.destination);
      src.start();
    } catch (e) { /* без звука */ }
  }

  // ---------- автопрокрутка ----------
  // Скорость — слова в минуту. На страницах: время на страницу по числу слов на ней, потом листается само.
  // В «Абзаце» и «Предложении» сам идёт фокус. В ленте текст плавно ползёт вверх.
  // Пауза: меню, выделение, движение мыши (продолжает через пару секунд покоя), клавиша S.
  const AUTO = { timer: 0, raf: 0, paused: false, mouseUntil: 0, last: 0, acc: 0 };
  const autoOn = () => S.auto && S.auto !== 'off' && !!R.book && !reader.hidden;
  const words = (t) => (String(t || '').match(/[\p{L}\p{N}]+/gu) || []).length;
  function autoBlocked() {
    return anyPanel() || !!String(window.getSelection()) || Date.now() < AUTO.mouseUntil || document.hidden || R.rendering || !!FLIP.cur || (window.__popDirty && window.__popDirty());
  }
  function autoStop() { clearTimeout(AUTO.timer); cancelAnimationFrame(AUTO.raf); AUTO.timer = 0; AUTO.raf = 0; if (isScroll() && flow.style.transform) flow.style.transform = ''; }
  function autoSchedule() {
    // лента уже плывёт — не перезапускаем (перезапуск сбивал ход)
    if (AUTO.raf && isScroll() && !fxOn() && autoOn() && !AUTO.paused) return;
    autoStop();
    if (!autoOn() || AUTO.paused) return;
    const wpm = +S.auto;
    if (isScroll() && !fxOn()) { AUTO.last = performance.now(); AUTO.pos = viewport.scrollTop; AUTO.endAt = 0; AUTO.raf = requestAnimationFrame(autoTick); return; }
    let n;
    if (fxOn() && R.fxEl) n = words(S.focus === 'sent' ? sentRange().toString() : R.fxEl.textContent);
    else { const [s, e] = pageRange(); n = words(textAt(s, Math.min(isFinite(e) ? e - s : R.domLen - s, 40000))); }
    const ms = Math.max(fxOn() ? 900 : 2500, (n || 1) / wpm * 60000);
    AUTO.timer = setTimeout(autoStep, ms);
  }
  async function autoStep() {
    if (!autoOn() || AUTO.paused) return;
    if (autoBlocked()) { AUTO.timer = setTimeout(autoStep, 800); return; }
    if (R.ch === R.book.chapters.length - 1 && atEnd() && !(fxOn() && R.fxEl && fxUnits().indexOf(R.fxEl) < fxUnits().length - 1)) { AUTO.paused = true; showBookEnd(true); return; }
    if (fxOn()) { await fxStep(1); autoSchedule(); } else await next();
  }
  // лента: скорость в точках экрана в секунду — по ширине колонки и размеру шрифта
  function autoTick(now) {
    AUTO.raf = 0; // считается запущенным только пока запрошен следующий кадр
    const dt = Math.min(0.1, (now - AUTO.last) / 1000); AUTO.last = now;
    if (!autoOn() || AUTO.paused || !isScroll()) return;
    if (R.rendering) { AUTO.raf = requestAnimationFrame(autoTick); return; }
    if (autoBlocked()) AUTO.pos = viewport.scrollTop; // после паузы (или ручной прокрутки) — с того места, где текст сейчас
    else {
      const wpl = Math.max(4, (R.geo.colW / (S.size * 0.52)) / 6.3); // слов в строке
      const pps = (+S.auto / 60) / wpl * S.size * S.lh;
      // плавное положение копится точно, а на экран идёт шагом в одну точку экрана — равномерно, без рывков
      if (Math.abs(viewport.scrollTop - AUTO.pos) > 3) AUTO.pos = viewport.scrollTop; // прокрутили вручную
      AUTO.pos += pps * dt;
      // прокрутка — только целыми точками; остаток (доли точки на экранах с масштабом) — сдвигом текста по точкам экрана
      const dpr = window.devicePixelRatio || 1, q = Math.floor(AUTO.pos * dpr + 1e-6) / dpr, whole = Math.floor(q);
      if (whole > viewport.scrollTop) viewport.scrollTop = whole;
      const sub = Math.max(0, q - viewport.scrollTop);
      const tf = sub > 0 ? 'translateY(' + (-sub).toFixed(3) + 'px)' : '';
      if (flow.style.transform !== tf) flow.style.transform = tf;
      // в конце главы — дать дочитать последний экран (по скорости чтения), потом дальше
      if (atEnd()) {
        if (!AUTO.endAt) {
          const lines = viewport.clientHeight / (S.size * S.lh) * 0.6;
          AUTO.endAt = now + Math.max(2500, lines * wpl / (+S.auto / 60) * 1000);
        } else if (now >= AUTO.endAt) {
          AUTO.endAt = 0;
          if (R.ch < R.book.chapters.length - 1) { next(); return; }
          AUTO.paused = true; showBookEnd(true); return;
        }
      } else AUTO.endAt = 0;
    }
    AUTO.raf = requestAnimationFrame(autoTick);
  }
  function autoToggle() {
    if (!R.book) return;
    if (!autoOn()) return;
    AUTO.paused = !AUTO.paused;
    toast(AUTO.paused ? 'Автопрокрутка на паузе · пробел — продолжить' : 'Автопрокрутка · ' + S.auto + ' слов в минуту', 2000);
    autoSchedule();
  }
  // движение мыши над книгой — короткая пауза (в ленте — пока мышь двигается)
  reader.addEventListener('mousemove', () => { if (autoOn() && !AUTO.paused) AUTO.mouseUntil = Date.now() + 1800; });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && autoOn()) autoSchedule(); });

  // ---------- последняя страница: «Книга прочитана» и впечатление о книге ----------
  let endThoughtTimer;
  let endThoughtPending;

  function flushEndThought() {
    clearTimeout(endThoughtTimer);
    if (!endThoughtPending) return;
    const { ctx, entry } = endThoughtPending;
    endThoughtPending = null;
    flushBookThoughts(ctx, entry).then((status) => {
      if (status.failed && isPendingBookThought(ctx.id, entry)) toast(status.message, 5000);
    });
  }

  function mountEndRating(value) {
    mountBookRating($('be-rating'), value, async (rating) => {
      if (!R.book || R.filePreview) return;
      const ctx = noteCtx();
      const status = await saveBookRating(rating, ctx);
      if (status.failed && R.endShown && R.id === ctx.id && +$('be-rating').dataset.rating === rating) {
        if (rating !== bookRating(ctx.id)) mountEndRating(bookRating(ctx.id));
        toast(status.message, 5000);
      }
    });
  }

  function mountBookRating(host, value, onChange) {
    host.innerHTML = '<div class="book-rating" role="group" aria-label="Оценка книги">' +
      [1, 2, 3, 4, 5].map((score) => '<button type="button" class="book-star" data-score="' + score + '" aria-label="Оценка ' + score + ' из 5" aria-pressed="false">☆</button>').join('') + '</div>';
    const stars = [...host.querySelectorAll('[data-score]')];
    const show = (rating) => {
      host.dataset.rating = rating;
      for (const star of stars) {
        const score = +star.dataset.score;
        star.textContent = score <= rating ? '★' : '☆';
        star.setAttribute('aria-pressed', String(score === rating));
      }
    };
    for (const star of stars) star.onclick = () => {
      const score = +star.dataset.score === +host.dataset.rating ? 0 : +star.dataset.score;
      show(score);
      onChange?.(score);
    };
    show(value);
  }

  function positionBookEnd(el) {
    const vr = viewport.getBoundingClientRect(), sr = stage.getBoundingClientRect();
    // чуть шире колонки текста — висячие кавычки выходят на поля, их тоже закрываем
    el.style.left = (vr.left - sr.left - 34) + 'px'; el.style.width = vr.width + 68 + 'px';
    el.style.top = (vr.top - sr.top - 4) + 'px'; el.style.height = vr.height + 8 + 'px';
  }
  function showBookEnd(turn) {
    if (!R.book || R.endShown) return;
    const f = turn && fancyFlip() ? flipStart(1) : null;
    const el = $('book-end');
    positionBookEnd(el);
    const n = allItems().length;
    $('be-title').textContent = R.book.title || R.entry.name.replace(BOOK_RE, '');
    $('be-author').textContent = R.book.authors.join(', ');
    $('be-ta').value = (allBookThoughts()[R.id] || {}).body || '';
    $('be-share').hidden = R.filePreview || !$('be-ta').value.trim();
    mountEndRating(bookRating(R.id));
    $('be-notes').textContent = n ? 'Цитаты · ' + n : 'Цитаты';
    $('be-notes').hidden = !n;
    el.hidden = false; R.endShown = true;
    reader.classList.add('at-end');
    if (f) f.play(); else { el.classList.remove('be-in'); void el.offsetWidth; el.classList.add('be-in'); if (turn) turnSound('slide', 0.44); }
    if (!R.previewReturn && !R.filePreview) {
      // книга прочитана: место — самый конец
      const all = progress(); all[R.id] = Object.assign({}, all[R.id], { ch: R.ch, off: R.off, pct: 1, t: Date.now(), done: Date.now() }); LS.set('progress', all);
      if (window.__saveStateSoon) window.__saveStateSoon();
    }
  }
  function hideBookEnd(quiet) {
    if (!R.endShown) return;
    flushEndThought();
    $('book-end').hidden = true; R.endShown = false; reader.classList.remove('at-end');
    if (!quiet) turnSound('slide', 0.44);
  }
  $('be-ta').addEventListener('input', () => {
    const input = $('be-ta');
    autoGrow(input);
    $('be-share').hidden = R.filePreview || !input.value.trim();
    if (!R.book || !R.endShown || R.filePreview) return;
    const ctx = noteCtx(), body = input.value.trimEnd();
    if (body === (allBookThoughts()[ctx.id]?.body || '')) return;
    const entry = storeBookThoughts(body, ctx.id);
    if (!entry) return;
    if (entry.pending) {
      endThoughtPending = { ctx, entry };
      clearTimeout(endThoughtTimer);
      endThoughtTimer = setTimeout(flushEndThought, 500);
    }
  });
  $('be-ta').addEventListener('blur', flushEndThought);
  window.addEventListener('pagehide', flushEndThought);
  window.addEventListener('beforeunload', flushEndThought);
  $('be-ta').addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') { ev.stopPropagation(); $('be-ta').blur(); }
    if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); flushEndThought(); }
  });
  $('be-notes').onclick = () => openToc('quotes');
  $('be-share').onclick = () => previewBookImpression($('be-ta').value, +$('be-rating').dataset.rating, $('be-share'));

  // ---------- «Фокус» ----------
  // «Абзац»: ярко только абзац, который читаете; «Предложение»: только предложение;
  // «Лист»: текст на листе бумаги, вокруг — стол
  const FX_SEL = 'p, li, h1, h2, h3, h4, h5, h6, .v, .subtitle, .text-author, td, th, pre, dt, dd';
  const fxOn = () => S.focus === 'para' || S.focus === 'sent';
  function applyFocus() {
    reader.classList.toggle('fx-sheet', S.focus === 'sheet');
    flow.classList.toggle('fx-para', S.focus === 'para');
    flow.classList.toggle('fx-sent', S.focus === 'sent');
    if (!fxOn() && R.fxEl) { R.fxEl.classList.remove('fx-cur'); R.fxEl = null; }
    paintSent();
  }
  function fxUnits() {
    if (!R.units) {
      R.units = Array.from(flow.querySelectorAll(FX_SEL)).filter((el) => !el.querySelector(FX_SEL) && /\S/.test(el.textContent));
      for (const el of R.units) el.classList.add('fxu');
    }
    return R.units;
  }
  // видна ли часть (по прямоугольникам) на текущей странице — по номеру страницы, работает и во время листания
  function onPageRects(rs) {
    if (isScroll()) {
      const vr = viewport.getBoundingClientRect();
      for (const r of rs) if (r.height > 0 && r.bottom > vr.top + 8 && r.top < vr.bottom - 8) return true;
      return false;
    }
    const fl = flow.getBoundingClientRect().left;
    for (const r of rs) if (r.width > 0 && pageOfX(r.left - fl) === R.page) return true;
    return false;
  }
  const fxOnPage = (el) => onPageRects(el.getClientRects());
  function setFx(el) {
    if (R.fxEl === el) return;
    if (R.fxEl) R.fxEl.classList.remove('fx-cur');
    R.fxEl = el || null; R.fxS = 0;
    if (el) el.classList.add('fx-cur');
  }

  // предложения абзаца: конец — . ! ? … (и закрывающие кавычки), дальше пробел и заглавная буква.
  // «— спросил он» после реплики остаётся в том же предложении.
  const SENT_RE = /[.!?…]+[»"”')\]]*(?=\s+(?:[«"„“(]|[—–]\s+)?[A-ZА-ЯЁ0-9])/g;
  const sentCache = new WeakMap();
  function sentencesOf(el) {
    let out = sentCache.get(el);
    if (out) return out;
    const t = el.textContent; out = [];
    const push = (a, b) => { while (a < b && /\s/.test(t[a])) a++; while (b > a && /\s/.test(t[b - 1])) b--; if (b > a) out.push([a, b]); };
    let st = 0, m; SENT_RE.lastIndex = 0;
    while ((m = SENT_RE.exec(t))) { const e = m.index + m[0].length; push(st, e); st = e; }
    push(st, t.length);
    if (!out.length) out.push([0, t.length]);
    sentCache.set(el, out);
    return out;
  }
  function rangeIn(el, a, b) {
    const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), r = document.createRange();
    let n, pos = 0, started = false;
    while ((n = tw.nextNode())) {
      const len = n.nodeValue.length;
      if (!started && a <= pos + len) { r.setStart(n, a - pos); started = true; }
      if (started && b <= pos + len) { r.setEnd(n, b - pos); return r; }
      pos += len;
    }
    if (!started) r.selectNodeContents(el); else r.setEnd(el, el.childNodes.length);
    return r;
  }
  const sentRange = () => { const ss = sentencesOf(R.fxEl); R.fxS = Math.max(0, Math.min(ss.length - 1, R.fxS || 0)); return rangeIn(R.fxEl, ss[R.fxS][0], ss[R.fxS][1]); };
  // весь текст главы, кроме текущего предложения, — приглушённым цветом (подсветка поверх текста)
  let dimStyle = null;
  function paintSent() {
    if (!window.Highlight || !CSS.highlights) return;
    // весь текст приглушён цветом самого абзаца (так тускнеют и знаки переноса), ярким подсвечено только предложение
    if (S.focus !== 'sent' || !R.fxEl || !R.book || !R.fxEl.isConnected) { CSS.highlights.delete('fxdim'); return; }
    const h = new Highlight(sentRange()); h.priority = 10;
    CSS.highlights.set('fxdim', h);
    const fg = getComputedStyle(document.documentElement).getPropertyValue('--fg').trim() || '#000';
    const css = '::highlight(fxdim) { color: ' + fg + '; }';
    if (!dimStyle) { dimStyle = document.createElement('style'); document.head.appendChild(dimStyle); }
    if (dimStyle.textContent !== css) dimStyle.textContent = css;
  }
  // первый абзац, для которого test(последний прямоугольник) верно (абзацы идут по порядку)
  function fxFirst(test) {
    const us = fxUnits();
    let lo = 0, hi = us.length - 1, k = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const rs = us[mid].getClientRects(), r = rs[rs.length - 1];
      if (r && test(r)) { k = mid; hi = mid - 1; } else lo = mid + 1;
    }
    return k;
  }
  function fxPick(last) {
    if (!R.book || !R.nodes || !fxOn()) return;
    const us = fxUnits();
    if (!us.length) return;
    let keep = !last && R.fxEl && R.fxEl.isConnected && fxOnPage(R.fxEl);
    if (keep && isScroll()) {
      // в ленте держим фокус, пока абзац не ушёл из средней части экрана
      const vr = viewport.getBoundingClientRect(), rs = R.fxEl.getClientRects();
      keep = rs.length && rs[rs.length - 1].bottom > vr.top + vr.height * 0.12 && rs[0].top < vr.bottom - vr.height * 0.25;
    }
    if (!keep) {
      let k;
      if (isScroll()) {
        const vr = viewport.getBoundingClientRect(), line = vr.top + vr.height * 0.3;
        k = fxFirst((r) => r.bottom > line);
      } else {
        const fl = flow.getBoundingClientRect().left;
        k = fxFirst((r) => pageOfX(r.left - fl) >= R.page);
        if (last) { while (k + 1 < us.length && fxOnPage(us[k + 1])) k++; }
      }
      if (k >= 0) setFx(us[k]);
    }
    if (S.focus === 'sent' && R.fxEl) {
      // длинный абзац перешёл на новую страницу — фокус на первое видимое предложение
      const ss = sentencesOf(R.fxEl);
      const vis = (i) => onPageRects(rangeIn(R.fxEl, ss[i][0], ss[i][1]).getClientRects());
      if (!(keep && vis(Math.min(R.fxS || 0, ss.length - 1)))) {
        let i = -1;
        if (last) { for (let j = ss.length - 1; j >= 0; j--) if (vis(j)) { i = j; break; } }
        else for (let j = 0; j < ss.length; j++) if (vis(j)) { i = j; break; }
        R.fxS = i >= 0 ? i : 0;
      }
    }
    paintSent();
  }
  // показать то, на чём фокус: долистать страницу или прокрутить ленту
  function fxReveal(rs, d) {
    if (!rs.length) return;
    if (isScroll()) {
      const vr = viewport.getBoundingClientRect(), r = rs[0];
      if (r.top < vr.top + vr.height * 0.12 || r.bottom > vr.bottom - vr.height * 0.2) {
        viewport.scrollTo({ top: viewport.scrollTop + r.top - vr.top - vr.height * 0.3, behavior: S.anim ? 'smooth' : 'auto' });
      }
      return;
    }
    if (onPageRects(rs)) return;
    const fl = flow.getBoundingClientRect().left, r = d > 0 ? rs[0] : rs[rs.length - 1];
    setPage(pageOfX(r.left - fl), true);
    afterMove();
  }
  async function fxStep(d) {
    const us = fxUnits();
    if (!us.length) { d > 0 ? next() : prev(); return; }
    let i = R.fxEl ? us.indexOf(R.fxEl) : -1;
    if (i < 0) { fxPick(); i = us.indexOf(R.fxEl); }
    if (S.focus === 'sent' && i >= 0) {
      const j = (R.fxS || 0) + d, ss = sentencesOf(us[i]);
      if (j >= 0 && j < ss.length) { R.fxS = j; paintSent(); fxReveal(Array.from(sentRange().getClientRects()), d); return; }
    }
    const j = i + d;
    if (j < 0) { if (R.ch > 0) { await prev(); fxPick(true); } return; }
    if (j >= us.length) { await next(); return; }
    setFx(us[j]);
    if (S.focus === 'sent') {
      R.fxS = d > 0 ? 0 : sentencesOf(us[j]).length - 1;
      paintSent();
      fxReveal(Array.from(sentRange().getClientRects()), d);
      return;
    }
    fxReveal(Array.from(us[j].getClientRects()), d);
  }
  // клик по тексту — фокус туда (если уже там — false, и клик работает как обычно)
  function fxClick(u, x, y) {
    if (S.focus === 'para') { if (u === R.fxEl) return false; setFx(u); return true; }
    let idx = 0;
    const cr = document.caretRangeFromPoint && document.caretRangeFromPoint(x, y);
    if (cr && u.contains(cr.startContainer)) {
      const tw = document.createTreeWalker(u, NodeFilter.SHOW_TEXT); let n, pos = 0;
      while ((n = tw.nextNode())) { if (n === cr.startContainer) { idx = pos + cr.startOffset; break; } pos += n.nodeValue.length; }
    }
    const ss = sentencesOf(u);
    let si = ss.findIndex((p) => idx < p[1]); if (si < 0) si = ss.length - 1;
    if (u === R.fxEl && si === R.fxS) return false;
    setFx(u); R.fxS = si; paintSent();
    return true;
  }

  function pushHistory() {
    R.history.push({ ch: R.ch, off: R.off });
    showBackPill();
  }
  function startLinkedPreview(returnTo) {
    if (R.previewReturn) return;
    savePos.flush();
    R.previewReturn = returnTo;
    showBackPill();
  }
  async function previewInBook(ch, off) {
    if (ch < 0 || ch >= R.book.chapters.length) return;
    startLinkedPreview({ ch: R.ch, off: R.off });
    R.notebookSelection = null;
    paintNotebookSelection();
    dropBackPill();
    closePanels();
    if (R.endShown) hideBookEnd(true);
    await goTo(ch, { off, keepOff: true });
  }
  function showBackPill() {
    let pill = $('back-pill');
    if (!pill) {
      pill = document.createElement('button');
      pill.id = 'back-pill'; pill.className = 'toast';
      pill.style.cursor = 'pointer';
      pill.onclick = async () => {
        const h = R.history.pop() || R.previewReturn;
        if (!h) return;
        if (h.scrollTop != null) { closeBook(false); return; }
        pill.disabled = true;
        try {
          if (R.endShown) hideBookEnd(true);
          if (!await goTo(h.ch, { off: h.off, keepOff: true })) return;
          if (h === R.previewReturn) {
            R.previewReturn = null;
            R.notebookSelection = null;
            paintNotebookSelection();
            savePos();
          }
          if (!R.history.length && !R.previewReturn) pill.remove();
          else if (pill.isConnected) showBackPill();
        } finally {
          pill.disabled = false;
        }
      };
      stage.appendChild(pill);
    }
    pill.textContent = R.previewReturn && R.history.length ? '← Назад'
      : R.previewReturn?.scrollTop != null ? '← Вернуться на главную' : '← Вернуться к чтению';
  }
  function dropBackPill() {
    R.history = [];
    if (R.previewReturn) showBackPill();
    else $('back-pill')?.remove();
  }

  // ---------- оглавление ----------
  function buildToc() {
    const b = R.book;
    const meta = L.metas[R.id];
    $('toc-cover').innerHTML = coverHtml(meta || { cover: null, title: b.title, authors: b.authors }, R.entry.name);
    if (b.cover && !(meta && meta.cover)) $('toc-cover').innerHTML = '<div class="cover"><img src="' + b.cover + '" alt=""></div>';
    $('toc-title').textContent = b.title || R.entry.name;
    $('toc-author').textContent = b.authors.join(', ');
    $('toc-list').innerHTML = b.toc.map((t, i) =>
      '<button class="toc-item depth-' + t.depth + '" data-i="' + i + '"><span class="ti-text">' + esc(t.title) + '</span><span class="ti-pct">' +
      Math.round(b.offsets[t.ch] / b.totalLen * 100) + '%</span></button>').join('') || '<div class="list-empty">Оглавления нет</div>';
  }

  function openToc(tab) {
    closePanels();
    $('toc-drawer').hidden = false; $('scrim').hidden = false;
    switchDrawerTab(tab || 'toc');
  }
  function switchDrawerTab(tab) {
    if (R.filePreview) tab = 'toc';
    document.querySelectorAll('#drawer-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    $('toc-list').hidden = tab !== 'toc';
    $('bm-list').hidden = tab !== 'bookmarks';
    $('q-list').hidden = tab !== 'quotes';
    $('n-list').hidden = tab !== 'impression';
    if (tab === 'quotes') { renderQuotesList(); if (window.__syncBook) window.__syncBook(); return; }
    if (tab === 'impression') { renderBookImpression(); if (window.__syncBook) window.__syncBook(); return; }
    if (tab === 'toc') {
      const cur = R.tocCurrent;
      const i = cur ? R.book.toc.indexOf(cur) : -1;
      document.querySelectorAll('#toc-list .toc-item').forEach((el) => el.classList.toggle('current', +el.dataset.i === i));
      const el = document.querySelector('#toc-list .current');
      if (el) el.scrollIntoView({ block: 'center' });
    } else renderBookmarks();
  }

  // ---------- закладки ----------
  const bookmarksFor = (id) => LS.get('bookmarks', {})[id] || [];
  const bookmarks = () => bookmarksFor(R.id);
  function setBookmarks(list) {
    const all = LS.get('bookmarks', {}); all[R.id] = list; LS.set('bookmarks', all);
    const t = LS.get('bookmarksT', {}); t[R.id] = Date.now(); LS.set('bookmarksT', t);
    if (window.__saveStateSoon) window.__saveStateSoon();
  }
  function pageRange() {
    const start = R.off;
    const end = isScroll() ? (atEnd() ? Infinity : offsetAtY(viewport.scrollTop + viewport.clientHeight - 8)) : R.page < R.pages - 1 ? offsetOfPage(R.page + 1) : Infinity;
    return [start, end];
  }
  function bookmarkHere() {
    const [s, e] = pageRange();
    return bookmarks().findIndex((b) => b.ch === R.ch && b.off >= s && b.off < e);
  }
  function toggleBookmark() {
    if (!R.book || R.filePreview) return;
    const list = bookmarks();
    const i = bookmarkHere();
    if (i >= 0) { list.splice(i, 1); toast('Закладка удалена'); }
    else {
      list.push({ ch: R.ch, off: R.off, pct: currentPct(), text: textAt(R.off, 160), chapter: (R.tocCurrent && R.tocCurrent.title) || '', t: Date.now() });
      list.sort((a, b) => a.pct - b.pct);
      toast('Закладка добавлена');
    }
    setBookmarks(list);
    updateBookmarkFlag();
  }
  function updateBookmarkFlag() {
    const index = bookmarkHere(), on = index >= 0;
    const flag = $('bookmark-flag');
    flag.hidden = !on;
    $('btn-bookmark').classList.toggle('active', on);
    if (!on) return;
    const stageRect = stage.getBoundingClientRect(), sheet = $('sheet').getBoundingClientRect(), text = textRect();
    let right = sheet.width ? sheet.right : text.right;
    if (!isScroll() && R.geo.cols === 2 && R.nodes.nodes.length) {
      const { off } = bookmarks()[index];
      const k = nodeIndexAt(off), node = R.nodes.nodes[k];
      const i = Math.min(node.length - 1, logToRaw(node, off - R.nodes.starts[k]));
      range.setStart(node, Math.max(0, i));
      range.setEnd(node, i + 1);
      const split = text.left + R.geo.colW + R.geo.gap / 2;
      if (range.getBoundingClientRect().left < split) right = split;
    }
    flag.style.left = Math.min(stageRect.width - 30, right - stageRect.left - 30) + 'px';
    flag.style.top = (sheet.width ? sheet.top - stageRect.top : 0) - 7 + 'px';
  }
  function renderBookmarks() {
    const list = bookmarks();
    $('bm-list').innerHTML = list.length ? list.map((b, i) =>
      '<div class="bm-row"><button class="toc-item bm" data-i="' + i + '"><span class="bm-snippet">' + esc(b.text || '…') + '</span>' +
      '<span class="bm-meta">' + Math.round(b.pct * 100) + '%' + (b.chapter ? ' · ' + esc(b.chapter) : '') + '</span></button>' +
      '<button class="icon-btn bm-del" data-del="' + i + '" title="Удалить"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>').join('')
      : '<div class="list-empty">Закладок пока нет.<br>Нажмите <b>B</b> или значок закладки сверху, чтобы отметить страницу.</div>';
  }

  // ---------- поиск по книге ----------
  // Текст главы для поиска — прямо из HTML, без разбора в DOM
  const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', shy: '' };
  function plainText(html) {
    return html.replace(/<[^>]*>/g, '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
      if (e[0] === '#') { const c = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return isNaN(c) ? m : String.fromCodePoint(c); }
      return ENT[e.toLowerCase()] ?? m;
    });
  }
  let searchTimer, searchFocusTimer;
  function resetBookSearch() {
    clearTimeout(searchTimer);
    clearTimeout(searchFocusTimer);
    R.normCache = null;
    R.searchRes = [];
    R.searchQ = '';
    R.searchIdx = -1;
    $('book-search').value = '';
    $('search-info').textContent = '';
    $('search-results').replaceChildren();
  }
  // Нормализация для поиска: регистр, ё/е, любые пробелы и переводы строк, невидимые символы
  // (мягкий перенос, нулевой ширины, ударения) не важны. map[i] — позиция символа в исходной строке.
  function normMap(src) {
    // быстрый путь: коды символов в типизированных массивах (на большой книге первый поиск в разы быстрее);
    // если строчная буква не умещается в один символ (редкость: «İ»), — прежний общий путь, результат тот же
    const n = src.length, codes = new Uint16Array(n), map = new Int32Array(n);
    let j = 0, sp = false;
    for (let i = 0; i < n; i++) {
      let code = src.charCodeAt(i);
      if (code === 0xad || (code >= 0x200b && code <= 0x200f) || code === 0x2060 || code === 0xfeff || (code >= 0x300 && code <= 0x36f)) continue;
      if (code <= 32 || code === 0xa0 || code === 0x2007 || code === 0x202f || (code >= 0x2000 && code <= 0x200a) || code === 0x3000) {
        if (sp) continue; code = 32; sp = true;
      } else {
        sp = false;
        if (code < 128) { if (code >= 65 && code <= 90) code += 32; }
        else if (code >= 0x410 && code <= 0x42f) code += 32;
        else if (code === 0x401 || code === 0x451) code = 0x435;
        else if (!(code >= 0x430 && code <= 0x44f)) {
          const l = src[i].toLowerCase();
          if (l.length !== 1) return normMapSlow(src);
          code = l.charCodeAt(0);
          if (code === 0x451) code = 0x435;
        }
      }
      codes[j] = code; map[j] = i; j++;
    }
    let t = '';
    for (let k = 0; k < j; k += 8192) t += String.fromCharCode.apply(null, codes.subarray(k, Math.min(j, k + 8192)));
    return { t, map: map.subarray(0, j) };
  }
  function normMapSlow(src) {
    const out = []; const map = []; let sp = false;
    for (let i = 0; i < src.length; i++) {
      const code = src.charCodeAt(i);
      if (code === 0xad || (code >= 0x200b && code <= 0x200f) || code === 0x2060 || code === 0xfeff || (code >= 0x300 && code <= 0x36f)) continue;
      let c = src[i];
      if (code <= 32 || code === 0xa0 || code === 0x2007 || code === 0x202f || (code >= 0x2000 && code <= 0x200a) || code === 0x3000) {
        if (sp) continue; c = ' '; sp = true;
      } else {
        sp = false;
        c = c.toLowerCase();
        if (c === 'ё') c = 'е';
      }
      out.push(c);
      for (let j = 0; j < c.length; j++) map.push(i);
    }
    return { t: out.join(''), map: Int32Array.from(map) };
  }
  const normQuery = (q) => normMap(q).t.trim();

  function runSearch(q) {
    clearTimeout(searchTimer);
    if (!R.book) return;
    const box = $('search-results');
    const nq = normQuery(q);
    R.searchIdx = -1;
    R.searchQ = nq;
    if (nq.length < 2) { box.innerHTML = ''; $('search-info').textContent = ''; R.searchRes = []; return; }
    const res = [];
    const b = R.book;
    const clean = (x) => x.replace(/[­​-‏⁠﻿]/g, '').replace(/\s+/g, ' ');
    R.normCache ||= [];
    for (let ch = 0; ch < b.chapters.length && res.length < 5000; ch++) {
      if (!R.normCache[ch]) {
        const text = plainText(b.chapters[ch].html);
        const { t, map } = normMap(text);
        R.normCache[ch] = { text, t, map };
      }
      const { text: t, t: nt, map } = R.normCache[ch];
      let i = nt.indexOf(nq), k = 0;
      while (i >= 0 && res.length < 5000) {
        const s0 = map[i], e0 = map[i + nq.length - 1] + 1;
        res.push({ ch, k, off: s0, len: e0 - s0, frac: s0 / Math.max(1, t.length) });
        k++;
        i = nt.indexOf(nq, i + nq.length);
      }
    }
    R.searchRes = res;
    $('search-info').textContent = res.length ? 'Найдено: ' + res.length + (res.length >= 5000 ? '+' : '') + (res.length > 500 ? ' (в списке первые 500, Enter и F3 — по всем)' : '') : 'Ничего не найдено';
    box.innerHTML = res.slice(0, 500).map((r, i) => {
      const { text } = R.normCache[r.ch];
      const end = r.off + r.len;
      const before = clean(text.slice(Math.max(0, r.off - 60), r.off));
      const hit = clean(text.slice(r.off, end));
      const after = clean(text.slice(end, end + 80));
      const pct = Math.round((b.offsets[r.ch] + b.chapters[r.ch].len * r.frac) / b.totalLen * 100);
      return '<button class="toc-item sr-item" data-i="' + i + '" style="flex-direction:column;align-items:stretch;gap:4px"><span class="bm-snippet">…' +
        esc(before) + '<mark>' + esc(hit) + '</mark>' + esc(after) + '…</span><span class="bm-meta">' + pct + '%</span></button>';
    }).join('');
  }
  // следующее (или предыдущее) совпадение относительно текущего места
  async function searchStep(dir) {
    const res = R.searchRes || [];
    if (!res.length) { toast('Сначала введите, что искать (Ctrl+F)'); return; }
    let i;
    if (R.searchIdx >= 0) i = (R.searchIdx + dir + res.length) % res.length;
    else {
      const here = (r) => r.ch > R.ch || (r.ch === R.ch && r.frac >= R.off / R.domLen - 0.0005);
      i = dir > 0 ? res.findIndex(here) : res.length - 1 - [...res].reverse().findIndex((r) => !here(r));
      if (i < 0 || i >= res.length) i = dir > 0 ? 0 : res.length - 1;
    }
    R.searchIdx = i;
    closePanels();
    await gotoSearchResult(res[i]);
    toast('Совпадение ' + (i + 1) + ' из ' + res.length + (res.length >= 5000 ? '+' : '') + ' · F3 — следующее, Shift+F3 — предыдущее');
  }
  async function gotoSearchResult(r) {
    if (!R.book) return;
    if ((r.ch !== R.ch || R.rendering || !R.nodes) && !await goTo(r.ch, { page: 0 })) return;
    if (!R.searchQ) return;
    // текст главы так, как он сейчас на экране (с теми же смещениями, что у закладок и позиции)
    let dom = '';
    const tw = document.createTreeWalker(flow, NodeFilter.SHOW_TEXT);
    let n; while ((n = tw.nextNode())) dom += n.nodeValue.replace(SHY, '');
    const { t, map } = normMap(dom);
    const hits = [];
    let i = t.indexOf(R.searchQ);
    while (i >= 0) { hits.push(i); i = t.indexOf(R.searchQ, i + R.searchQ.length); }
    let off = null, len = 0;
    if (hits.length) {
      const h = hits[Math.min(r.k, hits.length - 1)];
      off = map[h]; len = map[h + R.searchQ.length - 1] + 1 - off;
    }
    if (off == null) { await goTo(r.ch, { off: Math.round(r.frac * R.domLen), keepOff: true }); return; }
    showOffset(off);
    afterMove(off);
    try {
      if (window.Highlight && CSS.highlights) CSS.highlights.set('search', new Highlight(rangeAt(off, len)));
    } catch (e) { /* ок */ }
  }

  // ---------- сноски ----------
  function linkTarget(a) {
    const anchor = a.dataset.anchor || null;
    const ch = a.dataset.ch != null ? R.book.resolve(+a.dataset.ch, anchor) : R.book.idMap[anchor];
    return { ch: ch == null ? null : ch, anchor };
  }

  function noteHtml(a) {
    const anchor = a.dataset.anchor;
    if (!anchor) return null;
    if (R.book.notes[anchor]) return R.book.notes[anchor];
    const ch = linkTarget(a).ch;
    if (ch == null) return null;
    R.noteCache = R.noteCache || {};
    let div = R.noteCache[ch];
    if (!div) {
      const d = document.implementation.createHTMLDocument('');
      div = d.createElement('div'); div.innerHTML = R.book.chapters[ch].html; d.body.appendChild(div);
      R.noteCache[ch] = div;
    }
    let el = div.ownerDocument.getElementById(anchor);
    if (!el) return null;
    if (/^h[1-6]$/.test(el.localName)) return null;
    // цель — сам номер сноски в тексте (или он внутри цели-якоря): это обратная ссылка из примечаний
    if ((el.localName === 'a' && el.classList.contains('noteref')) || (el.textContent.trim().length < 8 && el.querySelector && el.querySelector('a.noteref'))) return null;
    const wasPoint = el.localName === 'a' || el.textContent.trim().length < 4;
    if (wasPoint) el = el.closest('li,p,aside,dd,div,section') || el;
    // якорь внутри длинного абзаца основного текста — это обратная ссылка из примечаний: просто переходим
    if (wasPoint && el.textContent.length > 600) return null;
    if (el.textContent.trim().length < 2) {
      const nxt = el.nextElementSibling;
      if (nxt) el = nxt;
    }
    const html = el.localName === 'p' ? el.outerHTML : el.innerHTML;
    if (html.length > 20000) return null;
    return html;
  }

  function showNote(a, x, y) {
    const html = noteHtml(a);
    const { ch, anchor } = linkTarget(a);
    if (!html) { if (ch != null) goTo(ch, { anchor }, true); return; }
    const pop = $('note-pop');
    $('note-body').innerHTML = html;
    $('note-body').querySelectorAll('a').forEach((l) => { l.removeAttribute('href'); l.style.pointerEvents = 'none'; });
    pop.hidden = false;
    const w = pop.offsetWidth, h = pop.offsetHeight;
    let left = Math.min(window.innerWidth - w - 16, Math.max(16, x - w / 2));
    let top = y + 18;
    if (top + h > window.innerHeight - 16) top = Math.max(16, y - h - 14);
    pop.style.left = left + 'px'; pop.style.top = top + 'px';
    $('note-goto').onclick = () => { pop.hidden = true; if (ch != null) goTo(ch, { anchor }, true); };
  }

  // ---------- настройки ----------
  function buildSettings() {
    $('set-themes').innerHTML = THEMES.map((t) => '<button class="theme-dot" data-theme="' + t.id + '" title="' + t.name + '" style="background:' + t.bg + ';color:' + t.fg + '">Aa</button>').join('');
    $('font-list').innerHTML = FONTS.map((f) => '<button class="font-opt" data-font="' + f.id + '" style="font-family:\'' + f.id + '\', Georgia, serif">' + f.name + '</button>').join('');
    for (const [key, colors, fallback] of [['paper', PAD_COLORS, '--pad-paper'], ['ink', PAD_INKS, '--pad-ink']]) {
      $('pad-' + key + '-colors').innerHTML = Object.entries(colors).map(([value, [label, color]]) =>
        '<button data-pad-setting="' + key + '" data-v="' + value + '" title="' + label + '" aria-label="' + label + '" style="--swatch:' + (color || 'var(' + fallback + ')') + '"></button>').join('');
    }
    syncSettings();
  }
  function syncSettings() {
    syncPadSettings();
    document.querySelectorAll('.theme-dot').forEach((b) => b.classList.toggle('active', b.dataset.theme === S.theme));
    document.querySelectorAll('.font-opt').forEach((b) => b.classList.toggle('active', b.dataset.font === S.font));
    $('font-size-val').textContent = S.size;
    document.querySelectorAll('#set-lh button').forEach((b) => b.classList.toggle('active', +b.dataset.v === S.lh));
    document.querySelectorAll('#set-width button').forEach((b) => b.classList.toggle('active', +b.dataset.v === S.width));
    document.querySelectorAll('#set-cols button').forEach((b) => b.classList.toggle('active', b.dataset.v === String(S.cols)));
    $('set-justify').checked = S.justify; $('set-hyph').checked = S.hyph;
    const f = FONTS.find((x) => x.id === S.font) || FONTS[0];
    $('font-cur').textContent = f.name; $('font-btn').style.fontFamily = "'" + f.id + "', Georgia, serif";
    $('snd-chip').dataset.v = S.sound; $('snd-txt').textContent = { off: 'без звука', soft: 'звук тихо', loud: 'звук громче' }[S.sound];
    document.querySelectorAll('#set-auto button').forEach((b) => b.classList.toggle('active', b.dataset.v === String(S.auto)));
    document.querySelectorAll('#set-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === S.setTab));
    document.querySelectorAll('#settings .set-pane').forEach((p) => { p.hidden = p.dataset.pane !== S.setTab; });
    document.querySelectorAll('#set-flip button').forEach((b) => b.classList.toggle('active', b.dataset.v === S.flip));
    $('set-typo').checked = S.typo; $('set-remember').checked = S.remember !== false; $('set-guide').checked = !LS.get('guideHidden', false);
    $('set-keep-awake').checked = S.keepAwake === true;
    document.querySelectorAll('#set-focus button').forEach((b) => b.classList.toggle('active', b.dataset.v === S.focus));
  }
  const relayoutSoon = debounce(async () => {
    if (document.fonts && document.fonts.load) await document.fonts.load(S.size + 'px "' + S.font + '"').catch(() => {});
    await relayout();
  }, 60);
  function syncReadingPower() {
    native?.setReadingKeepAwake?.(S.keepAwake === true && !!R.book).catch(console.warn);
  }
  function changeSetting(k, v) {
    if (['font', 'size', 'lh', 'width', 'cols', 'justify', 'hyph', 'focus', 'typo', 'flip'].includes(k)) dropClones();
    S[k] = v; saveSettings(); applyTheme(); syncSettings();
    if (k === 'flip') flipPrepare();
    if (k === 'font') PADE?.reflowAfterFont();
    if (k === 'keepAwake') syncReadingPower();
    if (k === 'focus') { applyFocus(); if (fxOn()) fxPick(); }
    if (k === 'theme') {
      PADE?.applyColors();
      PADV.spread?.applyColors();
      if (S.focus === 'sent') paintSent();
    }
    if (k === 'typo' && R.book && !R.rendering) { renderChapter(R.ch, { off: R.off, keepOff: true }); return; }
    if (k === 'remember') renderLibrary();
    if (k === 'auto') { if (v !== 'off') toast('Автопрокрутка · ' + v + ' слов в минуту · пробел — пауза', 2600); autoSchedule(); }
    if (['font', 'size', 'lh', 'width', 'cols', 'justify', 'hyph', 'focus'].includes(k)) relayoutSoon();
  }
  function fontStep(d) {
    const sizes = [14, 15, 16, 17, 18, 19, 20, 21, 22, 24, 26, 28, 30, 32, 36, 40];
    let i = sizes.findIndex((s) => s >= S.size); if (i < 0) i = sizes.length - 1;
    if (sizes[i] !== S.size && d < 0) i++;
    changeSetting('size', sizes[Math.max(0, Math.min(sizes.length - 1, i + d))]);
  }

  // ---------- панели, интерфейс ----------
  function closePanels() {
    for (const id of ['toc-drawer', 'search-drawer', 'settings', 'note-pop', 'scrim', 'sel-bar', 'info-card', 'quote-pop']) $(id).hidden = true;
    if (typeof hideUiSoon === 'function' && reader.classList.contains('ui')) hideUiSoon(1200);
    R.cardToken = null;
    if (window.__cancelDraft) window.__cancelDraft();
    $('btn-settings').classList.remove('active');
  }
  const anyPanel = () => ['toc-drawer', 'search-drawer', 'settings', 'note-pop', 'info-card', 'quote-pop', 'zoom'].some((id) => !$(id).hidden);

  // Панели сверху и снизу. Одно правило: видны, пока мышь у края окна или открыто окошко;
  // иначе через 2,5 с прячутся. Таймер не сдаётся: если прятать пока нельзя — проверит ещё раз.
  let uiTimer = null, mouseY = null;
  const nearEdge = () => mouseY != null && (mouseY < 70 || mouseY > window.innerHeight - 60);
  function showUi(on) { reader.classList.toggle('ui', on); if (!on) clearTimeout(uiTimer); }
  function hideUiSoon(ms) {
    clearTimeout(uiTimer);
    uiTimer = setTimeout(function tick() {
      if (reader.hidden) return;
      if (anyPanel() || nearEdge()) { uiTimer = setTimeout(tick, 600); return; }
      showUi(false);
    }, ms == null ? 2500 : ms);
  }
  // вернулись к чтению (листнули с клавиатуры или колесом) — панели убираем сразу
  function readingResumed() { if (reader.classList.contains('ui') && !anyPanel() && !nearEdge()) showUi(false); }

  let toastTimer;
  window.__toast = (m, ms) => toast(m, ms);
  // сообщение с действием («Отменить»); onExpire — когда время вышло
  function toastAction(msg, label, onAction, ms, onExpire) {
    const t = $('toast');
    t.innerHTML = '';
    t.append(document.createTextNode(msg + ' '));
    const b = document.createElement('button'); b.className = 'toast-act'; b.textContent = label;
    let done = false;
    b.onclick = () => { if (done) return; done = true; clearTimeout(toastTimer); t.hidden = true; onAction(); };
    t.append(b); t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; if (!done) { done = true; onExpire && onExpire(); } }, ms || 6000);
  }
  function toast(msg, ms) {
    const t = $('toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, ms || 2200);
  }

  let isFs = false;
  async function toggleFullscreen() {
    if (native && native.toggleFullscreen) { await native.toggleFullscreen(); return; }
    if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen().catch(() => {});
  }
  function exitFullscreen() {
    if (native && native.setFullscreen) native.setFullscreen(false);
    else if (document.fullscreenElement) document.exitFullscreen();
  }
  function onFs(on) {
    isFs = on;
    document.body.classList.toggle('is-fs', on);
    if (on) toast('Esc — выйти из полноэкранного режима', 3000);
  }
  if (native && native.onFullscreen) native.onFullscreen(onFs);
  document.addEventListener('fullscreenchange', () => onFs(!!document.fullscreenElement));

  const externalBook = $('external-book');
  let openingPath = null;
  let addingExternalBook = false;
  const sameBookPath = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();

  function releaseExternalBook(path) {
    if (path && native?.releaseFile) native.releaseFile(path).catch(console.warn);
  }

  function showExternalBook() {
    $('external-book-error').textContent = '';
    $('external-book-error').hidden = true;
    externalBook.showModal();
  }

  async function openSingleFile() {
    if (native) {
      const p = await native.pickFile();
      if (!p) return;
      await openPath(p);
      return;
    }
    $('file-input').onchange = async () => {
      const f = $('file-input').files[0]; $('file-input').value = '';
      if (!f) return;
      const e = { name: f.name, size: f.size, mtime: f.lastModified, file: f };
      if (!await identifyOpenedBook(e)) return;
      if (!L.entries.some((x) => x.id === e.id)) L.entries.push(e);
      await openEntry(e);
    };
    $('file-input').click();
  }

  async function openLibraryPath(entry, previous = null) {
    if (!await identifyOpenedBook(entry)) return;
    if (previous && previous.name !== entry.name) migrateBookKeys([...L.entries, { ...previous, bytes: null, id: entry.id }, entry]);
    L.entries = L.entries.filter((book) => book.id !== entry.id).concat(entry);
    await openEntry(entry);
  }

  async function openPath(p) {
    if (sameBookPath(openingPath, p) || (R.filePreview && sameBookPath(R.entry.path, p))) return;
    if (openingPath || externalBook.open || R.opening) { releaseExternalBook(p); return; }
    openingPath = p;
    let entry;
    try {
      if (!BOOK_RE.test(p)) { toast('Выберите файл FB2, EPUB или FB2.ZIP'); return; }
      const st = await native.stat(p);
      if (!st) { toast('Файл не найден'); return; }
      entry = { ...st, path: p };
      const folder = LS.get('folder', '');
      if (await native.fileInLibrary(p, folder)) { await openLibraryPath(entry); return; }
      entry.bytes = await Src.read(entry);
      await openEntry(entry, null, { filePreview: true });
      if (R.filePreview && R.entry === entry && !reader.hidden) showExternalBook();
    } catch (err) {
      console.warn(err);
      toast('Не удалось открыть файл книги');
    } finally {
      openingPath = null;
      if (!R.filePreview || R.entry !== entry) releaseExternalBook(p);
    }
  }

  function cancelExternalBook() {
    if (!addingExternalBook && R.filePreview) closeBook(false);
  }
  externalBook.addEventListener('cancel', (event) => { event.preventDefault(); cancelExternalBook(); });
  $('external-book-preview').onclick = () => externalBook.close();
  $('external-book-add').onclick = async () => {
    if (addingExternalBook || !R.filePreview) return;
    const entry = R.entry;
    const error = $('external-book-error');
    const buttons = externalBook.querySelectorAll('button');
    addingExternalBook = true;
    buttons.forEach((button) => { button.disabled = true; });
    error.hidden = true;
    try {
      let folder = LS.get('folder', '');
      if (!folder) {
        if (!await Src.pick()) return;
        folder = LS.get('folder', '');
        $('folder-name').textContent = Src.folderName();
      }
      const hash = await crypto.subtle.digest('SHA-256', entry.bytes);
      const expected = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
      const result = await native.moveBook(entry.path, folder, expected);
      if (result.sourceKept) {
        error.textContent = 'Книга сохранена в «' + result.path + '», но исходный файл остался на месте. Можно повторить перенос.';
        error.hidden = false;
        return;
      }
      const extra = LS.get('extra', []);
      const rest = extra.filter((path) => !sameBookPath(path, entry.path));
      if (rest.length !== extra.length) LS.set('extra', rest);
      const st = await native.stat(result.path);
      externalBook.close();
      if (st) await openLibraryPath({ ...st, path: result.path }, entry);
      else closeBook(false);
      if (!L.scanning) scan(true);
      toast('Книга перемещена в библиотеку');
    } catch (err) {
      error.textContent = 'Не удалось переместить книгу. ' + String(err.message || err).replace(/^Error invoking remote method '[^']*': (Error: )?/, '');
      error.hidden = false;
    } finally {
      addingExternalBook = false;
      buttons.forEach((button) => { button.disabled = false; });
    }
  };

  // ============================================================
  //                           События
  // ============================================================
  // библиотека
  $('btn-folder').onclick = $('btn-folder-empty').onclick = $('btn-folder-other').onclick = async () => {
    if (await Src.pick()) { $('folder-name').textContent = Src.folderName(); L.entries = []; await scan(); }
  };
  $('btn-reconnect').onclick = async () => {
    if (Src.kind === 'native') { $('reconnect').hidden = true; await scan(); return; }
    if (await Src.reconnect()) { $('reconnect').hidden = true; await scan(); }
  };
  $('btn-open-file').onclick = $('btn-open-file-empty').onclick = openSingleFile;
  // настройки программы — на главной, отдельно от настроек чтения
  $('set-default-app').hidden = !native?.openDefaultApps;
  $('set-default-app').onclick = () => native.openDefaultApps().catch(() => toast('Не удалось открыть параметры Windows'));
  $('btn-lib-settings').onclick = (ev) => {
    ev.stopPropagation();
    const open = $('lib-settings').hidden;
    $('lib-settings').hidden = !open; $('btn-lib-settings').classList.toggle('active', open);
    if (open) { syncSettings(); syncQuoteSettings(); }
  };
  document.addEventListener('mousedown', (ev) => {
    if (!$('lib-settings').hidden && !ev.target.closest('#lib-settings') && !ev.target.closest('#btn-lib-settings') && !ev.target.closest('#tags-pop')) { $('lib-settings').hidden = true; $('btn-lib-settings').classList.remove('active'); }
  });
  $('btn-lib-theme').onclick = () => {
    const order = THEMES.map((t) => t.id);
    const i = order.indexOf(S.theme);
    changeSetting('theme', order[(i + 1) % order.length]);
  };
  $('search').oninput = debounce(() => {
    const query = $('search').value;
    if (NB.view === 'notebook') NB.query = query;
    else if (NB.view === 'pads') { PADV.query = query; PADV.open = null; }
    else if (NB.view === 'archive') { ARCH.query = query; ARCH.open = null; }
    else { L.query = query; SH.page = 0; }
    renderLibrary();
  }, 120);
  $('set-sort').onchange = (ev) => { S.sort = ev.target.value; saveSettings(); SH.page = 0; renderLibrary(); };
  $('lib-main').onclick = (ev) => {
    const bookmark = ev.target.closest('[data-cover-bookmark]');
    if (bookmark) { clickCoverBookmark(bookmark); return; }
    const stkEl = ev.target.closest('[data-stk]');
    if (stkEl) { ev.stopPropagation(); const g = (STK[stkEl.dataset.stk] || [])[+stkEl.dataset.g]; if (g) openSticker(stkEl.dataset.stk, g[0].id); return; }
    if (libClick(ev)) return;
    const more = ev.target.closest('[data-more]');
    if (more) { ev.stopPropagation(); const r = more.getBoundingClientRect(); bookMenu(more.closest('[data-id]').dataset.id, r.left, r.bottom + 4); return; }
    const pg = ev.target.closest('[data-shpage]');
    if (pg) { SH.page = +pg.dataset.shpage; renderShelves(); return; }
    if (ev.target.closest('#sh-new')) { SH.edit = 'new'; renderShelves(); return; }
    const vb = ev.target.closest('[data-shview]');
    if (vb) { setShelfView($('sh-view').dataset.key || SH.tab, vb.dataset.shview); return; }
    const tab = ev.target.closest('button.sh-tab');
    if (tab) {
      const changedShelf = SH.tab !== tab.dataset.shelf;
      SH.tab = tab.dataset.shelf;
      SH.page = 0;
      SH.edit = null;
      if (changedShelf) renderRemember(true);
      renderShelves();
      return;
    }
    const notebook = ev.target.closest('[data-open-pad]');
    if (notebook) {
      NB.view = 'pads';
      PADV.query = '';
      PADV.open = notebook.dataset.openPad;
      $('search').value = '';
      $('lib-main').scrollTop = 0;
      renderLibrary();
      return;
    }
    const card = ev.target.closest('[data-id]');
    if (!card || (card.matches('.hb') && !ev.target.closest('.hb-go'))) return;
    const e = L.entries.find((x) => x.id === card.dataset.id);
    if (e) openEntry(e);
  };
  $('lib-main').addEventListener('contextmenu', (ev) => {
    const card = ev.target.closest('.book-card, .book-row, .hb'), tab = ev.target.closest('button.sh-tab[data-custom]');
    if (!card && !tab) return;
    ev.preventDefault();
    if (card) bookMenu(card.dataset.id, ev.clientX, ev.clientY); else shelfMenu(tab.dataset.shelf, ev.clientX, ev.clientY);
  });
  $('lib-main').addEventListener('mouseover', (ev) => { const t = ev.target.closest('[data-stk]'); if (t) showStkTip(t); });
  $('lib-main').addEventListener('mouseout', (ev) => { if (ev.target.closest('[data-stk]')) hideStkTip(); });
  $('lib-main').addEventListener('scroll', () => {
    hideStkTip(true);
    if (bookmarkMenuTrigger) closeCtx();
  });
  $('stk-tip').addEventListener('mouseenter', () => clearTimeout(stkHide));
  $('stk-tip').addEventListener('mouseleave', () => hideStkTip());
  $('stk-tip').onclick = (ev) => { const b = ev.target.closest('[data-stkopen]'); if (b) openSticker(b.dataset.stkopen, b.dataset.item); };
  $('ctx-menu').onclick = (ev) => { const b = ev.target.closest('[data-act]'); if (b) shelfAct(b); };
  $('ctx-menu').addEventListener('keydown', (ev) => {
    if (bookmarkMenuTrigger && ev.key === 'Escape') {
      ev.stopPropagation();
      const trigger = bookmarkMenuTrigger;
      closeCtx();
      trigger.focus({ preventScroll: true });
      return;
    }
    if (ev.target.id !== 'cx-new') return;
    ev.stopPropagation();
    if (ev.key === 'Enter') { newShelf(ev.target.value, ev.target.dataset.book); closeCtx(); renderLibrary(); }
    else if (ev.key === 'Escape') closeCtx();
  });
  document.addEventListener('mousedown', (ev) => { if (!$('ctx-menu').hidden && !ev.target.closest('#ctx-menu, [data-more], [data-cover-bookmark]')) closeCtx(); });
  $('sh-tabs').addEventListener('keydown', (ev) => {
    if (ev.target.id !== 'sh-input') return;
    ev.stopPropagation();
    if (ev.key === 'Enter') shelfInputDone(ev.target, true); else if (ev.key === 'Escape') shelfInputDone(ev.target, false);
  });
  $('sh-tabs').addEventListener('focusout', (ev) => { if (ev.target.id === 'sh-input' && SH.edit) shelfInputDone(ev.target, true); });
  // полка листается страницами: колесо мыши (если главная не прокручивается сама) и стрелки
  let shWheel = 0, shLock = 0;
  $('lib-main').addEventListener('wheel', (ev) => {
    const m = $('lib-main');
    if (NB.view === 'notebook' || $('shelves').hidden || SH.pages < 2 || m.scrollHeight > m.clientHeight + 2 || !$('ctx-menu').hidden) return;
    shWheel += ev.deltaMode === 1 ? ev.deltaY * 30 : ev.deltaY;
    if (Date.now() < shLock || Math.abs(shWheel) < 40) return;
    shelfTurn(shWheel > 0 ? 1 : -1); shWheel = 0; shLock = Date.now() + 260;
  }, { passive: true });
  window.addEventListener('resize', debounce(() => { if (reader.hidden && !$('shelves').hidden) renderShelves(); }, 150));
  $('lib-main').addEventListener('scroll', () => document.querySelector('.lib-header').classList.toggle('scrolled', $('lib-main').scrollTop > 4));

  // читалка — верхняя панель
  $('btn-back').onclick = () => closeBook(false);
  $('btn-toc').onclick = () => openToc('toc');
  $('btn-bookmark').onclick = toggleBookmark;
  $('btn-fullscreen').onclick = toggleFullscreen;
  $('btn-search').onclick = () => {
    closePanels(); $('search-drawer').hidden = false; $('scrim').hidden = false;
    clearTimeout(searchFocusTimer);
    searchFocusTimer = setTimeout(() => { if ($('search-drawer').hidden) return; $('book-search').focus(); $('book-search').select(); }, 50);
  };
  // для больших книг — чуть дольше ждём окончания набора и ищем от 3 букв (Enter ищет сразу)
  $('book-search').oninput = () => {
    clearTimeout(searchTimer);
    const q = $('book-search').value.trim();
    const large = R.book?.totalLen > 1500000;
    if (q.length < (large ? 3 : 2)) return runSearch('');
    searchTimer = setTimeout(() => runSearch(q), large ? 550 : 250);
  };
  $('book-search').addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter') return;
    ev.preventDefault(); ev.stopPropagation();
    runSearch($('book-search').value);
    if (R.searchRes && R.searchRes.length) { pushHistory(); searchStep(ev.shiftKey ? -1 : 1); }
  });
  $('search-results').onclick = (ev) => {
    const b = ev.target.closest('[data-i]'); if (!b) return;
    R.searchIdx = +b.dataset.i;
    closePanels(); pushHistory(); gotoSearchResult(R.searchRes[+b.dataset.i]);
  };
  $('btn-settings').onclick = (ev) => {
    ev.stopPropagation();
    const open = $('settings').hidden;
    closePanels();
    if (open) { syncSettings(); $('settings').hidden = false; $('btn-settings').classList.add('active'); showUi(true); }
  };
  $('scrim').onclick = closePanels;
  $('drawer-tabs').onclick = (ev) => { const b = ev.target.closest('button'); if (b) switchDrawerTab(b.dataset.tab); };
  $('toc-list').onclick = (ev) => {
    const b = ev.target.closest('[data-i]'); if (!b) return;
    const t = R.book.toc[+b.dataset.i];
    closePanels(); dropBackPill();
    goTo(t.ch, t.anchor ? { anchor: t.anchor } : { page: 0 });
  };
  $('bm-list').onclick = (ev) => {
    const del = ev.target.closest('[data-del]');
    if (del) { const l = bookmarks(); l.splice(+del.dataset.del, 1); setBookmarks(l); renderBookmarks(); updateBookmarkFlag(); return; }
    const b = ev.target.closest('[data-i]'); if (!b) return;
    const bm = bookmarks()[+b.dataset.i];
    closePanels(); goTo(bm.ch, { off: bm.off, keepOff: true });
  };

  // настройки
  $('settings').addEventListener('click', (ev) => {
    ev.stopPropagation();
    const t = ev.target.closest('button');
    if (!ev.target.closest('.font-pick')) closeFontMenu();
    if (!t) return;
    if (t.dataset.tab) { S.setTab = t.dataset.tab; saveSettings(); syncSettings(); }
    else if (t.dataset.padSetting) changePadOption(t.dataset.padSetting, t.dataset.v);
    else if (t.id === 'font-btn') { const open = $('font-list').hidden; $('font-list').hidden = !open; t.classList.toggle('open', open); }
    else if (t.id === 'snd-chip') { const order = ['soft', 'loud', 'off']; changeSetting('sound', order[(order.indexOf(S.sound) + 1) % 3]); if (S.sound !== 'off') turnSound(S.flip === 'curl' ? 'curl' : S.flip === 'turn' ? 'turn' : 'slide', 0.66, true); }
    else if (t.parentNode.id === 'set-auto') { const v = t.dataset.v === 'off' ? 'off' : +t.dataset.v; if (v !== 'off') S.autoLast = v; AUTO.paused = false; changeSetting('auto', v); }
    else if (t.dataset.theme) changeSetting('theme', t.dataset.theme);
    else if (t.dataset.font) { changeSetting('font', t.dataset.font); closeFontMenu(); }
    else if (t.parentNode.id === 'set-lh') changeSetting('lh', +t.dataset.v);
    else if (t.parentNode.id === 'set-width') changeSetting('width', +t.dataset.v);
    else if (t.parentNode.id === 'set-focus') changeSetting('focus', t.dataset.v);
    else if (t.parentNode.id === 'set-flip') { changeSetting('flip', t.dataset.v); S.anim = S.flip !== 'off'; saveSettings(); }
    else if (t.parentNode.id === 'set-cols') changeSetting('cols', t.dataset.v === 'auto' || t.dataset.v === 'scroll' ? t.dataset.v : +t.dataset.v);
    else if (t.id === 'font-inc') fontStep(1);
    else if (t.id === 'font-dec') fontStep(-1);
  });
  function closeFontMenu() { $('font-list').hidden = true; $('font-btn').classList.remove('open'); }
  $('set-justify').onchange = (e) => changeSetting('justify', e.target.checked);
  $('set-hyph').onchange = (e) => changeSetting('hyph', e.target.checked);
  $('set-typo').onchange = (e) => changeSetting('typo', e.target.checked);
  $('set-keep-awake').closest('label').hidden = !native?.setReadingKeepAwake;
  $('set-keep-awake').onchange = (e) => changeSetting('keepAwake', e.target.checked);
  $('set-remember').onchange = (e) => changeSetting('remember', e.target.checked);
  $('set-guide').onchange = (e) => setGuide(e.target.checked);
  document.addEventListener('click', (ev) => {
    if (!$('settings').hidden && !ev.target.closest('#settings') && !ev.target.closest('#btn-settings')) { $('settings').hidden = true; $('btn-settings').classList.remove('active'); }
    if (!$('note-pop').hidden && !ev.target.closest('#note-pop') && !ev.target.closest('a.noteref')) $('note-pop').hidden = true;
  });

  // листание мышью: клик у левого/правого края листает, но ссылки и сноски — в приоритете
  // зоны листания — только поля слева и справа от текста (плюс узкая полоска у края текста)
  const zoneOf = (x) => {
    const sr = stage.getBoundingClientRect(), vr = textRect();
    const l = vr.left - sr.left, r = vr.right - sr.left;
    return x < l - 2 ? 'l' : x > r + 2 ? 'r' : '';
  };
  let downAt = null;
  stage.addEventListener('mousedown', (ev) => { downAt = { x: ev.clientX, y: ev.clientY, t: Date.now() }; });
  // листание кликом — только если мышь не тянули (иначе это выделение текста)
  const plainClick = (ev) => downAt && Math.abs(ev.clientX - downAt.x) + Math.abs(ev.clientY - downAt.y) < 6 && Date.now() - downAt.t < 600;
  // курсор прячется, пока читаете (и после листания клавишами), и появляется только при движении мыши
  let lastMouse = null, cursorTimer = null;
  const hideCursor = () => { clearTimeout(cursorTimer); reader.classList.add('no-cursor'); };
  reader.addEventListener('mousemove', (ev) => {
    const moved = !lastMouse || Math.abs(ev.screenX - lastMouse[0]) + Math.abs(ev.screenY - lastMouse[1]) > 3;
    lastMouse = [ev.screenX, ev.screenY];
    if (!moved) return;
    reader.classList.remove('no-cursor');
    clearTimeout(cursorTimer);
    cursorTimer = setTimeout(() => { if (!anyPanel()) hideCursor(); }, 2000);
  });
  document.addEventListener('keydown', () => { if (!reader.hidden && !anyPanel()) hideCursor(); });
  stage.addEventListener('mousemove', (ev) => {
    const z = ev.target.closest('a') ? '' : zoneOf(ev.clientX - stage.getBoundingClientRect().left);
    stage.classList.toggle('zone-l', z === 'l'); stage.classList.toggle('zone-r', z === 'r');
  });
  stage.addEventListener('click', (ev) => {
    if (ev.target.closest('#book-end')) return;
    const im = ev.target.closest('img, image');
    if (im && flow.contains(im) && !String(window.getSelection()) && plainClick(ev) && !anyPanel() && zoomable(im)) { ev.preventDefault(); openZoom(im); return; }
    const a = ev.target.closest('a');
    if (a && flow.contains(a)) {
      ev.preventDefault();
      if (a.classList.contains('noteref')) { showNote(a, ev.clientX, ev.clientY); return; }
      if (a.classList.contains('internal')) {
        const { ch, anchor } = linkTarget(a);
        if (ch != null) goTo(ch, anchor ? { anchor } : { page: 0 }, true);
        return;
      }
      const href = a.getAttribute('href');
      if (/^https?:/i.test(href)) { if (native) native.openExternal(href); else window.open(href, '_blank', 'noopener'); }
      return;
    }
    if (String(window.getSelection())) return;
    if (window.__popDirty && window.__popDirty()) return; // несохранённая мысль — окошко не закрываем
    if (anyPanel()) { closePanels(); return; }
    const hitQ = quoteAtPoint(ev.clientX, ev.clientY);
    if (hitQ) { openSaved(hitQ, [{ left: ev.clientX - 1, right: ev.clientX + 1, top: ev.clientY - 10, bottom: ev.clientY + 10 }]); return; }
    if (!plainClick(ev)) return;
    const z = zoneOf(ev.clientX - stage.getBoundingClientRect().left);
    if (fxOn() && !z) {
      const u = ev.target.closest('.fxu');
      if (u && flow.contains(u) && fxClick(u, ev.clientX, ev.clientY)) return;
    }
    if (z === 'l' && zoneOf(downAt.x - stage.getBoundingClientRect().left) === 'l') { prev(); return; }
    if (z === 'r' && zoneOf(downAt.x - stage.getBoundingClientRect().left) === 'r') { next(); return; }
    showUi(!reader.classList.contains('ui'));
    if (reader.classList.contains('ui')) hideUiSoon();
  });

  let wheelAcc = 0, wheelLock = 0;
  flow.addEventListener('copy', (ev) => {
    const t = String(window.getSelection()).replace(/[\u00ad\u200b]/g, '').replace(/\u00a0/g, ' ');
    if (!t) return;
    ev.clipboardData.setData('text/plain', t);
    ev.preventDefault();
  });
  stage.addEventListener('wheel', (ev) => {
    if (!R.book) return;
    const d = Math.abs(ev.deltaY) > Math.abs(ev.deltaX) ? ev.deltaY : ev.deltaX;
    // «Абзац»: колесо переводит фокус по абзацам (и само листает, когда абзацы на странице кончились)
    if (fxOn()) {
      ev.preventDefault();
      if (Math.sign(d) !== Math.sign(wheelAcc)) wheelAcc = 0;
      wheelAcc += ev.deltaMode === 1 ? d * 30 : d;
      const now = Date.now();
      if (now < wheelLock || Math.abs(wheelAcc) < 50) return;
      fxStep(wheelAcc > 0 ? 1 : -1);
      wheelAcc = 0; wheelLock = now + 170;
      return;
    }
    if (isScroll()) {
      if ((d > 0 && !atEnd()) || (d < 0 && !atStart())) { wheelAcc = 0; return; }
      ev.preventDefault();
      wheelAcc += d;
      if (Date.now() < wheelLock || Math.abs(wheelAcc) < 260) return;
      wheelAcc > 0 ? next() : prev();
      wheelAcc = 0; wheelLock = Date.now() + 700;
      return;
    }
    ev.preventDefault();
    wheelAcc += d;
    const now = Date.now();
    if (now < wheelLock) return;
    if (Math.abs(wheelAcc) >= 30) {
      wheelAcc > 0 ? next() : prev();
      wheelAcc = 0; wheelLock = now + 280;
    }
  }, { passive: false });

  // свайпы (сенсорные экраны)
  let touchX = null;
  stage.addEventListener('touchstart', (e) => { touchX = e.touches[0].clientX; }, { passive: true });
  stage.addEventListener('touchend', (e) => {
    if (touchX == null || isScroll()) return;
    const dx = e.changedTouches[0].clientX - touchX; touchX = null;
    if (Math.abs(dx) > 50) (dx < 0 ? next : prev)();
  });

  reader.addEventListener('mousemove', (ev) => {
    mouseY = ev.clientY;
    if (nearEdge()) { showUi(true); hideUiSoon(); }
  });
  // мышь ушла из окна (например, к заголовку Windows) — край больше не держит панели
  document.documentElement.addEventListener('mouseleave', () => { mouseY = null; if (!reader.hidden && reader.classList.contains('ui')) hideUiSoon(800); });

  // клавиатура
  document.addEventListener('keydown', (ev) => {
    if (sharePreview.open || rememberDialog.open || document.querySelector('.reader-choice[open]')) return;
    if (ev.key === 'F1') { ev.preventDefault(); toggleHelp(); return; }
    if (!$('help').hidden) { if (ev.key === 'Escape') { ev.preventDefault(); toggleHelp(false); } return; }
    if (!zoomEl.hidden) {
      ev.preventDefault();
      if (ev.key === 'Escape') closeZoom();
      else if (ev.key === '+' || ev.key === '=' || ev.code === 'NumpadAdd') zoomBy(1.4);
      else if (ev.key === '-' || ev.code === 'NumpadSubtract') zoomBy(1 / 1.4);
      else if (ev.key === '0') zoomFit();
      return;
    }
    const typing = ev.target.matches('input, textarea');
    if (reader.hidden) {
      if ((NB.view === 'pads' || NB.view === 'archive') && PADV.spread && $('ctx-menu').hidden && $('lib-settings').hidden && $('tags-pop').hidden) {
        const editing = (typing && !ev.target.matches('.pad-spread textarea[readonly]')) || ev.target.isContentEditable;
        if (ev.key === 'Escape' && !editing) { ev.preventDefault(); if (NB.view === 'archive') closeArchivedPad(); else closePadSpread(); return; }
        if (!editing && !ev.shiftKey && !ev.ctrlKey && !ev.altKey && !ev.metaKey && ['ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown'].includes(ev.key)) {
          ev.preventDefault(); PADV.spread.move(ev.key === 'ArrowRight' || ev.key === 'PageDown' ? 2 : -2); return;
        }
      }
      if (ev.key === 'Escape' && !$('ctx-menu').hidden) { closeCtx(); return; }
      if (!typing && !$('shelves').hidden && $('ctx-menu').hidden && $('lib-settings').hidden && (ev.key === 'ArrowRight' || ev.key === 'PageDown' || ev.key === 'ArrowLeft' || ev.key === 'PageUp')) {
        if (shelfTurn(ev.key === 'ArrowRight' || ev.key === 'PageDown' ? 1 : -1)) ev.preventDefault();
        return;
      }
      if (ev.key === 'Escape' && (!$('lib-settings').hidden || !$('tags-pop').hidden)) { $('lib-settings').hidden = true; $('tags-pop').hidden = true; $('btn-lib-settings').classList.remove('active'); return; }
      if ((ev.ctrlKey || ev.metaKey) && ev.code === 'KeyF' || ev.key === '/' && !typing) { ev.preventDefault(); $('search').focus(); $('search').select(); }
      if (ev.key === 'Escape' && !typing && isFs) { exitFullscreen(); return; }
      if (ev.key === 'F11') { ev.preventDefault(); toggleFullscreen(); return; }
      if (ev.key === 'Escape' && typing) { ev.target.value = ''; if (NB.view === 'notebook') NB.query = ''; else if (NB.view === 'pads') PADV.query = ''; else if (NB.view === 'archive') ARCH.query = ''; else L.query = ''; renderLibrary(); ev.target.blur(); }
      return;
    }
    if (ev.key === 'Escape') {
      if (!$('font-list').hidden) { closeFontMenu(); return; }
      if (window.__popDirty && window.__popDirty()) { window.__confirmLeave(); return; }
      if (anyPanel() || !$('tags-pop').hidden) { closePanels(); $('tags-pop').hidden = true; showUi(false); }
      else if (padOpen()) closePad();
      else if (String(window.getSelection())) window.getSelection().removeAllRanges();
      else if (isFs) exitFullscreen();
      else if (CSS.highlights && CSS.highlights.has('search')) CSS.highlights.delete('search');
      else closeBook(false);
      return;
    }
    if ((ev.ctrlKey || ev.metaKey) && ev.code === 'KeyF') {
      ev.preventDefault();
      if ($('search-drawer').hidden) $('btn-search').click(); else { $('book-search').focus(); $('book-search').select(); }
      return;
    }
    if (ev.key === 'F3' || ((ev.ctrlKey || ev.metaKey) && ev.code === 'KeyG')) { ev.preventDefault(); searchStep(ev.shiftKey ? -1 : 1); return; }
    if ((ev.ctrlKey || ev.metaKey) && (ev.code === 'Equal' || ev.code === 'NumpadAdd')) { ev.preventDefault(); fontStep(1); return; }
    if ((ev.ctrlKey || ev.metaKey) && (ev.code === 'Minus' || ev.code === 'NumpadSubtract')) { ev.preventDefault(); fontStep(-1); return; }
    if (ev.key === 'F11') { ev.preventDefault(); toggleFullscreen(); return; }
    if ((ev.ctrlKey || ev.metaKey) && ev.code === 'KeyN') { ev.preventDefault(); togglePad(); return; }
    if (typing || ev.target.isContentEditable || (ev.key === ' ' && ev.target.closest('#sel-bar button'))) return;
    switch (ev.key) {
      case 'ArrowDown': ev.preventDefault(); if (fxOn()) fxStep(1); else next(isScroll() ? Math.round(S.size * S.lh * 3) : 0); break;
      case 'ArrowUp': ev.preventDefault(); if (fxOn()) fxStep(-1); else prev(isScroll() ? Math.round(S.size * S.lh * 3) : 0); break;
      case 'ArrowRight': case 'PageDown': ev.preventDefault(); next(); break;
      case 'ArrowLeft': case 'PageUp': ev.preventDefault(); prev(); break;
      case ' ': ev.preventDefault(); if (autoOn()) autoToggle(); break; // пробел — только пауза автопрокрутки
      case 'Home': ev.preventDefault(); goTo(R.ch, { page: 0 }); break;
      case 'End': ev.preventDefault(); if (isScroll()) viewport.scrollTop = viewport.scrollHeight; else setPage(R.pages - 1, false); afterMove(); break;
      default:
        if (ev.ctrlKey || ev.altKey || ev.metaKey) return;
        if (ev.code === 'KeyT') openToc('toc');
        else if (ev.code === 'KeyB') toggleBookmark();
        else if (ev.code === 'KeyN') { ev.preventDefault(); openPad(); }
        else if (ev.code === 'KeyF') toggleFullscreen();
    }
  });

  window.addEventListener('resize', () => { if (FLIP.key) dropClones(); });
  window.addEventListener('resize', debounce(() => { if (!reader.hidden) relayout(); }, 120));

  // перетаскивание файла в окно
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    const f = e.dataTransfer.files[0];
    if (!f || !/\.(fb2|epub|zip)$/i.test(f.name)) return;
    if (native && native.pathOf) { const p = await native.pathOf(f); if (p) return openPath(p); }
    const entry = { name: f.name, size: f.size, mtime: f.lastModified, file: f };
    if (!await identifyOpenedBook(entry)) return;
    if (!L.entries.some((x) => x.id === entry.id)) L.entries.push(entry);
    openEntry(entry);
  });

  // ============================================================
  //        Выделение текста: перевод · значение · цитата
  // ============================================================
  const selBar = $('sel-bar'), infoCard = $('info-card'), quotePop = $('quote-pop');
  const qpShare = $('qp-export');
  let quoteRects = null;
  let menuSelection = null;
  const ZW_RE = /[­​-‏⁠﻿]/g;
  const normalizeQuoteText = (text) => text.replace(ZW_RE, '').split(/\n+/)
    .map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');

  // логическое смещение точки (узел, позиция) от начала главы
  function logAt(container, offset) {
    const r = document.createRange();
    r.setStart(flow, 0);
    try { r.setEnd(container, offset); } catch (e) { return 0; }
    return r.toString().replace(SHY, '').length;
  }
  function currentSelection() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    const rg = sel.getRangeAt(0);
    if (!flow.contains(rg.commonAncestorContainer)) return null;
    const raw = sel.toString().replace(ZW_RE, '');
    const text = normalizeQuoteText(raw);
    if (!text) return null;
    let off = logAt(rg.startContainer, rg.startOffset);
    let end = logAt(rg.endContainer, rg.endOffset);
    // без пробелов по краям
    const lead = raw.replace(SHY, '').match(/^\s*/)[0].length, trail = raw.replace(SHY, '').match(/\s*$/)[0].length;
    off += lead; end -= trail;
    return { range: rg, text, off, len: Math.max(1, end - off) };
  }
  // видимые прямоугольники выделения (в листании часть может быть за краем)
  function visibleRects(rg) {
    const vr = viewport.getBoundingClientRect();
    return Array.from(rg.getClientRects()).filter((r) => r.width > 0 && r.right > vr.left + 2 && r.left < vr.right - 2 && r.bottom > vr.top && r.top < vr.bottom);
  }
  function placeNear(el, rects, below) {
    el.hidden = false;
    const w = el.offsetWidth, h = el.offsetHeight;
    const first = rects[0], last = rects[rects.length - 1];
    const cx = below ? (last.left + last.right) / 2 : (first.left + first.right) / 2;
    let left = Math.min(window.innerWidth - w - 12, Math.max(12, cx - w / 2));
    let top = below ? last.bottom + 12 : first.top - h - 10;
    if (top < 64) top = last.bottom + 12;
    if (top + h > window.innerHeight - 12) top = Math.max(12, first.top - h - 10);
    if (el === quotePop || el === selBar) top = Math.max(12, Math.min(top, window.innerHeight - h - 12));
    if (el === quotePop) el.style.setProperty('--quote-pop-left', left + 'px');
    else el.style.left = left + 'px';
    el.style.top = top + 'px';
  }
  function sameSelection(a, b) { return !!a && !!b && a.off === b.off && a.len === b.len && a.text === b.text; }
  function showSelBar() {
    const s = currentSelection();
    if (!s) { hideSelBar(); return; }
    const rects = visibleRects(s.range);
    if (!rects.length) { hideSelBar(); return; }
    if (!sameSelection(s, menuSelection) || R.book !== menuSelection.book || R.ch !== menuSelection.ch) {
      menuSelection = { off: s.off, len: s.len, text: s.text, book: R.book, ch: R.ch };
      $('sel-status').textContent = '';
    }
    placeNear(selBar, rects, false);
  }
  function hideSelBar() { selBar.hidden = true; menuSelection = null; $('sel-status').textContent = ''; }
  function positionQuotePop() {
    if (!quotePop.hidden && quoteRects) placeNear(quotePop, quoteRects, true);
  }
  const quoteResize = new ResizeObserver(positionQuotePop);
  quoteResize.observe(quotePop);
  flow.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    if (!currentSelection()) return;
    showSelBar();
  });
  flow.addEventListener('pointerdown', (event) => {
    PADE?.rememberCaret?.();
    if (event.button === 0) hideSelBar();
  });
  document.addEventListener('selectionchange', (event) => {
    PADE?.rememberCaret?.(event);
    const s = window.getSelection();
    if (!s || s.isCollapsed) hideSelBar();
  });
  viewport.addEventListener('scroll', hideSelBar);
  window.addEventListener('resize', () => { if (!selBar.hidden) showSelBar(); positionQuotePop(); });
  selBar.addEventListener('mousedown', (ev) => ev.preventDefault()); // не сбрасывать выделение

  selBar.addEventListener('click', async (ev) => {
    const b = ev.target.closest('button'); if (!b) return;
    const s = currentSelection(); if (!s) return;
    if (b.dataset.act === 'share') {
      const selectedBook = R.book, chapter = R.ch;
      const range = s.range.cloneRange();
      $('sel-status').textContent = '';
      const result = await previewQuoteCard(s.text, b, null, () => {
        if (reader.hidden || selectedBook !== R.book || chapter !== R.ch || !flow.contains(range.commonAncestorContainer)) return;
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        showSelBar();
      });
      if (selBar.hidden || selectedBook !== R.book || chapter !== R.ch || !sameSelection(s, currentSelection())) return;
      if (result?.error) {
        $('sel-status').textContent = result.error;
        showSelBar();
      }
      return;
    }
    hideSelBar();
    if (b.dataset.act === 'pad-link') {
      showNotebookLinkName(s);
      return;
    }
    const rects = visibleRects(s.range);
    if (b.dataset.act === 'translate') showTranslation(s.text, rects, R.book);
    else if (b.dataset.act === 'meaning') showMeaning(s.text, rects, R.book);
    else if (b.dataset.act === 'quote') startDraft(s, rects);
  });

  // ---------- сеть ----------
  const NET_WAIT = 15000;
  const withTimeout = (p, ms) => Promise.race([p, new Promise((res) => setTimeout(() => res({ ok: false, status: 0, timeout: true, text: '' }), ms))]);
  async function netJson(url) {
    let r;
    if (native && native.netGet) r = await withTimeout(native.netGet(url), NET_WAIT);
    else {
      try {
        const x = await fetch(url, { signal: AbortSignal.timeout ? AbortSignal.timeout(NET_WAIT) : undefined });
        r = { ok: x.ok, status: x.status, text: await x.text() };
      } catch (e) { r = { ok: false, status: 0, timeout: !!e && e.name === 'TimeoutError', text: '' }; }
    }
    if (!r || !r.ok) {
      const e = new Error(r && r.timeout ? 'сервер не ответил вовремя' : r && r.status ? 'HTTP ' + r.status : 'нет связи');
      e.offline = !(r && (r.status || r.timeout)); e.status = (r && r.status) || 0;
      throw e;
    }
    try { return JSON.parse(r.text); } catch (e) { throw new Error('непонятный ответ сервера'); }
  }
  const openUrl = (u) => { if (native) native.openExternal(u); else window.open(u, '_blank', 'noopener'); };
  const langName = (code) => { try { return new Intl.DisplayNames(['ru'], { type: 'language' }).of(code) || code; } catch (e) { return code; } };
  const cardLoading = (title) => '<div class="ic-head"><span class="ic-kicker">' + title + '</span></div><div class="ic-loading"><div class="spinner"></div></div>';
  const cardError = (err) => '<div class="ic-empty">' + (err && err.offline ? 'Нет подключения к интернету' : 'Не удалось получить ответ' + (err && err.message ? ' (' + esc(err.message) + ')' : '')) + '</div>';
  function openCard(html, rects) {
    infoCard.hidden = false;
    $('ic-body').innerHTML = html;
    placeNear(infoCard, rects, true);
    infoCard.dataset.anchor = JSON.stringify(rects.map((r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom })));
  }
  function refreshCard(html) {
    $('ic-body').innerHTML = html;
    try { placeNear(infoCard, JSON.parse(infoCard.dataset.anchor), true); } catch (e) { /* ок */ }
  }

  // ---------- перевод (Google) ----------
  async function gtx(text, tl) {
    const url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=' + encodeURIComponent(tl) +
      '&dt=t&dt=bd&dj=1&q=' + encodeURIComponent(text.slice(0, 4500));
    const d = await netJson(url);
    return {
      src: d.src || '',
      text: (d.sentences || []).map((x) => x.trans || '').join(''),
      dict: (d.dict || []).map((x) => ({ pos: x.pos, terms: (x.terms || []).slice(0, 6) })),
      tl,
    };
  }
  async function showTranslation(text, rects, source) {
    const token = (R.cardToken = Math.random());
    openCard(cardLoading('Перевод'), rects);
    try {
      const tl = S.lang || 'ru';
      let t = await gtx(text, tl);
      // текст уже на нужном языке — переводим на английский (или на русский)
      if (t.src && t.src.split('-')[0] === tl.split('-')[0]) t = await gtx(text, tl === 'ru' ? 'en' : 'ru');
      if (token !== R.cardToken) return;
      const gUrl = 'https://translate.google.com/?sl=' + encodeURIComponent(t.src || 'auto') + '&tl=' + encodeURIComponent(t.tl) + '&text=' + encodeURIComponent(text.slice(0, 4500)) + '&op=translate';
      refreshCard('<div class="ic-head"><span class="ic-kicker">' + esc(langName(t.src || 'auto')) + ' → ' + esc(langName(t.tl)) + '</span></div>' +
        '<div class="ic-main">' + esc(t.text).replace(/\n/g, '<br>') + '</div>' +
        (t.dict.length ? '<div class="ic-dict">' + t.dict.map((d) => '<div><span class="ic-pos">' + esc(d.pos) + '</span> ' + esc(d.terms.join(', ')) + '</div>').join('') + '</div>' : '') +
        '<div class="ic-foot"><button class="link-btn" data-url="' + esc(gUrl) + '">Открыть в Google Переводчике ↗</button></div>');
      if (t.text) offerPadResult(source, text, t.text);
    } catch (err) {
      if (token === R.cardToken) refreshCard('<div class="ic-head"><span class="ic-kicker">Перевод</span></div>' + cardError(err));
    }
  }

  // ---------- значение (Викисловарь + Википедия) ----------
  function wiktMeanings(extract, isLatin) {
    const lines = extract.split('\n');
    const head = (l) => { const m = l.match(/^(=+)\s*(.*?)\s*=+\s*$/); return m ? { lvl: m[1].length, title: m[2] } : null; };
    const want = isLatin ? ['Английский', 'Латинский', 'Французский', 'Немецкий'] : ['Русский'];
    let langLvl = 0, inLang = false, inMeaning = false;
    const out = [];
    for (const l of lines) {
      const h = head(l);
      if (h) {
        if (want.some((w) => h.title.startsWith(w))) { inLang = true; langLvl = h.lvl; inMeaning = false; continue; }
        if (inLang && h.lvl <= langLvl && !/^\S+\s+(I|II|III|IV|V|\d)\b/.test(h.title) && !want.some((w) => h.title.startsWith(w))) { if (out.length) break; inLang = false; }
        inMeaning = inLang && /^Значени/.test(h.title);
        continue;
      }
      if (!inMeaning) continue;
      let t = l.replace(/^[#*:\s]+/, '').split('◆')[0].trim();
      t = t.replace(/\s+/g, ' ').replace(/[;,]\s*$/, '');
      if (t.length < 2 || /^Отсутству|^\?/.test(t)) continue;
      out.push(t);
      if (out.length >= 6) break;
    }
    return out;
  }
  async function wiktionary(word) {
    const isLatin = /^[a-z]/i.test(word);
    const api = 'https://ru.wiktionary.org/w/api.php?format=json&origin=*&formatversion=2';
    const fetchPage = async (title) => {
      const d = await netJson(api + '&action=query&prop=extracts&explaintext=1&exsectionformat=wiki&redirects=1&titles=' + encodeURIComponent(title));
      const pg = d && d.query && d.query.pages && d.query.pages[0];
      return pg && !pg.missing && !pg.invalid && pg.extract ? { title: pg.title, extract: pg.extract } : null;
    };
    const lower = word.toLowerCase();
    const tried = new Set();
    const tryTitle = async (t) => {
      if (!t || tried.has(t)) return null;
      tried.add(t);
      const pg = await fetchPage(t);
      const means = pg ? wiktMeanings(pg.extract, isLatin) : [];
      return means.length ? { title: pg.title, means, url: 'https://ru.wiktionary.org/wiki/' + encodeURIComponent(pg.title) } : null;
    };
    // «безмятежным» → «безмятежный»; имена собственные («Москва») — с заглавной
    let r = (await tryTitle(lower)) || (await tryTitle(word));
    if (r) return r;
    // словоформа — ищем словарную форму (в статьях Викисловаря есть таблицы со всеми формами)
    const s = await netJson(api + '&action=query&list=search&srlimit=6&srprop=&srsearch=' + encodeURIComponent(lower));
    const stem = lower.replace(/ё/g, 'е').slice(0, 3);
    const cands = ((s && s.query && s.query.search) || []).map((x) => x.title)
      .filter((t) => !t.includes(':') && t.toLowerCase().replace(/ё/g, 'е').slice(0, 3) === stem);
    for (const c of cands.slice(0, 3)) { r = await tryTitle(c); if (r) return r; }
    return null;
  }
  // текст введения статьи без ударений, сносок и пустых скобок
  const cleanExtract = (t) => String(t || '').replace(/[\u0300\u0301]/g, '').replace(/\[\d+\]/g, '').replace(/[;,]?\s*произношение(\s*\(инф\.\))?/g, '')
    .replace(/\((?:\s*[,;]?\s*)\)/g, '').replace(/[ \t]+/g, ' ').replace(/ ([,.;:])/g, '$1').trim();
  async function wikipedia(query, lang) {
    const base = 'https://' + lang + '.wikipedia.org';
    // одним запросом: введение, картинка, «неоднозначность», краткое описание; перенаправления — сразу
    const page = async (title) => {
      const d = await netJson(base + '/w/api.php?action=query&format=json&formatversion=2&origin=*&redirects=1' +
        '&prop=extracts|pageimages|pageprops|description&exintro=1&explaintext=1&exchars=1200&piprop=thumbnail&pithumbsize=250&ppprop=disambiguation' +
        '&titles=' + encodeURIComponent(title));
      const pg = d && d.query && d.query.pages && d.query.pages[0];
      if (!pg || pg.missing || pg.invalid) return null;
      const disamb = !!(pg.pageprops && 'disambiguation' in pg.pageprops);
      const extract = cleanExtract(pg.extract);
      if (!extract && !disamb) return null;
      const thumb = pg.thumbnail && pg.thumbnail.source ? String(pg.thumbnail.source).replace(/^\/\//, 'https://').replace(/^http:/, 'https:') : '';
      return { title: pg.title, desc: pg.description || '', extract, thumb: /^https:\/\/upload\.wikimedia\.org\//.test(thumb) ? thumb : '',
        disamb, url: base + '/wiki/' + encodeURIComponent(pg.title.replace(/ /g, '_')) };
    };
    const exact = await page(query);
    if (exact) return exact;
    // точного названия нет — ближайшее по поиску
    const os = await netJson(base + '/w/api.php?action=opensearch&format=json&origin=*&limit=1&namespace=0&redirects=resolve&search=' + encodeURIComponent(query));
    const title = Array.isArray(os) && os[1] && os[1][0];
    return title && title !== query ? page(title) : null;
  }
  // картинка: в программе — через главный процесс (data: URL), в веб-версии — прямой адрес
  const thumbCache = new Map();
  async function loadThumb(url) {
    if (!url) return '';
    if (!(native && native.netImage)) return url;
    if (thumbCache.has(url)) return thumbCache.get(url);
    let d = '';
    try { d = (await withTimeout(native.netImage(url), NET_WAIT)) || ''; } catch (e) { d = ''; }
    if (typeof d !== 'string' || !/^data:image\/(jpeg|png|gif|webp);base64,/.test(d)) d = '';
    if (d) { thumbCache.set(url, d); if (thumbCache.size > 40) thumbCache.delete(thumbCache.keys().next().value); }
    return d;
  }
  const meaningCache = new Map();
  let lastMeaning = null;
  async function showMeaning(text, rects, source) {
    const token = (R.cardToken = Math.random());
    lastMeaning = { text, rects, source };
    // без ударений (за\u0301мок), мягких переносов, неразрывных пробелов и знаков по краям
    const q = text.replace(/[\u0300\u0301\u00ad\u200b-\u200f\u2060\ufeff]/g, '').replace(/[\s\u00a0]+/g, ' ')
      .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').slice(0, 120).trim();
    openCard(cardLoading('Значение'), rects);
    if (!q) { refreshCard('<div class="ic-head"><span class="ic-kicker">Значение</span></div><div class="ic-empty">Выделите слово или название</div>'); return; }
    const words = q.split(' ').length;
    const isLatin = /^[\p{Script=Latin}\s\d'’-]+$/u.test(q);
    const dictFirst = words === 1 && q === q.toLowerCase();
    const cached = meaningCache.get(q);
    let dict = cached ? cached.dict : null, wiki = cached ? cached.wiki : null, errDict = null, errWiki = null, img = '';
    const render = (done) => {
      if (token !== R.cardToken) return;
      const parts = [];
      const dictHtml = dict ? '<div class="ic-sec"><div class="ic-kicker">Викисловарь</div><div class="ic-word">' + esc(dict.title) + '</div><ol class="ic-means">' +
        dict.means.map((m) => '<li>' + esc(m) + '</li>').join('') + '</ol><button class="link-btn" data-url="' + esc(dict.url) + '">Открыть статью ↗</button></div>' : '';
      const ext = wiki ? (wiki.extract.length > 700 ? wiki.extract.slice(0, 700).replace(/\s\S*$/, '') + '…' : wiki.extract) : '';
      const wikiHtml = !wiki ? '' : wiki.disamb
        ? '<div class="ic-sec"><div class="ic-kicker">Википедия</div><div class="ic-word">' + esc(wiki.title) + '</div>' +
          '<div class="ic-desc">У этого слова несколько значений — выберите нужное в Википедии</div>' +
          '<button class="link-btn" data-url="' + esc(wiki.url) + '">Список значений ↗</button></div>'
        : '<div class="ic-sec"><div class="ic-kicker">Википедия</div>' + (img ? '<img class="ic-thumb" src="' + esc(img) + '" alt="">' : '') +
          '<div class="ic-word">' + esc(wiki.title) + '</div>' + (wiki.desc ? '<div class="ic-desc">' + esc(wiki.desc) + '</div>' : '') +
          '<p class="ic-extract">' + esc(ext) + '</p>' +
          '<button class="link-btn" data-url="' + esc(wiki.url) + '">Читать в Википедии ↗</button></div>';
      if (dictFirst) parts.push(dictHtml, wikiHtml); else parts.push(wikiHtml, dictHtml);
      let html = parts.filter(Boolean).join('');
      const err = errDict || errWiki;
      if (!done) html += '<div class="ic-loading small"><div class="spinner"></div></div>';
      else if (!html) {
        html = '<div class="ic-head"><span class="ic-kicker">Значение</span></div>' +
          (err ? cardError(err) + '<div class="ic-foot"><button class="link-btn" data-retry="1">Попробовать ещё раз</button></div>'
            : '<div class="ic-empty">Ничего не нашлось для «' + esc(q) + '»</div>');
      } else if (err && !(dict && wiki)) {
        html += '<div class="ic-empty small">' + (errDict ? 'Викисловарь сейчас не ответил' : 'Википедия сейчас не ответила') + (err.offline ? '' : ' (' + esc(err.message) + ')') + '</div>';
      }
      refreshCard(html);
      if (done) offerPadResult(source, text, dict?.means.join('\n') || ext);
    };
    const showImg = async () => {
      if (!wiki || wiki.disamb || !wiki.thumb) return;
      const d = await loadThumb(wiki.thumb);
      if (d && token === R.cardToken) { img = d; render(!pending); }
    };
    let pending = true;
    if (cached) { pending = false; render(true); showImg(); return; }
    const tasks = [];
    if (words <= 3) tasks.push(wiktionary(q).then((x) => { dict = x; render(false); }).catch((e) => { errDict = e; }));
    tasks.push(wikipedia(q, 'ru').then(async (x) => { wiki = x || (isLatin ? await wikipedia(q, 'en') : null); render(false); showImg(); }).catch((e) => { errWiki = e; }));
    await Promise.all(tasks);
    // словоформа без статьи в Википедии — пробуем словарную форму («кошкой» → «Кошка»)
    if (!wiki && !errWiki && dict && dict.title.toLowerCase() !== q.toLowerCase()) {
      try { wiki = await wikipedia(dict.title, 'ru'); showImg(); } catch (e) { /* ок: словарь уже есть */ }
    }
    pending = false;
    if (!errDict && !errWiki && (dict || wiki)) { meaningCache.set(q, { dict, wiki }); if (meaningCache.size > 100) meaningCache.delete(meaningCache.keys().next().value); }
    render(true);
  }
  infoCard.addEventListener('click', (ev) => {
    const r = ev.target.closest('[data-retry]');
    if (r && lastMeaning) showMeaning(lastMeaning.text, lastMeaning.rects, lastMeaning.source);
  });
  // картинка не загрузилась — убрать, без «битого» значка
  infoCard.addEventListener('error', (ev) => { if (ev.target && ev.target.classList && ev.target.classList.contains('ic-thumb')) ev.target.remove(); }, true);
  infoCard.addEventListener('click', (ev) => { const b = ev.target.closest('[data-url]'); if (b) openUrl(b.dataset.url); });

  // ---------- цитаты ----------
  const allQuotes = () => LS.get('quotes', {});
  const bookQuotes = () => (allQuotes()[R.id] || []);
  function setBookQuotes(list) { const a = allQuotes(); a[R.id] = list; LS.set('quotes', a); }
  const recentTags = () => LS.get('quoteTags', []);
  function rememberTags(tags) {
    const list = recentTags().filter((t) => !tags.includes(t));
    LS.set('quoteTags', tags.concat(list).slice(0, 24));
  }
  const cleanTag = (t) => t.replace(/^#+/, '').trim().replace(/\s+/g, '_').replace(/[^\p{L}\p{N}_\-/]/gu, '').slice(0, 40);

  // ---------- папка дневника ----------
  async function quotesDir() {
    if (!native) return null;
    if (S.quotesDir) return S.quotesDir;
    const books = LS.get('folder', '');
    if (books) {
      const res = native.diaryDir ? await native.diaryDir(books) : native.quotesDefaultDir ? { dir: await native.quotesDefaultDir(books) } : { dir: null };
      if (res.renamed) {
        const movePath = (p) => typeof p === 'string' && p.startsWith(res.old) && /^[\\/]/.test(p.slice(res.old.length))
          ? res.dir + p.slice(res.old.length) : p;
        for (const store of ['quotes', 'notes']) {
          const all = LS.get(store, {});
          for (const items of Object.values(all)) for (const it of items) if (it.file) it.file = movePath(it.file);
          LS.set(store, all);
        }
        const paths = LS.get('notePaths', {});
        for (const id of Object.keys(paths)) paths[id] = movePath(paths[id]);
        LS.set('notePaths', paths);
        toast('Папка «Цитаты» переименована в «Читательский дневник».', 5000);
      } else if (res.kept && !R.keptWarned) {
        R.keptWarned = true;
        S.quotesDir = res.dir; saveSettings(); syncQuoteSettings();
        toast('Папка «Цитаты» сейчас занята другой программой — записи остаются в ней.', 6000);
      }
      return res.dir;
    }
    toast('Выберите папку для читательского дневника');
    const p = await native.pickFolder('Папка читательского дневника');
    if (p) { S.quotesDir = p; saveSettings(); syncQuoteSettings(); }
    return p || null;
  }
  const bookAuthor = () => (R.book.authors[0] || 'Неизвестный автор').trim();
  const bookTitle = () => (R.book.title || R.entry.name.replace(BOOK_RE, '')).trim();
  const yamlStr = (s) => '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
  const linkName = (s) => s.replace(/[\\/:*?"<>|#^[\]]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 120);
  const ruDate = (t) => new Date(t).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' }).replace(/\s*г\.$/, '');
  const shorten = (t, n) => t.length > n ? t.slice(0, n).replace(/\s\S*$/, '') + '…' : t;
  const polkaLinkFor = (bookId, it) => 'polka://open?book=' + encodeURIComponent(bookId) +
    (it ? '&ch=' + it.ch + '&off=' + it.off + '&len=' + (it.len || 0) + (it.kind === 'note' ? '&n=' : '&q=') + it.id : '');

  // ---------- записи: цитаты и заметки ----------
  const allNotes = () => LS.get('notes', {});
  const bookNotes = () => (allNotes()[R.id] || []);
  function setBookNotes(list) { const a = allNotes(); a[R.id] = list; LS.set('notes', a); }
  const quoteById = (id) => bookQuotes().find((x) => x.id === id);
  const noteById = (id) => bookNotes().find((x) => x.id === id);
  const itemById = (kind, id) => kind === 'note' ? noteById(id) : quoteById(id);
  function updateItem(kind, id, patch) {
    const list = kind === 'note' ? bookNotes() : bookQuotes();
    const it = list.find((x) => x.id === id);
    if (it) { Object.assign(it, patch); kind === 'note' ? setBookNotes(list) : setBookQuotes(list); }
    return it ? Object.assign({ kind }, it) : null;
  }
  const allItems = () => bookQuotes().map((q) => Object.assign({ kind: 'quote' }, q)).concat(bookNotes().map((n) => Object.assign({ kind: 'note' }, n)))
    .sort((a, b) => a.ch - b.ch || a.off - b.off);
  const allBookThoughts = () => LS.get('bookNotes', {});
  const bookRatings = () => LS.get('bookRatings', {});
  const bookRating = (id) => {
    const score = bookRatings()[id]?.score;
    return Number.isInteger(score) && score >= 1 && score <= 5 ? score : 0;
  };

  // ---- Читательский дневник в Obsidian — главное хранилище записей ----
  // Авторы/<Автор>.md — автор и его книги
  // Книги/<Название>.md (или «Название (Автор)» для одноимённых книг) — «Мои мысли о книге»,
  //   затем по ходу книги блоки [!quote] (цитаты) и [!note] (заметки)
  // .polka/state.json — место чтения и закладки (Obsidian его не показывает, OneDrive синхронизирует)
  // Всё, что нужно, записывается сразу; при открытии книги «Полка» подтягивает правки из Obsidian.
  let noteChain = Promise.resolve();
  const serial = (fn) => (noteChain = noteChain.then(fn, fn));

  // снимок «какая книга» в момент действия — запись не перепутается, если сразу открыть другую
  function noteCtx() {
    return { id: R.id, title: bookTitle(), author: bookAuthor(), series: (R.book && R.book.series) || '', items: allItems() };
  }

  const quoteLines = (txt) => txt.split('\n').map((l) => '> ' + l).join('\n>\n');
  const bodyLines = (txt) => txt.replace(/\s+$/, '').split('\n').map((l) => l.trim() ? '> ' + l : '>').join('\n');
  function footLine(it, ctx) {
    const tags = (it.tags || []).map((t) => '#' + t).join(' ');
    return '> ' + (tags ? tags + ' · ' : '') + ruDate(it.t) + ' · [открыть в Полке](' + polkaLinkFor(ctx.id, it) + ')';
  }
  function itemBlock(it, ctx) {
    const head = [it.chapter, Math.round(it.pct * 100) + '%'].filter(Boolean).join(' · ');
    if (it.kind === 'note') {
      const frag = it.text ? '> *«' + shorten(it.text.replace(/\s*\n\s*/g, ' ').replace(/[*_]/g, ''), 320) + '»*\n>\n' : '';
      return '> [!note] ' + head + '\n' + frag + bodyLines(it.body || '') + '\n>\n' + footLine(it, ctx) + '\n';
    }
    return '> [!quote] ' + head + '\n' + quoteLines(it.text) + '\n' +
      (it.note ? '>\n> ---\n' + bodyLines(it.note) + '\n' : '') + '>\n' + footLine(it, ctx) + '\n';
  }
  // блок записи находим по её ссылке «открыть в Полке» (в ней зашит номер)
  function findBlock(lines, id) {
    // номер из файла мог быть исправлен вручную: спецзнаки регулярных выражений — как обычные буквы
    const re = new RegExp('[?&][qn]=' + String(id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\)');
    let foot = lines.findIndex((l) => l.startsWith('>') && re.test(l));
    if (foot < 0) {
      const mark = lines.findIndex((l) => l.trim() === '^' + id);
      if (mark < 0) return null;
      foot = mark - 1;
      while (foot >= 0 && lines[foot].trim() === '') foot--;
    }
    let start = foot;
    while (start > 0 && !/^> \[!(quote|note)\]/.test(lines[start]) && lines[start - 1].startsWith('>')) start--;
    let end = foot;
    if ((lines[end + 1] || '').trim() === '^' + id) end += 1;
    else if ((lines[end + 1] || '').trim() === '' && (lines[end + 2] || '').trim() === '^' + id) end += 2;
    return { start, end, foot };
  }
  // разбор блока из файла — для синхронизации с Obsidian и восстановления
  function parseBlock(lines, blk) {
    const rows = lines.slice(blk.start, blk.foot + 1).map((l) => l.replace(/^>\s?/, ''));
    const head = rows[0] || '';
    const kind = /^\[!note\]/.test(head) ? 'note' : 'quote';
    const foot = rows[rows.length - 1] || '';
    const parts = foot.split(' · ');
    const tags = parts[0].trim().startsWith('#') ? parts[0].trim().split(/\s+/).map((t) => t.replace(/^#+/, '')).filter(Boolean) : [];
    const link = (foot.match(/\((polka:[^)\s]+)\)/) || [])[1] || '';
    const headText = head.replace(/^\[!(quote|note)\]\s*/, '');
    const pctM = headText.match(/(?:^|·\s*)(\d{1,3})%\s*$/);
    const chapter = headText.replace(/\s*·?\s*\d{1,3}%\s*$/, '').trim();
    let inner = rows.slice(1, -1);
    while (inner.length && !inner[inner.length - 1].trim()) inner.pop();
    if (kind === 'note') {
      let text = '';
      if (inner.length && /^\*«[\s\S]*»\*$/.test(inner[0].trim())) { text = inner[0].trim().slice(2, -2); inner = inner.slice(1); }
      while (inner.length && !inner[0].trim()) inner.shift();
      return { kind, tags, link, chapter, pct: pctM ? +pctM[1] / 100 : 0, text, body: inner.join('\n') };
    }
    const sep = inner.findIndex((l) => l.trim() === '---');
    const textLines = sep >= 0 ? inner.slice(0, sep) : inner;
    const text = textLines.join('\n').split(/\n\s*\n/).map((p) => p.replace(/\n/g, ' ').trim()).filter(Boolean).join('\n');
    return { kind, tags, link, chapter, pct: pctM ? +pctM[1] / 100 : 0, text, note: sep >= 0 ? inner.slice(sep + 1).join('\n').trim() : '' };
  }
  const linkParam = (link, k) => { const m = String(link).match(new RegExp('[?&]' + k + '=([^&)]+)')); try { return m ? decodeURIComponent(m[1]) : null; } catch (e) { return null; } };
  const tidy = (lines) => lines.filter((l) => !/^\^q[0-9a-z]{2,}$/.test(l.trim())).join('\n').replace(/\n{3,}/g, '\n\n');

  // папка дневника без вопросов пользователю (для фоновых действий)
  async function quotesDirQuiet() {
    if (!native) return null;
    if (S.quotesDir) return S.quotesDir;
    const books = LS.get('folder', '');
    return books ? quotesDir() : null;
  }

  // заметка автора: список книг; заодно чиним испорченные прошлыми версиями (обрывки ссылок, повторы «## Книги»)
  function repairAuthorNote(md) {
    const out = []; const seen = new Set(); let inBooks = false, hadSection = false;
    for (const l of md.split('\n')) {
      if (l.trim() === '## Книги') { inBooks = true; if (hadSection) continue; hadSection = true; out.push(l); continue; }
      if (inBooks && /^##? /.test(l)) inBooks = false;
      if (inBooks && /^- \[\[/.test(l)) {
        const ok = /^- \[\[[^\[\]\n]+\]\]\s*$/.test(l);
        if (ok && !seen.has(l.trim())) { seen.add(l.trim()); out.push(l.trim()); }
        continue;
      }
      if (inBooks && /^[^\[]*\]\]\s*$/.test(l)) continue; // хвост обрывка вида « 000 000]]»
      out.push(l);
    }
    return out.join('\n');
  }
  async function ensureAuthorNote(dir, author, bookName) {
    const p = await native.noteCreate({ dir, sub: ['Авторы'], name: author, onlyIfMissing: true,
      content: '---\nтип: автор\n---\n\n# ' + author + '\n\n## Книги\n' });
    const md0 = await readNoteForUpdate(p);
    let md = repairAuthorNote(md0);
    const line = '- [[' + bookName + ']]';
    if (!md.split('\n').some((l) => l.trim() === line)) {
      // вставка функцией — знаки $ в названии не «оживают» как шаблон замены
      md = /\n## Книги\n/.test(md) ? md.replace(/(\n## Книги\n(?:- .*\n)*)/, (m) => m + line + '\n') : md.replace(/\s*$/, '') + '\n\n## Книги\n' + line + '\n';
    }
    if (md !== md0) await native.noteWrite(p, md);
  }
  // заметка книги: своё имя для каждой книги (одноимённые книги разных авторов не смешиваются)
  const bookKeyMatches = (key, id) => key === id || LS.get('bookAliases', {})[key] === id;
  const noteBelongs = (md, id) => { const m = md.match(/^polka: "polka:\/\/open\?book=([^"&]+)/m); try { return !!m && bookKeyMatches(decodeURIComponent(m[1]), id); } catch (e) { return false; } };
  async function readNoteForUpdate(p) {
    const md = await native.noteRead(p);
    if (md == null) throw new Error('Файл дневника исчез во время сохранения');
    return md;
  }
  const baseName = (p) => String(p).split(/[\\/]/).pop().replace(/\.md$/i, '');
  async function bookNotePath(ctx, create) {
    const dir = create ? await quotesDir() : await quotesDirQuiet();
    if (!dir) return null;
    const map = LS.get('notePaths', {});
    if (map[ctx.id]) { const md = await native.noteRead(map[ctx.id]); if (md != null && noteBelongs(md, ctx.id)) return map[ctx.id]; }
    const author = linkName(ctx.author), title = linkName(ctx.title);
    const names = [title, linkName(title + ' (' + author + ')')];
    for (let i = 2; i <= 5; i++) names.push(linkName(title + ' (' + author + ') ' + i));
    for (const name of names) {
      const p = await native.noteResolve({ dir, sub: ['Книги'], name });
      const md = await native.noteRead(p);
      if (md != null) {
        if (noteBelongs(md, ctx.id)) { map[ctx.id] = p; LS.set('notePaths', map); return p; }
        continue; // занято другой книгой — пробуем «Название (Автор)»
      }
      if (!create) continue;
      await ensureAuthorNote(dir, author, name);
      const created = await native.noteCreate({ dir, sub: ['Книги'], name, onlyIfMissing: true,
        content: '---\nавтор: ' + yamlStr('[[' + author + ']]') + '\n' + (ctx.series ? 'серия: ' + yamlStr(ctx.series) + '\n' : '') +
          'тип: книга\npolka: ' + yamlStr(polkaLinkFor(ctx.id)) + '\n---\n\n# ' + ctx.title + '\n\n[[' + author + ']] · [открыть в Полке](' + polkaLinkFor(ctx.id) + ')\n' });
      map[ctx.id] = created; LS.set('notePaths', map);
      return created;
    }
    return null;
  }
  async function ensureBookNote(ctx) {
    const p = await bookNotePath(ctx, true);
    if (p) { const dir = await quotesDir(); if (dir) await ensureAuthorNote(dir, linkName(ctx.author), baseName(p)); }
    return p;
  }
  // запись блока; changed — какие поля меняет «Полка» (остальные правки из Obsidian сохраняются)
  const writeItem = (it, ctx, changed) => serial(async () => {
    ctx = ctx || noteCtx();
    const p = await ensureBookNote(ctx);
    if (!p) return null;
    const md = await readNoteForUpdate(p);
    if (!noteBelongs(md, ctx.id)) throw new Error('Файл дневника относится к другой книге');
    const lines = md.split('\n');
    const blk = findBlock(lines, it.id);
    if (blk && changed) {
      const f = parseBlock(lines, blk);
      if (!changed.includes('tags')) it.tags = f.tags;
      if (it.kind === 'quote') { if (f.text) it.text = f.text; if (!changed.includes('note')) it.note = f.note || undefined; }
      else if (!changed.includes('body')) it.body = f.body;
    }
    const block = itemBlock(it, ctx).trimEnd().split('\n');
    if (blk) lines.splice(blk.start, blk.end - blk.start + 1, ...block);
    else {
      // по порядку в книге: перед первой записью, которая идёт дальше по тексту
      const later = ctx.items.filter((x) => x.id !== it.id && (x.ch > it.ch || (x.ch === it.ch && x.off > it.off)));
      let at = -1;
      for (const x of later) { const b2 = findBlock(lines, x.id); if (b2 && (at < 0 || b2.start < at)) at = b2.start; }
      if (at >= 0) lines.splice(at, 0, ...block, '');
      else { while (lines.length && lines[lines.length - 1].trim() === '') lines.pop(); lines.push('', ...block, ''); }
    }
    await native.noteWrite(p, tidy(lines));
    setupGraph();
    return p;
  });
  // теги — только в последней строке блока, остальное (в т.ч. правки в Obsidian) не трогаем
  const writeItemTags = (it, ctx) => serial(async () => {
    if (!it.file) return;
    const md = await native.noteRead(it.file);
    if (md == null) return;
    const lines = md.split('\n');
    const blk = findBlock(lines, it.id);
    if (!blk) return;
    lines[blk.foot] = footLine(it, ctx || noteCtx());
    await native.noteWrite(it.file, tidy(lines));
  });
  const removeItemBlock = (file, id, shouldRemove = () => true) => serial(async () => {
    if (!file || !shouldRemove()) return;
    const md = await native.noteRead(file);
    if (md == null || !shouldRemove()) return;
    const lines = md.split('\n');
    const blk = findBlock(lines, id);
    if (!blk) return;
    lines.splice(blk.start, blk.end - blk.start + 1);
    await native.noteWrite(file, tidy(lines));
  });
  // «Мои мысли о книге» — раздел вверху заметки книги
  const writeBookThoughts = (ctx, entry) => serial(async () => {
    if (!isPendingBookThought(ctx.id, entry)) return true;
    const p = await ensureBookNote(ctx);
    if (!p) return null;
    const md = await readNoteForUpdate(p);
    if (!noteBelongs(md, ctx.id)) throw new Error('Файл дневника относится к другой книге');
    if (!isPendingBookThought(ctx.id, entry)) return true;
    const body = entry.body;
    const lines = md.split('\n');
    const r = bookThoughtsRange(lines);
    const at = r ? r.at : sectionStart(lines);
    if (r) lines.splice(at, r.after - at);
    if (body.trim()) lines.splice(at, 0, '', BOOK_SEC, '', ...body.trim().split('\n'), '');
    await native.noteWrite(p, tidy(lines));
    setupGraph();
    return p;
  });

  function storeBookThoughts(body, id) {
    const entry = { body, t: Date.now(), rev: newId('bt'), pending: !!native };
    const all = allBookThoughts();
    if (body.trim() || native) all[id] = entry; else delete all[id];
    return LS.set('bookNotes', all) ? entry : null;
  }

  function isPendingBookThought(id, entry, current = allBookThoughts()[id]) {
    return !!current?.pending && (entry.rev ? current.rev === entry.rev : current.t === entry.t && current.body === entry.body);
  }

  async function flushBookThoughts(ctx, entry) {
    const body = entry.body;
    const local = body.trim() ? 'Сохранено в Полке' : 'Впечатление удалено в Полке';
    if (!entry.pending) return { message: local };
    try {
      if (await writeBookThoughts(ctx, entry)) {
        const current = allBookThoughts();
        if (isPendingBookThought(ctx.id, entry, current[ctx.id])) {
          if (body.trim()) current[ctx.id].pending = false; else delete current[ctx.id];
          LS.set('bookNotes', current);
        }
        return { message: body.trim() ? 'Сохранено в дневник' : 'Впечатление удалено' };
      }
      return { message: local + '. Папка дневника не выбрана или файл недоступен', failed: true };
    } catch (err) {
      console.error(err);
      return { message: local + '. Не удалось обновить файл дневника', failed: true };
    }
  }

  async function saveBookThoughts(body, ctx) {
    const entry = storeBookThoughts(body, ctx.id);
    if (!entry) return { message: 'Не удалось сохранить впечатление в Полке', failed: true };
    return flushBookThoughts(ctx, entry);
  }

  const flushBookRating = (ctx, entry) => serial(async () => {
    try {
      const ratings = bookRatings();
      if (ratings[ctx.id]?.rev !== entry.rev) return true;
      const file = entry.score ? await ensureBookNote(ctx) : await bookNotePath(ctx, false);
      if (!file && (entry.score || !await quotesDirQuiet())) return false;
      if (file) {
        const md = await readNoteForUpdate(file);
        if (!noteBelongs(md, ctx.id)) return false;
        const separator = md.includes('\r\n') ? '\r\n' : '\n';
        const lines = md.split(separator);
        DiaryMarkdown.writeBookRating(lines, entry.score);
        const updated = lines.join(separator);
        if (updated !== md) await native.noteWrite(file, updated);
      }
      const current = bookRatings();
      if (current[ctx.id]?.rev === entry.rev) {
        if (entry.score) current[ctx.id].pending = false;
        else delete current[ctx.id];
        LS.set('bookRatings', current);
      }
      return true;
    } catch (err) {
      console.warn(err);
      return false;
    }
  });

  async function saveBookRating(score, ctx) {
    const ratings = bookRatings();
    const entry = { score, rev: newId('br'), pending: !!native };
    if (score || native) ratings[ctx.id] = entry;
    else delete ratings[ctx.id];
    if (!LS.set('bookRatings', ratings)) return { message: 'Не удалось сохранить оценку', failed: true };
    if (native && !await flushBookRating(ctx, entry)) {
      return { message: 'Оценка обновлена в Полке. Дневник недоступен', failed: true };
    }
    return { message: score ? 'Оценка сохранена' : 'Оценка снята' };
  }

  // ---- синхронизация с дневником при открытии книги ----
  // • правки из Obsidian (мысли, теги, текст цитаты) переносятся в «Полку»;
  // • записи, удалённые в Obsidian, исчезают и здесь;
  // • записи, которых в «Полке» нет (новый компьютер, переустановка), восстанавливаются из дневника;
  // • записи одноимённой книги, попавшие в чужую заметку (прошлые версии), переезжают в свою.
  async function syncBook() {
    if (!native || !R.book) return;
    const book = R.book, ctx = noteCtx();
    await runPendingDeletes();
    if (R.book !== book) return;
    const p = await bookNotePath(ctx, false);
    if (R.book !== book) return;
    let changed = 0, restored = 0, removed = 0;
    const lists = { quote: bookQuotes(), note: bookNotes() };
    if (p) {
      const thoughtAtRead = allBookThoughts()[ctx.id];
      const ratingAtRead = bookRatings()[ctx.id];
      const md = await native.noteRead(p);
      if (md == null) return;
      // заметка автора: ссылка на эту книгу есть и не испорчена
      const dir = await quotesDirQuiet();
      if (dir) await serial(() => ensureAuthorNote(dir, linkName(ctx.author), baseName(p)));
      if (R.book !== book) return;
      const lines = md.split('\n');
      const ratings = bookRatings();
      const currentRating = ratings[ctx.id];
      if (!ratingAtRead?.pending && !currentRating?.pending && currentRating?.rev === ratingAtRead?.rev && currentRating?.score === ratingAtRead?.score) {
        const savedRating = bookRating(ctx.id), diaryRating = DiaryMarkdown.readBookRating(lines);
        if (savedRating !== diaryRating) {
          if (diaryRating) ratings[ctx.id] = { score: diaryRating };
          else delete ratings[ctx.id];
          if (LS.set('bookRatings', ratings) && R.endShown && +$('be-rating').dataset.rating === savedRating) mountEndRating(diaryRating);
        }
      }
      const ids = new Set();
      const pendingDeleteIds = new Set(LS.get('pendingDeletes', []).map((entry) => entry.id));
      for (const kind of ['quote', 'note']) {
        for (const it of lists[kind].slice()) {
          ids.add(it.id);
          const blk = findBlock(lines, it.id);
          if (!blk) {
            if (it.file && baseName(it.file) !== baseName(p)) continue; // лежит в другом файле — разберёмся ниже
            if (it.file) { lists[kind].splice(lists[kind].indexOf(it), 1); removed++; }
            continue;
          }
          const f = parseBlock(lines, blk);
          const patch = {};
          if (f.tags.join(' ') !== (it.tags || []).join(' ')) patch.tags = f.tags;
          if (kind === 'quote') {
            if (f.text && f.text !== it.text) patch.text = f.text;
            if ((f.note || '') !== (it.note || '')) patch.note = f.note || undefined;
          } else if (f.body !== (it.body || '')) patch.body = f.body;
          if (it.file !== p) patch.file = p;
          if (Object.keys(patch).length) { Object.assign(it, patch); if (!('file' in patch && Object.keys(patch).length === 1)) changed++; }
        }
      }
      // восстановление: блоки этой книги, которых нет в «Полке»
      lines.forEach((l, i) => {
        if (!/^>/.test(l) || !/\[открыть в Полке\]\(polka:/.test(l)) return;
        const link = (l.match(/\((polka:[^)\s]+)\)/) || [])[1];
        const id = linkParam(link, 'q') || linkParam(link, 'n');
        if (!id || ids.has(id) || pendingDeleteIds.has(id) || deletedDiaryItems.has(id) || !bookKeyMatches(linkParam(link, 'book'), ctx.id)) return;
        const blk = findBlock(lines, id);
        if (!blk) return;
        const f = parseBlock(lines, blk);
        const ch = +linkParam(link, 'ch'), off = +linkParam(link, 'off');
        if (!(ch >= 0 && ch < R.book.chapters.length) || !(off >= 0)) return;
        const it = { id, ch, off, len: +linkParam(link, 'len') || (f.text || '').length || 1, text: f.text || '', chapter: f.chapter, pct: f.pct, tags: f.tags, t: Date.now(), file: p, v2: true };
        if (f.kind === 'note') it.body = f.body; else if (f.note) it.note = f.note;
        lists[f.kind].push(it);
        ids.add(id); restored++;
      });
      // мысли о книге
      const r = bookThoughtsRange(lines);
      const bt = r ? lines.slice(r.at + 1, r.e).join('\n').trim() : '';
      const all = allBookThoughts();
      const saved = all[ctx.id];
      if (bt && !thoughtAtRead?.pending && !saved?.pending && saved?.rev === thoughtAtRead?.rev &&
          saved?.t === thoughtAtRead?.t && saved?.body === thoughtAtRead?.body && bt !== (saved?.body || '').trim()) {
        all[ctx.id] = { body: bt, t: Date.now() };
        if (LS.set('bookNotes', all)) {
          const input = $('be-ta');
          if (R.endShown && input.value === (saved?.body || '')) {
            input.value = bt;
            $('be-share').hidden = false;
          }
          changed++;
        }
      }
    }
    // записи, лежащие в чужой (общей) заметке — переносим в свою
    let own = p;
    if (!own) {
      // своей заметки нет, а записи лежат в заметке другой книги с тем же названием — заводим свою
      for (const kind of ['quote', 'note']) for (const it of lists[kind]) {
        if (own || !it.file || !it.v2) continue;
        const md = await native.noteRead(it.file);
        if (R.book !== book) return;
        if (md != null && !noteBelongs(md, ctx.id)) own = await bookNotePath(ctx, true);
      }
    }
    if (R.book !== book) return;
    const strays = [];
    for (const kind of ['quote', 'note']) for (const it of lists[kind]) if (it.file && own && baseName(it.file) !== baseName(own) && it.v2) strays.push(Object.assign({ kind }, it));
    lists.quote.sort((a, b) => a.ch - b.ch || a.off - b.off); lists.note.sort((a, b) => a.ch - b.ch || a.off - b.off);
    setBookQuotes(lists.quote); setBookNotes(lists.note);
    for (const it of strays) {
      const old = it.file;
      const np = await writeItem(it, ctx, ['tags', 'note', 'body']);
      if (np) { markItemExported(ctx.id, it.kind, it.id, np); await removeItemBlock(old, it.id); }
      if (R.book !== book) return;
    }
    if (changed || restored || removed || strays.length) {
      paintQuotes(); refreshLists(); // молча: дневник — встроенная часть программы
    }
  }

  // ---- удаление с возможностью отменить ----
  // блок из файла убирается через несколько секунд; если программу закрыли раньше — при следующем запуске
  const deleteGraceTimers = new Map();
  const deletedDiaryItems = new Set();
  const hasPendingDelete = ({ file, id }) => LS.get('pendingDeletes', []).some((entry) => entry.file === file && entry.id === id);
  const forgetPendingDelete = ({ file, id }) => LS.set('pendingDeletes', LS.get('pendingDeletes', []).filter((entry) => entry.file !== file || entry.id !== id));

  async function flushPendingDelete(entry) {
    if (deleteGraceTimers.has(entry.id) || !hasPendingDelete(entry)) return;
    deletedDiaryItems.add(entry.id);
    try {
      await removeItemBlock(entry.file, entry.id, () => hasPendingDelete(entry));
      forgetPendingDelete(entry);
    } catch (error) {
      console.warn('Не удалось завершить удаление из дневника', error);
    }
  }

  async function runPendingDeletes() {
    if (!native) return;
    for (const entry of LS.get('pendingDeletes', [])) await flushPendingDelete(entry);
  }

  // переезд со старой схемы «файл на цитату» (при открытии книги)
  async function migrateQuotes() {
    if (!native || !R.book) return;
    const book = R.book, ctx = noteCtx();
    await tidyNotes();
    if (R.book !== book) return;
    const old = bookQuotes().filter((q) => q.file && !q.v2);
    if (old.length) {
      const dir = await quotesDir();
      if (R.book !== book) return;
      const oldName = linkName(ctx.author + ' — ' + ctx.title);
      for (const q of old) {
        const md = await native.noteRead(q.file);
        const p = await writeItem(Object.assign({ kind: 'quote' }, q), ctx);
        if (p) {
          markItemExported(ctx.id, 'quote', q.id, p);
          if (p !== q.file && md && /\npolka: "polka:/.test(md)) await native.noteDelete(q.file);
        }
        if (R.book !== book) return;
      }
      if (dir) {
        const hub = await native.noteResolve({ dir, sub: ['Книги'], name: oldName });
        const hmd = hub && await native.noteRead(hub);
        if (hmd && !hmd.includes('[!quote]') && /tags:\n {2}- книга/.test(hmd) && oldName !== linkName(ctx.title)) await native.noteDelete(hub);
        await native.noteRmdir({ dir, sub: [oldName] });
      }
    }
    if (R.book !== book) return;
    if (ctx.items.some((it) => it.pendingDiary) && await quotesDirQuiet()) {
      for (const it of ctx.items.filter((it) => it.pendingDiary)) {
        const p = await writeItem(it, ctx);
        if (p) markItemExported(ctx.id, it.kind, it.id, p);
      }
      if (R.book !== book) return;
    }
    const rating = bookRatings()[ctx.id];
    if (rating?.pending) await flushBookRating(ctx, rating);
    if (R.book !== book) return;
    const thought = allBookThoughts()[ctx.id];
    if (thought?.pending) await flushBookThoughts(ctx, thought);
    if (R.book !== book) return;
    await syncBook();
    if (R.book !== book) return;
    await syncPadFromDiary().catch((e) => console.warn(e));
  }
  // заметки прошлых версий: убрать метки «^q…», служебные теги #книга/#автор → «тип»
  async function tidyNotes() {
    const files = Array.from(new Set(bookQuotes().filter((q) => q.file && q.v2).map((q) => q.file)));
    if (!files.length) return;
    const author = bookAuthor();
    const dir = await quotesDirQuiet();
    if (dir) files.push(await native.noteResolve({ dir, sub: ['Авторы'], name: linkName(author) }));
    for (const f of files) await serial(async () => {
      const md = await native.noteRead(f);
      if (md == null) return;
      let fixed = tidy(md.split('\n')).replace(/^(---\n[\s\S]*?)tags:\n {2}- (книга|автор)\n(?=\S)/, '$1тип: $2\n');
      if (/\n## Книги\n/.test(fixed)) fixed = repairAuthorNote(fixed);
      if (fixed !== md) await native.noteWrite(f, fixed);
    });
    setupGraph();
  }
  // граф Obsidian: показать теги, раскрасить авторов и книги (один раз на хранилище)
  async function setupGraph() {
    if (!native || !native.obsidianGraph || R.graphChecked) return;
    R.graphChecked = true;
    const dir = await quotesDirQuiet();
    if (!dir) return;
    const done = LS.get('graphSetup', []);
    const res = await native.obsidianGraph(dir, done);
    if (res && res.vault && res.stuck && !done.includes(res.vault)) LS.set('graphSetup', done.concat(res.vault));
  }

  // ---- место чтения и закладки в папке дневника (.polka/state.json) ----
  let stateTimer = null;
  function saveStateSoon() {
    if (!native || !native.dataWrite) return;
    clearTimeout(stateTimer);
    stateTimer = setTimeout(saveStateNow, 2500);
  }
  async function saveStateNow() {
    clearTimeout(stateTimer); stateTimer = null;
    const dir = await quotesDirQuiet();
    if (!dir) return;
    const state = { v: 1, saved: Date.now(), progress: progress(), bookmarks: LS.get('bookmarks', {}), bookmarksT: LS.get('bookmarksT', {}), shelves: shelves(), shelvesT: LS.get('shelvesT', 0) };
    try { await native.dataWrite(dir, 'state.json', JSON.stringify(state)); }
    catch (e) { console.warn(e); }
  }
  // при запуске: взять более свежее (например, с другого компьютера через OneDrive)
  async function loadStateFromDiary() {
    if (!native || !native.dataRead) return;
    const dir = await quotesDirQuiet();
    if (!dir) return;
    let st = null;
    try { st = JSON.parse((await native.dataRead(dir, 'state.json')) || 'null'); } catch (e) { st = null; }
    if (!st) { saveStateSoon(); return; }
    const prog = progress(); let n = 0;
    if (typeof st !== 'object') st = {};
    // файл могли испортить руками или синхронизацией: берём только похожие на правду записи
    for (const [id, p] of Object.entries(st.progress || {})) if (p && typeof p === 'object' && (!prog[id] || (p.t || 0) > (prog[id].t || 0))) { prog[id] = p; n++; }
    if (n) LS.set('progress', prog);
    const bm = LS.get('bookmarks', {}), bmT = LS.get('bookmarksT', {});
    for (const [id, list] of Object.entries(st.bookmarks || {})) {
      const t = (st.bookmarksT || {})[id] || 0;
      if (Array.isArray(list) && (!bm[id] || t > (bmT[id] || 0))) { bm[id] = list; bmT[id] = t; }
    }
    LS.set('bookmarks', bm); LS.set('bookmarksT', bmT);
    if (Array.isArray(st.shelves) && (st.shelvesT || 0) > LS.get('shelvesT', 0)) { LS.set('shelves', st.shelves); LS.set('shelvesT', st.shelvesT); }
  }

  async function saveQuote(s, tags, body) {
    const kind = 'quote';
    const ctx = noteCtx();
    const it = { id: newId('q'), ch: R.ch, off: s.off, len: s.len, text: s.text,
      chapter: (R.tocCurrent && R.tocCurrent.title !== R.book.title && R.tocCurrent.title) || '', pct: currentPct(), tags: tags || [], t: Date.now(), pendingDiary: !!native };
    if (body.trim()) it.note = body.trim();
    const list = bookQuotes();
    list.push(it);
    list.sort((a, b) => a.ch - b.ch || a.off - b.off);
    setBookQuotes(list);
    ctx.items = allItems();
    if (it.tags.length) rememberTags(it.tags);
    paintQuotes();
    let status = 'Сохранено';
    if (native) {
      try { const p = await writeItem(Object.assign({ kind }, it), ctx); if (p) markItemExported(ctx.id, kind, it.id, p); else status = 'Сохранено в книге (папка не выбрана)'; }
      catch (err) { status = 'Сохранено в книге, но в дневник не записано. Повторим при открытии книги'; console.error(err); toast(status, 5000); }
    } else status = 'Сохранено в книге';
    return { it: quoteById(it.id), status };
  }

  function markItemExported(bookId, kind, itemId, file) {
    const store = kind === 'note' ? 'notes' : 'quotes';
    const all = LS.get(store, {});
    const it = (all[bookId] || []).find((item) => item.id === itemId);
    if (!it) return;
    Object.assign(it, { file, v2: true });
    delete it.pendingDiary;
    LS.set(store, all);
  }

  function originalQuoteText(item) {
    const chapter = item && R.book.chapters[item.ch];
    if (!chapter || !Number.isSafeInteger(item.off) || !Number.isSafeInteger(item.len) || item.off < 0 || item.len < 1) return '';
    // Смещения записи относятся к тексту главы без мягких переносов.
    const source = document.createElement('template');
    source.innerHTML = chapter.html;
    const walker = document.createTreeWalker(source.content, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    const end = item.off + item.len;
    let startFound = false;
    let offset = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const next = offset + logLen(node.nodeValue);
      if (!startFound && item.off < next) {
        range.setStart(node, logToRaw(node, item.off - offset));
        startFound = true;
      }
      if (startFound && end <= next) {
        range.setEnd(node, logToRaw(node, end - offset));
        const blocks = 'address,aside,blockquote,br,dd,div,dl,dt,figcaption,figure,h1,h2,h3,h4,h5,h6,li,ol,p,pre,section,table,td,th,tr,ul';
        const fragment = range.cloneContents();
        for (const block of fragment.querySelectorAll(blocks)) {
          block.before('\n');
          if (block.localName !== 'br') block.after('\n');
        }
        return normalizeQuoteText(fragment.textContent);
      }
      offset = next;
    }
    return '';
  }

  const sharePreview = $('share-preview');

  function showSharePreview(blob, { title, name, savePng, trigger, onClose }) {
    if (sharePreview.open) return;
    const image = $('share-preview-png');
    const close = $('share-preview-close');
    const copy = $('share-preview-copy');
    const save = $('share-preview-save');
    const status = $('share-preview-status');
    const url = URL.createObjectURL(blob);
    let busy = false;
    $('share-preview-title').textContent = image.alt = title;
    image.src = url;
    status.textContent = '';

    async function runAction(button, action, failure) {
      if (busy) return;
      busy = true;
      for (const control of [close, copy, save]) control.disabled = true;
      status.textContent = '';
      try {
        status.textContent = await action();
      } catch (error) {
        console.warn(failure, error);
        status.textContent = failure;
      } finally {
        busy = false;
        for (const control of [close, copy, save]) control.disabled = false;
        button.focus();
      }
    }

    close.onclick = () => sharePreview.close();
    copy.onclick = () => runAction(copy, async () => {
      await copyPadImage(blob);
      return 'Изображение скопировано';
    }, 'Не удалось скопировать изображение');
    save.onclick = () => runAction(save, async () => {
      if (savePng) {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        return await savePng({ name, bytes }) ? 'Изображение сохранено' : '';
      }
      const link = document.createElement('a');
      link.download = name;
      link.href = URL.createObjectURL(blob);
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      return '';
    }, 'Не удалось сохранить изображение');
    sharePreview.oncancel = (event) => { if (busy) event.preventDefault(); };
    sharePreview.onclose = () => {
      image.removeAttribute('src');
      URL.revokeObjectURL(url);
      close.onclick = copy.onclick = save.onclick = sharePreview.oncancel = sharePreview.onclose = null;
      onClose?.();
      if (trigger.isConnected) trigger.focus({ preventScroll: true });
    };
    sharePreview.showModal();
  }

  let exportingQuote = false;
  async function previewQuoteCard(text, button, saved, onClose) {
    if (exportingQuote || (!saved && !R.book)) return;
    exportingQuote = true;
    button.disabled = true;
    try {
      if (!text) throw new Error('Не удалось найти исходный фрагмент в книге. Выделите его заново.');
      const title = normalizeQuoteText(saved ? saved.title : bookTitle()).replace(/\n/g, ' ') || 'Без названия';
      const author = (saved ? [saved.author || ''] : R.book.authors).map((name) => normalizeQuoteText(name).replace(/\n/g, ' ')).filter(Boolean).join(', ') || 'Неизвестный автор';
      const cover = saved ? saved.cover : R.book.cover || L.metas[R.id]?.cover;
      const typeset = text.split('\n').map(typoText).join('\n');
      const blob = await window.PolkaQuoteCard.render({ text: typeset, title, author, cover });
      const name = (title + ' — цитата').slice(0, 110) + '.png';
      showSharePreview(blob, { title: 'Карточка цитаты', name, savePng: native?.saveQuotePng, trigger: button, onClose });
    } catch (err) {
      return { error: err.message || 'Не удалось создать карточку' };
    } finally {
      exportingQuote = false;
      button.disabled = false;
    }
  }

  // ---------- окошко записи: черновик или сохранённая цитата / заметка ----------
  // pop = { mode: 'draft' | 'saved', kind: 'quote' | 'note', id, s, tags, body0 }
  let pop = null;
  const qpBody = $('qp-body');
  function quoteNotice(text, error = false) {
    const notice = $('qp-notice');
    notice.classList.toggle('is-error', error);
    notice.textContent = text;
  }
  function cancelDraft() {
    pop = null;
    quoteRects = null;
    quoteNotice('');
    if (CSS.highlights) CSS.highlights.delete('draft');
  }
  const popDirty = () => !!pop && !quotePop.hidden && (pop.mode === 'draft' ? qpBody.value.trim().length > 0 : qpBody.value !== pop.body0);
  function hideQuotePop() { quotePop.hidden = true; $('qp-suggest').hidden = true; $('qp-link-suggest').hidden = true; cancelDraft(); }
  function syncPopButtons() {
    const draft = pop.mode === 'draft';
    $('qp-save').hidden = !(draft || popDirty());
    $('qp-cancel').hidden = !draft;
    $('qp-delete').hidden = draft;
    $('qp-export').hidden = !pop.text;
    $('qp-delete').textContent = 'Удалить цитату';
  }
  function showBody(on, focus) {
    $('qp-body-wrap').hidden = !on;
    $('qp-addthought').hidden = on;
    if (on) { autoGrow(qpBody); if (focus) setTimeout(() => qpBody.focus(), 30); }
  }
  function openPop(p, rects, status) {
    infoCard.hidden = true; R.cardToken = null;
    quotePop.hidden = true; $('qp-suggest').hidden = true; $('qp-link-suggest').hidden = true;
    if (CSS.highlights) CSS.highlights.delete('draft');
    pop = p;
    quoteRects = rects;
    quoteNotice('');
    $('qp-status').textContent = status;
    $('qp-text').textContent = shorten(p.text || '', 240);
    $('qp-text').hidden = !p.text;
    qpBody.value = p.body0 || '';
    qpBody.placeholder = 'Мысль к цитате…';
    $('qp-tag-input').value = '';
    renderQuoteTags();
    showBody(!!p.body0);
    syncPopButtons();
    placeNear(quotePop, rects, true);
    $('qp-content').scrollTop = 0;
  }
  function startDraft(s, rects) {
    window.getSelection().removeAllRanges();
    const same = (x) => x.ch === R.ch && x.off === s.off && x.len === s.len;
    const dup = allItems().find(same);
    if (dup) {
      if (native && dup.kind === 'quote') {
        const ctx = noteCtx();
        writeItem(dup, ctx).then((p) => p && markItemExported(ctx.id, dup.kind, dup.id, p)).catch(() => {});
      }
      openSaved(dup, rects, 'Эта цитата уже сохранена'); return;
    }
    openPop({ mode: 'draft', kind: 'quote', s, text: s.text, tags: [], body0: '' }, rects, 'Новая цитата');
    try { if (window.Highlight) CSS.highlights.set('draft', new Highlight(rangeAt(s.off, s.len))); } catch (e) { /* ок */ }
  }
  function openSaved(it, rects, status) {
    openPop({ mode: 'saved', kind: it.kind, id: it.id, text: it.text, tags: it.tags || [], body0: (it.kind === 'note' ? it.body : it.note) || '' },
      rects, status || 'Цитата');
  }
  async function commitPop() {
    if (!pop || R.filePreview) return;
    quoteNotice('');
    const body = qpBody.value.replace(/\s+$/, '');
    $('qp-save').disabled = true;
    try {
      if (pop.mode === 'draft') {
        const { kind, s, tags } = pop;
        if (CSS.highlights) CSS.highlights.delete('draft');
        const { it, status } = await saveQuote(s, tags, body);
        if (!it) throw new Error('запись не сохранилась');
        pop = { mode: 'saved', kind, id: it.id, text: it.text, tags: it.tags, body0: body };
        $('qp-status').textContent = status;
      } else {
        const kind = pop.kind;
        const patch = kind === 'note' ? { body } : { note: body.trim() || undefined };
        const it = updateItem(kind, pop.id, patch);
        pop.body0 = body;
        let status = 'Сохранено';
        if (native && it) {
          // другие правки этого блока, сделанные в Obsidian, сохраняются — меняем только мысль
          const ctx = noteCtx();
          const file = await writeItem(it, ctx, [kind === 'note' ? 'body' : 'note']);
          if (file) {
            markItemExported(ctx.id, kind, it.id, file);
            if (R.id === ctx.id && R.book) updateItem(kind, it.id, { tags: it.tags, text: it.text });
          } else status = 'Сохранено в книге (папка не выбрана)';
        }
        $('qp-status').textContent = status;
        paintQuotes();
      }
    } catch (err) {
      console.error(err);
      quoteNotice('Не удалось сохранить: ' + (err.message || err), true);
      return;
    } finally {
      $('qp-save').disabled = false;
    }
    if (!pop) return;
    showBody(!!body.trim(), false);
    syncPopButtons();
    refreshLists();
  }
  function refreshLists() {
    if (!$('q-list').hidden) renderQuotesList();
    if (!$('n-list').hidden && $('bn-edit')?.hidden !== false) renderBookImpression();
  }
  const popTags = () => pop ? pop.tags : [];
  function renderQuoteTags() {
    const tags = popTags();
    $('qp-tags').innerHTML = tags.map((t) => '<button class="tag-chip on" style="--tc:' + tagColor(t) + '" data-tag="' + esc(t) + '" title="Убрать тег">#' + esc(t) + '<span class="tc-x">×</span></button>').join('');
    $('qp-tags').hidden = !tags.length;
    $('qp-text').style.borderLeftColor = tags.length ? tagColor(tags[0]) : '';
  }
  async function applyTags(tags) {
    if (!pop) return;
    pop.tags = Array.from(new Set(tags));
    renderQuoteTags();
    if (pop.mode === 'draft') return;
    rememberTags(pop.tags);
    const it = updateItem(pop.kind, pop.id, { tags: pop.tags });
    paintQuotes();
    refreshLists();
    if (native && it && it.file) await writeItemTags(it);
  }
  $('qp-tags').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-tag]'); if (!b) return;
    applyTags(popTags().filter((t) => t !== b.dataset.tag));
  });
  $('qp-addthought').onclick = () => showBody(true, true);
  qpShare.onclick = async () => {
    if (!pop?.text || !R.book) return;
    const openedQuote = pop;
    const text = pop.mode === 'draft' ? pop.s.text : originalQuoteText(itemById(pop.kind, pop.id));
    quoteNotice('');
    const result = await previewQuoteCard(text, qpShare);
    if (pop === openedQuote && !quotePop.hidden && result?.error) quoteNotice(result.error, true);
  };
  qpBody.addEventListener('input', () => { autoGrow(qpBody); if (pop) syncPopButtons(); });
  qpBody.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); commitPop(); }
    if (ev.key === 'Escape' && $('qp-link-suggest').hidden) { ev.preventDefault(); ev.stopPropagation(); qpBody.blur(); }
  });
  function autoGrow(ta) { ta.style.height = 'auto'; ta.style.height = Math.min(260, Math.max(68, ta.scrollHeight + 2)) + 'px'; }

  // подсказки тегов
  let sugIdx = -1;
  function knownTags() {
    const known = recentTags().slice();
    const add = (list) => { for (const it of list) for (const t of it.tags || []) if (!known.includes(t)) known.push(t); };
    for (const qs of Object.values(allQuotes())) add(qs);
    for (const ns of Object.values(allNotes())) add(ns);
    return known;
  }
  function suggestions() {
    const typed = cleanTag($('qp-tag-input').value.split(/[,;#]+/).pop() || '');
    const active = popTags();
    const low = typed.toLowerCase();
    const list = knownTags().filter((t) => !active.includes(t) && (!low || t.toLowerCase().includes(low))).slice(0, 8);
    if (typed && !active.includes(typed) && !list.some((t) => t.toLowerCase() === low)) list.push({ create: typed });
    return list;
  }
  function renderSuggest() {
    const list = suggestions();
    const box = $('qp-suggest');
    if (!list.length) { box.hidden = true; return; }
    if (sugIdx >= list.length) sugIdx = list.length - 1;
    box.innerHTML = list.map((t, i) => typeof t === 'string'
      ? '<button class="qs-item' + (i === sugIdx ? ' sel' : '') + '" data-i="' + i + '"><span class="qs-dot" style="background:' + tagColor(t) + '"></span>#' + esc(t) + '</button>'
      : '<button class="qs-item qs-new' + (i === sugIdx ? ' sel' : '') + '" data-i="' + i + '">+ новый тег <b>#' + esc(t.create) + '</b></button>').join('');
    box.hidden = false;
    box._list = list;
  }
  function pickSuggest(i) {
    const t = $('qp-suggest')._list[i];
    $('qp-tag-input').value = '';
    sugIdx = -1;
    applyTags(popTags().concat(typeof t === 'string' ? t : t.create));
    $('qp-suggest').hidden = true;
  }
  $('qp-suggest').addEventListener('mousedown', (ev) => { ev.preventDefault(); const b = ev.target.closest('[data-i]'); if (b) pickSuggest(+b.dataset.i); });
  $('qp-tag-input').addEventListener('focus', () => { sugIdx = -1; renderSuggest(); });
  $('qp-tag-input').addEventListener('input', () => { sugIdx = -1; renderSuggest(); });
  $('qp-tag-input').addEventListener('blur', () => setTimeout(() => { $('qp-suggest').hidden = true; }, 120));
  $('qp-tag-input').addEventListener('keydown', (ev) => {
    const box = $('qp-suggest'), n = box.hidden ? 0 : (box._list || []).length;
    if (ev.key === 'ArrowDown' && n) { ev.preventDefault(); sugIdx = (sugIdx + 1) % n; renderSuggest(); return; }
    if (ev.key === 'ArrowUp' && n) { ev.preventDefault(); sugIdx = (sugIdx - 1 + n) % n; renderSuggest(); return; }
    if (ev.key === 'Escape' && !box.hidden) { ev.preventDefault(); ev.stopPropagation(); box.hidden = true; return; }
    if (ev.key !== 'Enter') return;
    ev.preventDefault(); ev.stopPropagation();
    if (sugIdx >= 0 && n) { pickSuggest(sugIdx); return; }
    // несколько тегов — через запятую или #; пробелы внутри тега становятся «_» (так требует Obsidian)
    const add = ev.target.value.split(/[,;#]+/).map(cleanTag).filter(Boolean);
    ev.target.value = '';
    if (add.length) { applyTags(popTags().concat(add)); $('qp-suggest').hidden = true; }
    else if (pop && (pop.mode === 'draft' || popDirty())) commitPop();
  });

  // ---------- подсказки ссылок [[…]] в тексте заметки ----------
  function linkTargets() {
    const out = [];
    const seen = new Set();
    const add = (name, kind) => { name = linkName(name || ''); if (name && !seen.has(name.toLowerCase())) { seen.add(name.toLowerCase()); out.push({ name, kind }); } };
    for (const e of L.entries) { const m = L.metas[e.id]; if (m && m.title) add(m.title, 'книга'); }
    for (const e of L.entries) { const m = L.metas[e.id]; if (m && m.authors) m.authors.forEach((a) => add(a, 'автор')); }
    return out;
  }
  function attachLinkSuggest(ta, box) {
    let idx = 0, list = [], q0 = null;
    const ctx = () => { const before = ta.value.slice(0, ta.selectionStart); const m = before.match(/\[\[([^\[\]\n|]*)$/); return m ? m[1] : null; };
    const render = () => {
      const q = ctx(); q0 = q;
      if (q == null) { box.hidden = true; return; }
      const low = q.toLowerCase();
      list = linkTargets().filter((t) => t.name.toLowerCase().includes(low)).slice(0, 7);
      if (q.trim() && !list.some((t) => t.name.toLowerCase() === low)) list.push({ name: q.trim(), kind: 'новая' });
      if (!list.length) { box.hidden = true; return; }
      idx = Math.min(idx, list.length - 1);
      box.innerHTML = list.map((t, i) => '<button class="qs-item' + (i === idx ? ' sel' : '') + '" data-i="' + i + '"><span class="qs-kind">' + t.kind + '</span>' + esc(t.name) + '</button>').join('');
      box.hidden = false;
    };
    const pick = (i) => {
      const t = list[i]; if (!t) return;
      const pos = ta.selectionStart, before = ta.value.slice(0, pos), after = ta.value.slice(pos);
      const start = before.length - q0.length;
      const rest = after.startsWith(']]') ? after.slice(2) : after;
      ta.value = before.slice(0, start) + t.name + ']]' + rest;
      const caret = start + t.name.length + 2;
      ta.setSelectionRange(caret, caret);
      box.hidden = true;
      ta.dispatchEvent(new Event('input'));
    };
    ta.addEventListener('input', () => { idx = 0; render(); });
    ta.addEventListener('click', render);
    ta.addEventListener('blur', () => setTimeout(() => { box.hidden = true; }, 120));
    ta.addEventListener('keydown', (ev) => {
      if (box.hidden) return;
      if (ev.key === 'ArrowDown') { ev.preventDefault(); idx = (idx + 1) % list.length; render(); }
      else if (ev.key === 'ArrowUp') { ev.preventDefault(); idx = (idx - 1 + list.length) % list.length; render(); }
      else if (ev.key === 'Enter' || ev.key === 'Tab') { ev.preventDefault(); ev.stopPropagation(); pick(idx); }
      else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); box.hidden = true; }
    });
    box.addEventListener('mousedown', (ev) => { ev.preventDefault(); const b = ev.target.closest('[data-i]'); if (b) pick(+b.dataset.i); });
  }
  attachLinkSuggest(qpBody, $('qp-link-suggest'));

  $('qp-save').onclick = () => commitPop();
  $('qp-cancel').onclick = () => hideQuotePop();
  $('qp-close').onclick = () => { if (popDirty() && !confirmLeave()) return; hideQuotePop(); };
  $('qp-delete').onclick = () => { const it = pop && itemById(pop.kind, pop.id); if (it) deleteItem(pop.kind, it); hideQuotePop(); };
  // не терять написанное случайным кликом мимо
  function confirmLeave() {
    quotePop.classList.remove('shake'); void quotePop.offsetWidth; quotePop.classList.add('shake');
    quoteNotice('Есть несохранённый текст — «Сохранить» или «Отмена»', true);
    return false;
  }

  // удаление: сразу из «Полки», из дневника — через несколько секунд, если не нажали «Отменить»
  async function deleteItem(kind, it) {
    const bookId = R.id;
    const backup = Object.assign({}, it); delete backup.kind;
    if (kind === 'note') setBookNotes(bookNotes().filter((x) => x.id !== it.id));
    else setBookQuotes(bookQuotes().filter((x) => x.id !== it.id));
    paintQuotes(); refreshLists();
    const pending = native && it.file ? { file: it.file, id: it.id } : null;
    if (pending) {
      deletedDiaryItems.add(it.id);
      LS.set('pendingDeletes', LS.get('pendingDeletes', []).concat(pending));
    }
    toastAction('Цитата удалена', 'Отменить', () => {
      if (pending) {
        clearTimeout(deleteGraceTimers.get(it.id));
        deleteGraceTimers.delete(it.id);
        deletedDiaryItems.delete(it.id);
        forgetPendingDelete(pending);
      }
      const store = kind === 'note' ? 'notes' : 'quotes';
      const all = LS.get(store, {});
      all[bookId] = (all[bookId] || []).concat(backup).sort((a, b) => a.ch - b.ch || a.off - b.off);
      LS.set(store, all);
      if (R.id === bookId) { paintQuotes(); refreshLists(); }
      toast('Восстановлено');
    }, 6000);
    if (pending) deleteGraceTimers.set(it.id, setTimeout(() => {
      deleteGraceTimers.delete(it.id);
      flushPendingDelete(pending);
    }, 6000));
  }

  // у каждого тега свой постоянный цвет
  const TAG_COLORS = ['#e8603c', '#d4972a', '#7d9a36', '#2c9a8c', '#4a7fc4', '#8b5bb0', '#c94f7c', '#6f7d93'];
  let tagColors = LS.get('tagColors', {});
  const tagIdx = (t) => Object.hasOwn(tagColors, t) ? tagColors[t] : hash(String(t).toLowerCase()) % TAG_COLORS.length;
  const tagColor = (t) => TAG_COLORS[tagIdx(t)];
  (function tagStyles() {
    const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)).join(',');
    const st = document.createElement('style');
    st.textContent = TAG_COLORS.map((c, i) =>
      '::highlight(quote-' + i + ') { background-color: rgba(' + rgb(c) + ', .15); text-decoration: underline; text-decoration-color: rgba(' + rgb(c) + ', .75); text-decoration-thickness: 1.5px; text-underline-offset: 4px; }').join('\n');
    document.head.appendChild(st);
  })();
  const tagChip = (t, cls) => '<span class="' + (cls || 'tag-mini') + '" style="--tc:' + tagColor(t) + '">#' + esc(t) + '</span>';
  const itemColor = (it) => it.tags && it.tags.length ? tagColor(it.tags[0]) : TAG_COLORS[0];

  // подсветка записей на странице + значки ✎ на полях
  const HL_KEYS = ['quote'].concat(TAG_COLORS.map((c, i) => 'quote-' + i));
  function paintQuotes() {
    if (!window.Highlight || !CSS.highlights || !R.book || !R.nodes) return;
    const groups = {};
    for (const it of allItems()) if (it.ch === R.ch) {
      const key = it.tags && it.tags.length ? 'quote-' + tagIdx(it.tags[0]) : 'quote';
      try { (groups[key] = groups[key] || []).push(rangeAt(it.off, it.len)); } catch (e) { /* ок */ }
    }
    for (const k of HL_KEYS) {
      if (groups[k]) { const h = new Highlight(...groups[k]); h.priority = 0; CSS.highlights.set(k, h); }
      else CSS.highlights.delete(k);
    }
    $('pins').innerHTML = '';
    clearTimeout(R.pinT);
    R.pinT = setTimeout(paintPins, S.anim && !isScroll() ? 460 : 0);
  }
  function paintPins() {
    const box = $('pins');
    box.innerHTML = '';
    if (!R.book || !R.nodes || reader.hidden) return;
    const sr = stage.getBoundingClientRect(), vr = textRect();
    const twoCol = R.geo && R.geo.cols === 2 && !isScroll();
    const used = [];
    for (const it of allItems()) {
      if (it.ch !== R.ch || !(it.kind === 'note' || it.note)) continue;
      let r = null;
      try { r = Array.from(rangeAt(it.off, it.len).getClientRects()).find((x) => x.width > 0 && x.left >= vr.left - 2 && x.right <= vr.right + 2 && x.top >= vr.top - 2 && x.bottom <= vr.bottom + 2); } catch (e) { /* ок */ }
      if (!r) continue;
      const left = !twoCol || r.left < vr.left + vr.width / 2;
      let top = r.top - sr.top + r.height / 2 - 12;
      const side = left ? 'l' : 'r';
      while (used.some((u) => u.side === side && Math.abs(u.top - top) < 26)) top += 26;
      used.push({ side, top });
      const b = document.createElement('button');
      b.className = 'note-pin';
      const px = Math.max(2, Math.min(sr.width - 26, left ? vr.left - sr.left - 38 : vr.right - sr.left + 14));
      b.style.cssText = 'top:' + top + 'px;left:' + px + 'px;--tc:' + itemColor(it);
      b.dataset.kind = it.kind; b.dataset.id = it.id;
      b.title = shorten((it.kind === 'note' ? it.body : it.note) || '', 220);
      b.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg>';
      box.appendChild(b);
    }
  }
  $('pins').addEventListener('click', (ev) => {
    const b = ev.target.closest('.note-pin'); if (!b) return;
    ev.stopPropagation();
    const it = itemById(b.dataset.kind, b.dataset.id); if (!it) return;
    const r = b.getBoundingClientRect();
    openSaved(Object.assign({ kind: b.dataset.kind }, it), [r]);
  });
  viewport.addEventListener('scroll', () => { if (isScroll()) { cancelAnimationFrame(R.pinRaf); R.pinRaf = requestAnimationFrame(paintPins); } });
  window.__paintQuotes = paintQuotes;
  window.__flipSeek = (f) => { if (FLIP.cur) FLIP.cur.seek(f); return !!FLIP.cur; };
  window.__flipReady = () => FLIP.key === cloneKey();
  window.__endShown = () => !!R.endShown;
  window.__flipActive = () => !!FLIP.cur;
  window.__migrateQuotes = migrateQuotes;
  window.__syncBook = () => syncBook().catch((e) => console.warn(e));
  window.__loadState = async () => { await loadStateFromDiary(); await runPendingDeletes(); };
  window.__saveStateSoon = saveStateSoon;
  window.__saveStateNow = () => { if (stateTimer) saveStateNow(); };
  window.__cancelDraft = () => cancelDraft();
  window.__popDirty = () => popDirty();
  window.__confirmLeave = () => confirmLeave();
  // клик по подсвеченному фрагменту — его цитата
  function quoteAtPoint(x, y) {
    const list = allItems().filter((it) => it.ch === R.ch);
    if (!list.length || !document.caretRangeFromPoint) return null;
    const cr = document.caretRangeFromPoint(x, y);
    if (!cr || !flow.contains(cr.startContainer)) return null;
    const off = logAt(cr.startContainer, cr.startOffset);
    const hit = list.filter((it) => off >= it.off && off <= it.off + it.len);
    return hit.find((it) => it.kind === 'quote') || hit[0] || null;
  }

  // текст мысли: ссылки [[…]] — просто цветным словом
  const wikiHtml = (t) => esc(t).replace(/\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g, (m, a, b) => '<span class="wl">' + (b || a) + '</span>');

  async function previewBookImpression(body, rating, button) {
    if (!R.book || R.filePreview || button.disabled || sharePreview.open || !body.trim()) return;
    const book = R.book;
    const title = bookTitle() || 'Без названия';
    const author = book.authors.join(', ') || bookAuthor();
    const cover = book.cover || L.metas[R.id]?.cover;
    const plain = document.createElement('template');
    plain.innerHTML = wikiHtml(body);
    const text = plain.content.textContent.trim().split(/\r?\n/).map((line) => typoText(line.trim())).join('\n');
    const name = (title.slice(0, 96) + ' — впечатление.png').replace(/[<>:"/\\|?*]/g, '');
    button.disabled = true;
    try {
      const blob = await window.PolkaImpressionCard.render({ text, title, author, cover, rating });
      if (!reader.hidden && R.book === book && button.isConnected && !button.hidden) {
        showSharePreview(blob, { title: 'Впечатление о книге', name, savePng: native?.saveImpressionPng, trigger: button });
      }
    } catch (error) {
      toast(error.message || 'Не удалось создать изображение впечатления');
    } finally {
      button.disabled = false;
    }
  }

  // вкладка «Цитаты»
  function renderQuotesList() {
    const list = allItems();
    $('q-list').innerHTML = list.length ? list.map((q) => {
      const body = q.kind === 'note' ? q.body : q.note;
      return '<div class="bm-row" data-qkind="' + q.kind + '"><button class="toc-item bm" data-qid="' + esc(q.id) + '" style="--tc:' + (q.tags && q.tags.length ? tagColor(q.tags[0]) : 'var(--faint)') + '">' +
        (q.text ? '<span class="bm-snippet q-snip">' + esc(q.text) + '</span>' : '') +
        (body ? '<span class="n-body small">' + wikiHtml(shorten(body, 200)) + '</span>' : '') +
        '<span class="bm-meta">' + Math.round((q.pct || 0) * 100) + '%' + (q.chapter ? ' · ' + esc(q.chapter) : '') +
        '</span>' + ((q.tags || []).length ? '<span class="tag-row">' + q.tags.map((t) => tagChip(t)).join('') + '</span>' : '') + '</button>' +
        '<button class="icon-btn bm-del" data-qdel="' + esc(q.id) + '" title="Удалить цитату"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>';
    }).join('')
      : '<div class="list-empty">Цитат пока нет.<br>Выделите текст и нажмите <b>Цитата</b>.</div>';
  }
  $('q-list').addEventListener('click', (ev) => {
    const row = ev.target.closest('[data-qkind]'), button = ev.target.closest('[data-qid], [data-qdel]');
    if (!row || !button) return;
    const kind = row.dataset.qkind;
    const item = itemById(kind, button.dataset.qid || button.dataset.qdel);
    if (!item) return;
    if (button.dataset.qdel) deleteItem(kind, item);
    else previewInBook(item.ch, item.off);
  });

  // вкладка «О книге»: впечатление читателя и сведения из файла
  function renderBookImpression() {
    const bt = (allBookThoughts()[R.id] || {}).body || '';
    const { series, annotation, publication } = R.book;
    const facts = [
      ['Серия', series],
      ['Издательство', publication?.publisher],
      ['Год издания', publication?.year],
      ['ISBN', publication?.isbn],
    ].filter(([, value]) => value);
    const info = facts.length
      ? '<div class="bn-card"><div class="bn-head">Сведения об издании</div><dl class="bn-facts">' +
        facts.map(([label, value]) => '<div><dt>' + label + '</dt><dd>' + esc(value) + '</dd></div>').join('') + '</dl></div>'
      : '';
    $('n-list').innerHTML =
      '<div class="bn-card" id="bn-card">' +
        '<div class="bn-head">Общее впечатление</div>' +
        '<div id="bn-rating"></div>' +
        '<div class="bn-view' + (bt ? '' : ' is-empty') + '" id="bn-view">' + (bt ? wikiHtml(bt).replace(/\n/g, '<br>') : 'Впечатление о книге…') + '</div>' +
        (bt.trim() ? '<div class="bn-share-row" id="bn-share-row"><button type="button" class="link-btn impression-share qp-export" id="bn-share">' +
          qpShare.querySelector('svg').outerHTML + 'Поделиться</button></div>' : '') +
        '<div class="bn-edit" id="bn-edit" hidden><div class="ta-wrap"><textarea id="bn-ta" placeholder="Мои мысли о книге…"></textarea><div class="qp-suggest link-suggest" id="bn-link-suggest" hidden></div></div>' +
          '<div class="bn-foot"><button class="link-btn" id="bn-cancel">Отмена</button><button class="qp-save" id="bn-save">Сохранить</button></div></div>' +
      '</div>' + info +
      (annotation ? '<div class="bn-card"><div class="bn-head">Аннотация</div><div class="bn-annotation">' + annotation + '</div></div>' : '');
    $('n-list').querySelectorAll('.bn-annotation a').forEach((link) => link.replaceWith(...link.childNodes));
    mountBookRating($('bn-rating'), bookRating(R.id), async (rating) => {
      const id = R.id;
      if (rating === bookRating(id)) return;
      const status = await saveBookRating(rating, noteCtx());
      const host = $('bn-rating');
      if (R.id === id && host && +host.dataset.rating === rating && rating !== bookRating(id)) renderBookImpression();
      toast(status.message, status.failed ? 5000 : undefined);
    });
    const ta = $('bn-ta');
    const share = $('bn-share');
    const shareRow = $('bn-share-row');
    if (share) share.onclick = () => previewBookImpression(bt, +$('bn-rating').dataset.rating, share);
    attachLinkSuggest(ta, $('bn-link-suggest'));
    ta.addEventListener('input', () => autoGrow(ta));
    ta.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); $('bn-save').click(); } if (ev.key === 'Escape') { ev.stopPropagation(); $('bn-cancel').click(); } });
    $('bn-view').onclick = () => { $('bn-view').hidden = true; $('bn-edit').hidden = false; if (shareRow) shareRow.hidden = true; ta.value = bt; autoGrow(ta); ta.focus(); };
    $('bn-cancel').onclick = () => { $('bn-view').hidden = false; $('bn-edit').hidden = true; if (shareRow) shareRow.hidden = false; };
    $('bn-save').onclick = async () => {
      const body = ta.value.replace(/\s+$/, '');
      const ctx = noteCtx();
      const status = await saveBookThoughts(body, ctx);
      if (R.book && R.id === ctx.id) renderBookImpression();
      toast(status.message, status.failed ? 5000 : undefined);
    };
  }

  // ---------- управление тегами ----------
  // Теги хранятся у самих записей (цитат и заметок) + список недавних для подсказок.
  function tagStats() {
    const counts = {};
    for (const store of ['quotes', 'notes']) for (const list of Object.values(LS.get(store, {}))) for (const it of list) for (const t of it.tags || []) counts[t] = (counts[t] || 0) + 1;
    for (const t of recentTags()) if (!(t in counts)) counts[t] = 0;
    const coll = new Intl.Collator('ru', { sensitivity: 'base' });
    return Object.entries(counts).sort((a, b) => b[1] - a[1] || coll.compare(a[0], b[0]));
  }
  const plural3 = (n) => n + ' ' + plural(n, 'запись', 'записи', 'записей');
  function renderTagManager() {
    const st = tagStats();
    $('tp-list').innerHTML = st.length ? st.map(([t, n]) =>
      '<div class="tp-row" data-tag="' + esc(t) + '"><button type="button" class="tp-color" title="Изменить цвет" aria-label="Изменить цвет тега ' + esc(t) + '"><span class="qs-dot" style="background:' + tagColor(t) + '"></span></button>' +
      '<button class="tp-name" title="Переименовать">#' + esc(t) + '</button>' +
      '<span class="tp-count">' + (n ? plural3(n) : 'не используется') + '</span>' +
      '<button class="icon-btn tp-del" title="' + (n ? 'Убрать тег из всех записей' : 'Забыть тег') + '"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>').join('')
      : '<div class="list-empty">Тегов пока нет.</div>';
  }
  // заменить/убрать тег во всех книгах и в файлах дневника
  async function tagOp(oldT, newT) {
    if (Object.hasOwn(tagColors, oldT) && oldT !== newT) {
      const colors = { ...tagColors };
      if (newT && !Object.hasOwn(colors, newT)) Object.defineProperty(colors, newT, { value: colors[oldT], enumerable: true });
      delete colors[oldT];
      if (LS.set('tagColors', colors)) tagColors = colors;
    }
    const changed = [];
    for (const store of ['quotes', 'notes']) {
      const all = LS.get(store, {});
      for (const list of Object.values(all)) for (const it of list) {
        if (!(it.tags || []).includes(oldT)) continue;
        it.tags = Array.from(new Set(it.tags.map((x) => x === oldT ? newT : x).filter(Boolean)));
        if (it.file) changed.push(it);
      }
      LS.set(store, all);
    }
    LS.set('quoteTags', Array.from(new Set(recentTags().map((x) => x === oldT ? newT : x).filter(Boolean))));
    if (native) for (const it of changed) await serial(async () => {
      const md = await native.noteRead(it.file);
      if (md == null) return;
      const lines = md.split('\n');
      const blk = findBlock(lines, it.id);
      if (!blk) return;
      const parts = lines[blk.foot].replace(/^>\s?/, '').split(' · ');
      if (parts[0].trim().startsWith('#')) parts.shift();
      if (it.tags.length) parts.unshift(it.tags.map((t) => '#' + t).join(' '));
      lines[blk.foot] = '> ' + parts.join(' · ');
      await native.noteWrite(it.file, tidy(lines));
    });
    if (R.book) { paintQuotes(); refreshLists(); }
    if (reader.hidden) renderLibrary();
    renderTagManager();
  }
  $('tp-list').addEventListener('click', (event) => {
    const row = event.target.closest('.tp-row');
    if (!row) return;
    const choice = event.target.closest('[data-tag-color]');
    if (choice) {
      const colors = { ...tagColors, [row.dataset.tag]: Number(choice.dataset.tagColor) };
      if (!LS.set('tagColors', colors)) return;
      tagColors = colors;
      if (R.book) { paintQuotes(); refreshLists(); }
      if (reader.hidden) renderLibrary();
      renderTagManager();
      [...$('tp-list').querySelectorAll('.tp-row')].find((item) => item.dataset.tag === row.dataset.tag)?.querySelector('.tp-color')?.focus();
      return;
    }
    if (!event.target.closest('.tp-color')) return;
    const open = row.querySelector('.tp-colors');
    $('tp-list').querySelector('.tp-colors')?.remove();
    if (open) return;
    row.insertAdjacentHTML('beforeend', '<div class="tp-colors" role="group" aria-label="Цвет тега">' + TAG_COLORS.map((color, i) =>
      '<button type="button" data-tag-color="' + i + '" aria-pressed="' + (i === tagIdx(row.dataset.tag)) + '" aria-label="' +
      ['Оранжевый', 'Янтарный', 'Оливковый', 'Бирюзовый', 'Синий', 'Фиолетовый', 'Розовый', 'Серо-синий'][i] +
      '" style="--tag-swatch:' + color + '"></button>').join('') + '</div>');
  });
  $('set-tags').onclick = (ev) => {
    ev.stopPropagation();
    $('settings').hidden = true; $('btn-settings').classList.remove('active');
    $('lib-settings').hidden = true; $('btn-lib-settings').classList.remove('active');
    renderTagManager();
    $('tags-pop').hidden = false;
  };
  $('tp-close').onclick = () => { $('tags-pop').hidden = true; };
  document.addEventListener('mousedown', (ev) => { if (!$('tags-pop').hidden && !ev.target.closest('#tags-pop') && !ev.target.closest('#set-tags')) $('tags-pop').hidden = true; });
  $('tp-list').addEventListener('click', async (ev) => {
    const row = ev.target.closest('.tp-row'); if (!row) return;
    const t = row.dataset.tag;
    const n = (tagStats().find((x) => x[0] === t) || [t, 0])[1];
    if (ev.target.closest('.tp-del')) {
      const btn = ev.target.closest('.tp-del');
      // тег с записями — подтверждение вторым кликом
      if (n && !btn.classList.contains('confirm')) {
        btn.classList.add('confirm'); btn.innerHTML = 'убрать из ' + n + '?';
        setTimeout(() => { if (btn.isConnected) renderTagManager(); }, 3500);
        return;
      }
      await tagOp(t, null);
      toast(n ? 'Тег #' + t + ' убран из ' + plural3(n) : 'Тег #' + t + ' забыт');
      return;
    }
    if (ev.target.closest('.tp-name')) {
      const nameBtn = ev.target.closest('.tp-name');
      const inp = document.createElement('input');
      inp.className = 'tp-input'; inp.value = t; inp.maxLength = 40;
      nameBtn.replaceWith(inp); inp.focus(); inp.select();
      let done = false;
      const finish = async (ok) => {
        if (done) return; done = true;
        const nt = cleanTag(inp.value);
        if (ok && nt && nt !== t) { await tagOp(t, nt); toast('#' + t + ' → #' + nt); } else renderTagManager();
      };
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); finish(true); } if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); } });
      inp.addEventListener('blur', () => finish(true));
    }
  });

  // настройки
  function syncQuoteSettings() {
    const d = S.quotesDir;
    const books = LS.get('folder', '');
    $('set-qdir').textContent = d ? d.split(/[\\/]/).filter(Boolean).slice(-2).join(' / ') : (books ? 'Читательский дневник' : 'не выбрана');
    $('set-qdir').title = d || (books ? books + ' / Читательский дневник' : '');
    $('set-lang').value = S.lang || 'ru';
    $('set-sort').value = S.sort || 'recent';
    $('folder-name').textContent = Src.folderName() || 'выбрать'; $('btn-folder').title = LS.get('folder', '') || 'Выбрать папку с книгами';
  }
  $('set-qdir').onclick = async (ev) => {
    ev.stopPropagation();
    if (!native) { toast('Папку дневника можно выбрать в программе Polka.exe'); return; }
    const p = await native.pickFolder('Папка читательского дневника');
    if (p) { S.quotesDir = p; saveSettings(); syncQuoteSettings(); toast('Новые записи будут сохраняться в эту папку'); }
  };
  $('set-lang').onchange = (ev) => { S.lang = ev.target.value; saveSettings(); };
  syncQuoteSettings();
  (async () => { const v = native && native.version ? await native.version() : 'веб-версия'; const b = document.querySelector('.lib-brand'); if (b) b.title = 'Полка ' + v + ' · сборка ' + BUILD_DATE; })();

  document.addEventListener('mousedown', (ev) => {
    if (sharePreview.open) return;
    if (!infoCard.hidden && !ev.target.closest('#info-card')) { infoCard.hidden = true; R.cardToken = null; }
    if (!quotePop.hidden && !ev.target.closest('#quote-pop') && !ev.target.closest('.note-pin')) { if (popDirty()) confirmLeave(); else hideQuotePop(); }
  });

  // ссылки polka://open?book=…&ch=…&off=…
  // Вспышка помогает найти место по ссылке без сохранённой отметки.
  function flashAt(off, len) {
    let rects = [];
    try { const vr = viewport.getBoundingClientRect(); rects = Array.from(rangeAt(off, Math.max(1, len)).getClientRects()).filter((r) => r.width > 1 && r.left >= vr.left - 2 && r.right <= vr.right + 2 && r.top >= vr.top - 2 && r.bottom <= vr.bottom + 2); } catch (e) { /* ок */ }
    if (!rects.length) return;
    for (const r of rects.slice(0, 40)) {
      const d = document.createElement('div');
      d.className = 'flash-mark';
      d.style.cssText = 'left:' + (r.left - 3) + 'px;top:' + (r.top - 1) + 'px;width:' + (r.width + 6) + 'px;height:' + (r.height + 2) + 'px';
      document.body.appendChild(d);
      setTimeout(() => d.remove(), 2600);
    }
  }
  function paintNotebookSelection() {
    if (!window.Highlight || !CSS.highlights) return;
    const mark = R.notebookSelection;
    if (mark && mark.ch === R.ch && R.nodes && mark.off < R.domLen) {
      const range = rangeAt(mark.off, Math.min(mark.len, R.domLen - mark.off));
      const highlight = new Highlight(range);
      highlight.priority = 1;
      CSS.highlights.set('notebook-selection', highlight);
    } else CSS.highlights.delete('notebook-selection');
  }
  function openLibraryItem(id, it) {
    return openLink(polkaLinkFor(id, it), { scrollTop: $('lib-main').scrollTop });
  }
  async function openArchivedReference(entry, at, options) {
    const progressAt = progress()[entry.id] || { ch: 0, off: 0 };
    const libraryReturn = { scrollTop: $('lib-main').scrollTop, archivePreview: true };
    await openEntry(entry, { ch: at?.ch ?? progressAt.ch, off: at?.off ?? progressAt.off, libraryReturn }, options);
    if (!R.book || R.id !== entry.id || R.previewReturn !== libraryReturn) return;
    const dialog = $('archive-choice');
    dialog.returnValue = '';
    dialog.showModal();
  }

  function openArchivedBookFromNotebook(entry, padAnchor) {
    return openArchivedReference(entry, null, { withPad: true, padAnchor });
  }

  $('archive-preview-book').onclick = () => $('archive-choice').close('preview');
  $('archive-restore-book').onclick = () => {
    if (!setArchived('book', R.id, false)) { toast('Не удалось вернуть книгу из архива'); return; }
    R.previewReturn = null;
    dropBackPill();
    savePos();
    $('archive-choice').close('restore');
  };
  $('archive-choice').addEventListener('close', (event) => {
    if (!event.currentTarget.returnValue && R.previewReturn?.archivePreview) closeBook(false);
  });

  async function openLink(url, libraryReturn) {
    const m = String(url).match(/[?&]book=([^&]+)/);
    if (!m) { toast('Ссылка повреждена'); return; }
    let id;
    try { id = decodeURIComponent(m[1]); } catch (err) { toast('Ссылка повреждена'); return; }
    const num = (k) => { const x = String(url).match(new RegExp('[?&]' + k + '=(\\d+)')); return x ? +x[1] : null; };
    const ch = num('ch'), off = num('off'), len = num('len');
    for (let i = 0; i < 100 && (L.scanning || !L.entries.length); i++) await sleep(100);
    const e = L.entries.find((x) => bookKeyMatches(id, x.id));
    if (!e) { toast('Книга из ссылки не найдена в папке'); return; }
    const wasOpen = R.book && R.id === e.id && !reader.hidden;
    if (wasOpen) {
      if (ch != null) await previewInBook(ch, off || 0);
    } else if (libraryReturn && isArchived('book', e.id)) await openArchivedReference(e, ch != null ? { ch, off: off || 0 } : null);
    else await openEntry(e, ch != null ? { ch, off: off || 0, libraryReturn } : null);
    if (!R.book || R.id !== e.id) return;
    if (ch != null && ch >= R.book.chapters.length) { toast(wasOpen ? 'Место из ссылки не найдено в книге' : 'Место из ссылки не найдено — книга открыта там, где вы остановились', 4000); return; }
    if (num('selection') === 1 && off != null && len > 0 && R.ch === ch && R.off === off && R.previewReturn && !reader.hidden && window.Highlight && CSS.highlights) {
      R.notebookSelection = { ch, off, len };
      paintNotebookSelection();
      return;
    }
    if (ch != null) {
      await sleep(250);
      if (R.id !== e.id || R.ch !== ch || !R.previewReturn || reader.hidden) return;
      const target = off || 0;
      if (window.Highlight && CSS.highlights &&
          allItems().some((it) => it.ch === ch && it.off <= target && target < it.off + it.len)) return;
      flashAt(target, len || 40);
    }
  }

  // ============================================================
  //                    Справка (F1, шестерёнка на главной)
  // ============================================================
  function toggleHelp(on) {
    const h = $('help'), show = on === undefined ? h.hidden : on;
    h.hidden = !show;
    if (show) { $('lib-settings').hidden = true; $('btn-lib-settings').classList.remove('active'); $('help-body').scrollTop = 0; LS.set('helpSeen', true); }
  }
  $('btn-help').onclick = () => toggleHelp(true);
  const TG = 'https://t.me/polka_reader_win';
  const openTg = () => { if (native) native.openExternal(TG); else window.open(TG, '_blank', 'noopener'); };
  $('btn-tg').onclick = openTg; $('help-tg').onclick = openTg;
  (async () => { const v = native && native.version ? await native.version() : ''; $('help-ver').textContent = v ? v : ''; })();
  $('help-close').onclick = () => toggleHelp(false);
  $('help').addEventListener('mousedown', (ev) => { if (ev.target.id === 'help') toggleHelp(false); });
  $('help-nav').onclick = (ev) => { const a = ev.target.closest('[data-h]'); if (a) $(a.dataset.h).scrollIntoView({ block: 'start' }); };
  $('help-body').addEventListener('scroll', () => {
    const top = $('help-body').getBoundingClientRect().top + 40;
    let cur = null; for (const sec of $('help-body').querySelectorAll('section')) if (sec.getBoundingClientRect().top <= top) cur = sec.id;
    document.querySelectorAll('#help-nav a').forEach((a) => a.classList.toggle('on', a.dataset.h === (cur || 'h-lib')));
  });
  // один раз — тихая подсказка о справке
  setTimeout(() => { if (!LS.get('helpSeen', false) && !LS.get('helpHinted', false) && $('help').hidden) { LS.set('helpHinted', true); toast('F1 — как пользоваться Полкой', 4500); } }, 2500);

  // ============================================================
  //                    Иллюстрация крупно
  // ============================================================
  const zoomEl = $('zoom'), zImg = $('zoom-img');
  const Z = { s: 1, x: 0, y: 0, fit: 1, w: 1, h: 1, drag: null, moved: false };
  function zoomable(im) {
    if (im.localName === 'img') return !im.classList.contains('inline') && (im.naturalWidth >= 80 || im.naturalHeight >= 80);
    return !!imgSrc(im);
  }
  function imgSrc(im) {
    if (im.localName === 'img') return im.currentSrc || im.src;
    return im.getAttribute('href') || im.getAttribute('xlink:href') || '';
  }
  function zApply(anim) {
    zImg.classList.toggle('anim', !!anim);
    zImg.style.transform = 'translate(' + Z.x.toFixed(1) + 'px,' + Z.y.toFixed(1) + 'px) scale(' + Z.s.toFixed(4) + ')';
    zoomEl.classList.toggle('zoomed', Z.s > Z.fit * 1.01);
  }
  function zClamp() {
    const W = window.innerWidth, H = window.innerHeight, w = Z.w * Z.s, h = Z.h * Z.s;
    Z.x = w <= W ? (W - w) / 2 : Math.min(0, Math.max(W - w, Z.x));
    Z.y = h <= H ? (H - h) / 2 : Math.min(0, Math.max(H - h, Z.y));
  }
  function zoomFit(anim) {
    const W = window.innerWidth, H = window.innerHeight;
    // маленькие картинки увеличиваем, но не больше чем вдвое — иначе расплывутся
    Z.fit = Math.min((W - 96) / Z.w, (H - 96) / Z.h, Math.max(1, 2));
    Z.s = Z.fit;
    zClamp(); zApply(anim);
  }
  function zoomAt(ns, cx, cy, anim) {
    ns = Math.max(Z.fit, Math.min(Math.max(Z.fit * 6, 4), ns));
    if (ns <= Z.fit * 1.001) { zoomFit(anim); return; }
    Z.x = cx - (cx - Z.x) * ns / Z.s; Z.y = cy - (cy - Z.y) * ns / Z.s; Z.s = ns;
    zClamp(); zApply(anim);
  }
  const zoomBy = (f) => zoomAt(Z.s * f, window.innerWidth / 2, window.innerHeight / 2, true);
  async function openZoom(im) {
    const src = imgSrc(im);
    if (!src) return;
    zImg.src = src;
    try { await zImg.decode(); } catch (e) { return; }
    const r = im.getBoundingClientRect();
    Z.w = zImg.naturalWidth || r.width || 1; Z.h = zImg.naturalHeight || r.height || 1;
    zImg.style.width = Z.w + 'px'; zImg.style.height = Z.h + 'px';
    zoomEl.hidden = false;
    // картинка «вырастает» из своего места на странице
    const k = Math.min(r.width / Z.w, r.height / Z.h) || 0.5;
    Z.s = k; Z.x = r.left + (r.width - Z.w * k) / 2; Z.y = r.top + (r.height - Z.h * k) / 2;
    zApply(false);
    void zImg.offsetWidth;
    zoomFit(true);
    const hint = $('zoom-hint');
    hint.classList.remove('show'); void hint.offsetWidth; hint.classList.add('show');
  }
  function closeZoom() { zoomEl.hidden = true; zImg.removeAttribute('src'); }
  zoomEl.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    const d = ev.deltaMode === 1 ? ev.deltaY * 30 : ev.deltaY;
    zoomAt(Z.s * Math.exp(-d * 0.0022), ev.clientX, ev.clientY, false);
  }, { passive: false });
  zoomEl.addEventListener('mousedown', (ev) => {
    if (ev.button !== 0) return;
    Z.drag = { x: ev.clientX, y: ev.clientY, ox: Z.x, oy: Z.y }; Z.moved = false;
    ev.preventDefault();
  });
  window.addEventListener('mousemove', (ev) => {
    if (!Z.drag) return;
    const dx = ev.clientX - Z.drag.x, dy = ev.clientY - Z.drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) { Z.moved = true; zoomEl.classList.add('dragging'); }
    if (!Z.moved || !zoomEl.classList.contains('zoomed')) return;
    Z.x = Z.drag.ox + dx; Z.y = Z.drag.oy + dy;
    zClamp(); zApply(false);
  });
  window.addEventListener('mouseup', () => { Z.drag = null; zoomEl.classList.remove('dragging'); });
  zoomEl.addEventListener('click', (ev) => {
    if (Z.moved) { Z.moved = false; return; }
    if (ev.target.closest('#zoom-close')) { closeZoom(); return; }
    if (ev.target === zImg) {
      if (zoomEl.classList.contains('zoomed')) zoomFit(true);
      else zoomAt(Math.max(1, Z.fit * 2.5), ev.clientX, ev.clientY, true);
      return;
    }
    closeZoom();
  });
  window.addEventListener('resize', () => { if (!zoomEl.hidden) zoomFit(false); });

  // ============================================================
  //              Записная книжка и «Вспомнить»
  // ============================================================
  const NB = { view: 'books', tag: null, book: null, mode: 'books', query: '', cards: [] };
  const ARCH = { query: '', open: null };

  function renderArchive() {
    const box = $('archive');
    PADV.spread?.dispose();
    PADV.spread = null;
    const books = archivedItems('book'), notebooks = archivedItems('pad');
    const records = pads(), own = ownNotebooks();
    const archivePads = Object.keys(notebooks).filter((id) => own[id] || !padEmpty(records[id])).map((id) => ({
      id, kind: 'pad', t: notebooks[id], title: own[id]?.title || L.metas[id]?.title || records[id]?.title || 'Блокнот',
      author: L.metas[id]?.authors?.[0] || records[id]?.author || '', body: padText(records[id]),
    }));
    const opened = ARCH.open && archivePads.find((item) => item.id === ARCH.open);
    if (opened) {
      const available = L.entries.some((entry) => entry.id === opened.id);
      openPadSpread(box, opened.id, opened.title, available, { archived: true, standalone: !!own[opened.id] });
      return;
    }
    ARCH.open = null;
    const archiveBooks = L.entries.filter((entry) => Object.hasOwn(books, entry.id)).map((entry) => ({
      ...bookInfo(entry), id: entry.id, kind: 'book', t: books[entry.id],
    }));
    const q = normQ(ARCH.query.trim());
    const cards = archiveBooks.concat(archivePads).filter((item) => !q || normQ(item.title + ' ' + item.author + ' ' + (item.body || '')).includes(q));
    cards.sort((a, b) => (b.t || 0) - (a.t || 0) || a.title.localeCompare(b.title, 'ru'));
    box.innerHTML = '<div class="pads-head"><h2>Архив</h2></div>' + (cards.length ? '<div class="pads-grid">' + cards.map((item) => {
      const open = item.kind === 'pad'
        ? '<button type="button" class="padc archive-pad-open" data-archive-open aria-label="' + esc('Блокнот: ' + item.title) + '" title="' + esc(item.title) + '">' +
          padCardArt(item.id, item.title, item.author) + '<span class="archive-subtitle">Блокнот</span></button>'
        : '<button type="button" class="archive-open" data-archive-open><span class="archive-art" aria-hidden="true">' + coverHtml(item.m, item.e.name) + '</span>' +
          '<span class="archive-title">' + esc(item.title) + '</span><span class="archive-subtitle">' + esc(item.author) + '</span></button>';
      return '<article class="archive-card" data-archive-id="' + esc(item.id) + '" data-archive-kind="' + item.kind + '">' +
        open +
        '<button type="button" class="archive-menu" data-archive-menu aria-label="Действия: ' + esc(item.title) + '">⋯</button></article>';
    }).join('') + '</div>' : '<p class="nothing">' + (q ? 'Ничего не найдено' : 'Архив пока пуст') + '</p>');
  }

  function closeArchivedPad() {
    ARCH.open = null;
    renderArchive();
  }

  function archiveMenu(card, x, y) {
    const { archiveId, archiveKind } = card.dataset;
    openCtx('<button data-act="restore-archive" data-archive-kind="' + esc(archiveKind) + '" data-archive-id="' + esc(archiveId) + '">Вернуть из архива</button>' +
      (archiveKind === 'pad' ? '<button data-act="delete-pad" data-archive-id="' + esc(archiveId) + '">Удалить блокнот</button>' : ''), x, y);
    $('ctx-menu').querySelector('button').focus();
  }

  $('archive').addEventListener('click', (event) => {
    const target = event.target;
    const menu = target.closest('[data-archive-menu]');
    if (menu) {
      const rect = menu.getBoundingClientRect();
      archiveMenu(menu.closest('.archive-card'), rect.left, rect.bottom + 4);
      return;
    }
    const open = target.closest('[data-archive-open]');
    if (open) {
      const { archiveId, archiveKind } = open.closest('.archive-card').dataset;
      if (archiveKind === 'pad') { ARCH.open = archiveId; renderArchive(); $('lib-main').scrollTop = 0; }
      else {
        const entry = L.entries.find((item) => item.id === archiveId);
        if (entry) openEntry(entry);
      }
      return;
    }
    if (target.closest('[data-pad-back]')) { closeArchivedPad(); return; }
    const customStyle = target.closest('[data-own-pad-style]');
    if (customStyle) { editOwnNotebook(customStyle.dataset.ownPadStyle); return; }
    const linkedBook = target.closest('[data-pad-book]');
    if (!linkedBook) return;
    const entry = L.entries.find((item) => item.id === linkedBook.dataset.padBook);
    if (!entry) return;
    const padAnchor = PADV.spread?.anchor();
    PADV.spread?.save();
    if (isArchived('book', entry.id)) openArchivedBookFromNotebook(entry, padAnchor);
    else openEntry(entry, null, { withPad: true, padAnchor });
  });

  $('archive').addEventListener('contextmenu', (event) => {
    const card = event.target.closest('.archive-card');
    if (!card) return;
    event.preventDefault();
    archiveMenu(card, event.clientX, event.clientY);
  });
  // дата без года, если год текущий
  const uiDate = (t) => new Date(t).getFullYear() === new Date().getFullYear() ? new Date(t).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' }) : ruDate(t);
  const normQ = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е');
  function bookLabel(id) {
    const m = L.metas[id] || {};
    const e = L.entries.find((x) => x.id === id);
    const name = e ? e.name : String(id).split('|')[0];
    return { title: m.title || name.replace(BOOK_RE, ''), author: (m.authors || []).join(', '), m, e, name };
  }
  // все цитаты и заметки из всех книг
  function everyItem() {
    const out = [];
    for (const [store, kind] of [['quotes', 'quote'], ['notes', 'note']]) {
      const all = LS.get(store, {});
      for (const id of Object.keys(all)) for (const it of all[id] || []) if (it && (it.text || it.body || it.note)) out.push(Object.assign({ kind, book: id }, it));
    }
    return out;
  }
  const recCount = (n) => n + ' ' + plural(n, 'запись', 'записи', 'записей');
  function nbCard(it, withBook) {
    const i = NB.cards.push(it) - 1;
    const body = it.kind === 'note' ? it.body : it.note;
    const tags = (it.tags || []).map((t) => tagChip(t)).join('');
    const where = withBook ? esc(bookLabel(it.book).title) + ' · ' : '';
    return '<div class="nb-card" data-nbi="' + i + '" style="--tc:' + itemColor(it) + '" title="Открыть в книге">' +
      (it.text ? '<div class="nb-t">' + esc(it.text) + '</div>' : '') +
      (body ? '<div class="nb-m">' + wikiHtml(body) + '</div>' : '') +
      '<div class="nb-f">' + tags + '<span>' + where + Math.round((it.pct || 0) * 100) + '% · ' + uiDate(it.t) + '</span>' + (it.kind === 'quote' ? '<button type="button" class="icon-btn nb-share" data-share-quote aria-label="Поделиться цитатой" title="Поделиться">' + qpShare.querySelector('svg').outerHTML + '</button>' : '') + '<span class="nb-go">открыть →</span></div></div>';
  }
  function renderNotebook() {
    const items = everyItem();
    const q = normQ(NB.query.trim());
    const labels = {};
    const lab = (id) => labels[id] || (labels[id] = bookLabel(id));
    const tagCount = {}, bookCount = {}, bookLast = {};
    for (const it of items) {
      for (const t of it.tags || []) tagCount[t] = (tagCount[t] || 0) + 1;
      bookCount[it.book] = (bookCount[it.book] || 0) + 1;
      bookLast[it.book] = Math.max(bookLast[it.book] || 0, it.t || 0);
    }
    if (NB.tag && !tagCount[NB.tag]) NB.tag = null;
    if (NB.book && !(NB.book in bookLast)) NB.book = null;
    const hay = (it) => normQ([it.text, it.note, it.body, it.chapter, (it.tags || []).map((t) => '#' + t).join(' '), lab(it.book).title, lab(it.book).author].join(' '));
    let list = items.filter((it) => (!NB.tag || (it.tags || []).includes(NB.tag)) && (!NB.book || it.book === NB.book));
    if (q) list = list.filter((it) => hay(it).includes(q));

    // слева: теги, книги, вид
    const coll = new Intl.Collator('ru', { sensitivity: 'base' });
    const tagsSorted = Object.entries(tagCount).sort((a, b) => b[1] - a[1] || coll.compare(a[0], b[0]));
    const booksSorted = Object.keys(bookLast).sort((a, b) => bookLast[b] - bookLast[a]);
    $('nb-side').innerHTML =
      (tagsSorted.length ? '<h4>Теги</h4>' + tagsSorted.map(([t, n]) =>
        '<button class="nb-row' + (NB.tag === t ? ' on' : '') + '" data-nb-tag="' + esc(t) + '"><i class="nb-dot" style="background:' + tagColor(t) + '"></i><span class="nb-name">#' + esc(t) + '</span><em>' + n + '</em></button>').join('') : '') +
      (booksSorted.length ? '<h4>Книги</h4>' + booksSorted.map((id) =>
        '<button class="nb-row nb-bk' + (NB.book === id ? ' on' : '') + '" data-nb-book="' + esc(id) + '">' + coverHtml(lab(id).m, lab(id).name) + '<span class="nb-name">' + esc(lab(id).title) + '</span><em>' + (bookCount[id] || '') + '</em></button>').join('') : '') +
      (items.length ? '<h4>Вид</h4><button class="nb-row' + (NB.mode === 'books' ? ' on' : '') + '" data-nb-mode="books"><span class="nb-name">По книгам</span></button>' +
        '<button class="nb-row' + (NB.mode === 'time' ? ' on' : '') + '" data-nb-mode="time"><span class="nb-name">Лентой по времени</span></button>' : '');

    // справа: записи
    NB.cards = [];
    const main = $('nb-main');
    if (!items.length) {
      main.innerHTML = '<div class="nb-empty"><div class="nb-empty-q">«</div><h2>Здесь соберутся ваши цитаты</h2><p>Выделите текст в&nbsp;книге и&nbsp;нажмите <b>Цитата</b>. К сохранённому фрагменту можно добавить мысль и теги.</p></div>';
      return;
    }
    const nBooks = new Set(list.map((it) => it.book)).size;
    let head = '';
    if (NB.tag || NB.book || q) {
      const what = [NB.tag ? 'с тегом ' + tagChip(NB.tag) : '', NB.book ? 'из книги «' + esc(lab(NB.book).title) + '»' : '', q ? 'по запросу «' + esc(NB.query.trim()) + '»' : ''].filter(Boolean).join(' ');
      head = '<div class="nb-head"><span class="nb-kicker">Цитаты</span> ' + what + '<span class="nb-sum"> · ' + recCount(list.length) + (nBooks > 1 ? ' в ' + nBooks + ' ' + plural(nBooks, 'книге', 'книгах', 'книгах') : '') + '</span>' +
        '<button class="link-btn nb-reset" data-nb-reset="1">сбросить</button></div>';
    }
    let html = '';
    if (NB.mode === 'time') {
      list.sort((a, b) => (b.t || 0) - (a.t || 0));
      html = list.length ? '<div class="nb-cards">' + list.slice(0, 800).map((it) => nbCard(it, true)).join('') + '</div>' : '';
    } else {
      const groups = {};
      for (const it of list) (groups[it.book] = groups[it.book] || []).push(it);
      const ids = booksSorted.filter((id) => groups[id]);
      let shown = 0;
      for (const id of ids) {
        if (shown > 800) break;
        const g = (groups[id] || []).sort((a, b) => a.ch - b.ch || a.off - b.off);
        shown += g.length;
        const b = lab(id);
        html += '<section class="nb-group"><button class="nb-gh" data-nb-openbook="' + esc(id) + '" title="Продолжить чтение">' + coverHtml(b.m, b.name) +
          '<span class="nb-gt"><b>' + esc(b.title) + '</b>' + (b.author ? '<span>' + esc(b.author) + '</span>' : '') + '</span></button>' +
          '<div class="nb-cards">' +
          g.map((it) => nbCard(it, false)).join('') + '</div></section>';
      }
    }
    main.innerHTML = head + (html || '<p class="nothing">Ничего не найдено</p>');
  }
  function syncLibTabs() {
    if (NB.view !== 'pads' && NB.view !== 'archive' && PADV.spread) {
      PADV.spread.dispose();
      PADV.spread = null;
    }
    document.querySelectorAll('#lib-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.view === NB.view));
    $('search').placeholder = NB.view === 'notebook' ? 'Искать в цитатах' : NB.view === 'pads' ? 'Искать в блокнотах' : NB.view === 'archive' ? 'Искать в архиве' : 'Название или автор';
    document.getElementById('library').classList.toggle('nb-mode', NB.view === 'notebook');
    document.getElementById('library').classList.toggle('pads-mode', NB.view === 'pads');
  }
  $('lib-tabs').onclick = (ev) => {
    const b = ev.target.closest('button');
    if (!b || b.dataset.view === NB.view) return;
    NB.view = b.dataset.view;
    $('search').value = NB.view === 'notebook' ? NB.query : NB.view === 'pads' ? PADV.query : NB.view === 'archive' ? ARCH.query : L.query;
    if (NB.view === 'pads') { PADV.open = null; PADV.fullStack = null; }
    if (NB.view === 'archive') ARCH.open = null;
    $('lib-main').scrollTop = 0;
    renderLibrary(NB.view === 'books');
  };

  // «Вспомнить»: случайная подборка при входе в библиотеку и при смене полки
  let refreshRememberOnShow = true;
  const rememberDialog = $('remember-dialog');
  $('remember-close').onclick = () => rememberDialog.close();
  function openRememberItem(it) {
    const { author, title } = bookLabel(it.book);
    const quote = $('remember-quote'), thought = $('remember-thought');
    const body = it.kind === 'note' ? it.body : it.note || it.body;
    $('remember-title').textContent = it.text ? 'Цитата' : 'Заметка';
    quote.textContent = it.text ? '«' + it.text + '»' : '';
    quote.hidden = !it.text;
    thought.innerHTML = body ? wikiHtml(body) : '';
    thought.hidden = !body;
    $('remember-author').textContent = author;
    $('remember-author').hidden = !author;
    $('remember-book').textContent = title;
    $('remember-tags').innerHTML = (it.tags || []).map((t) => tagChip(t)).join('');
    $('remember-open-book').onclick = () => {
      rememberDialog.close();
      return openLibraryItem(it.book, it);
    };
    rememberDialog.showModal();
    $('remember-content').scrollTop = 0;
  }
  const remKey = (it) => it.book + '#' + it.id;
  function rememberPool() {
    const now = Date.now();
    return everyItem().filter((it) => (it.text || it.body) && now - (it.t || 0) > 18 * 3600e3 && L.entries.some((e) => e.id === it.book));
  }
  function pickRemember(pool, force) {
    const st = LS.get('remember', {});
    const count = Math.min(2, pool.length);
    const previous = Array.isArray(st.keys) ? st.keys.slice(0, count) : [st.key];
    const seen = Array.isArray(st.seen) ? st.seen : [];
    const selected = force ? [] : previous.map((key) => pool.find((it) => remKey(it) === key)).filter(Boolean);
    if (selected.length === count) return selected;
    while (selected.length < count) {
      const available = pool.filter((it) => !selected.some((other) => remKey(other) === remKey(it)));
      if (!available.length) break;
      const fresh = available.filter((it) => !previous.includes(remKey(it)));
      const unseen = fresh.filter((it) => !seen.includes(remKey(it)));
      const candidates = unseen.length ? unseen : fresh.length ? fresh : available.filter((it) => remKey(it) !== previous[0]);
      const choices = candidates.length ? candidates : available;
      selected.push(choices[Math.floor(Math.random() * choices.length)]);
    }
    const keys = selected.map(remKey);
    LS.set('remember', { keys, seen: [...new Set(keys.concat(seen))].slice(0, 60) });
    return selected;
  }
  function renderRemember(force) {
    if (force) refreshRememberOnShow = true;
    const box = $('remember');
    const pool = S.remember !== false && NB.view === 'books' && !L.query.trim() && L.entries.length ? rememberPool() : [];
    if (!pool.length) { box.hidden = true; return; }
    const items = pickRemember(pool, refreshRememberOnShow);
    refreshRememberOnShow = false;
    box.classList.toggle('rm-single', items.length < 2);
    box.innerHTML = '<div class="rm-head"><div class="rm-kicker">Из прочитанного</div><div class="rm-actions">' +
      (pool.length > 1 ? '<button data-rm="more"' + (pool.length === 2 ? ' class="rm-more-narrow"' : '') + '>Ещё</button>' : '') +
      '<button data-rm="off">Больше не показывать</button></div></div>' +
      '<div class="rm-cards">' + items.map((it, i) => {
        const preview = 'remember-preview-' + i;
        return '<button type="button" class="rm-card" data-remember-item="' + i + '" aria-labelledby="' + preview + '-details" aria-describedby="' + preview + '" aria-haspopup="dialog" aria-controls="remember-dialog">' +
          (it.text
            ? '<span id="' + preview + '" class="rm-quote">' + esc('«' + shorten(it.text, 420) + '»') + '</span>'
            : '<span id="' + preview + '" class="rm-thought">' + wikiHtml(shorten(it.body, 300)) + '</span>') +
          '<span id="' + preview + '-details" class="rm-details">Подробнее</span></button>';
      }).join('') + '</div>';
    box.onclick = (ev) => {
      const card = ev.target.closest('[data-remember-item]');
      if (card) openRememberItem(items[Number(card.dataset.rememberItem)]);
    };
    if (force) { box.classList.remove('rm-in'); void box.offsetWidth; box.classList.add('rm-in'); }
    box.hidden = false;
  }
  function libClick(ev) {
    const rm = ev.target.closest('[data-rm]');
    if (rm) {
      if (rm.dataset.rm === 'more') { renderRemember(true); renderShelves(); }
      else if (rm.dataset.rm === 'off') {
        changeSetting('remember', false);
        toastAction('Блок «Вспомнить» скрыт. Вернуть можно в настройках «Аа».', 'Вернуть', () => changeSetting('remember', true), 7000);
      }
      return true;
    }
    const card = ev.target.closest('[data-nbi]');
    if (card) {
      const it = NB.cards[+card.dataset.nbi];
      const share = ev.target.closest('[data-share-quote]');
      if (it && share) {
        const meta = L.metas[it.book];
        const book = bookLabel(it.book);
        previewQuoteCard(it.text, share, { title: book.title, author: meta?.authors?.join(', ') || book.author, cover: meta?.cover })
          .then((result) => { if (result?.error) toast(result.error); });
      } else if (it) openLibraryItem(it.book, it);
      return true;
    }
    const ob = ev.target.closest('[data-nb-openbook]');
    if (ob) {
      const e = L.entries.find((x) => x.id === ob.dataset.nbOpenbook);
      if (!e) toast('Этой книги сейчас нет в папке');
      else if (isArchived('book', e.id)) openArchivedReference(e);
      else openEntry(e);
      return true;
    }
    const tg = ev.target.closest('[data-nb-tag]');
    if (tg) { NB.tag = NB.tag === tg.dataset.nbTag ? null : tg.dataset.nbTag; renderNotebook(); return true; }
    const bk = ev.target.closest('[data-nb-book]');
    if (bk) { NB.book = NB.book === bk.dataset.nbBook ? null : bk.dataset.nbBook; renderNotebook(); return true; }
    const md = ev.target.closest('[data-nb-mode]');
    if (md) { NB.mode = md.dataset.nbMode; renderNotebook(); return true; }
    if (ev.target.closest('[data-nb-reset]')) { NB.tag = null; NB.book = null; NB.query = ''; $('search').value = ''; renderNotebook(); return true; }
    return false;
  }


  // ============================================================
  //        Блокнот: чистый листок к книге (кто есть кто, где что было)
  // ============================================================
  // Хранится в polka.pads: { [id книги]: { pages: [текст листа…], t, title, author } }.
  // Сохраняется сам — при закрытии и через секунду тишины. В дневнике — раздел «## Блокнот» в файле книги,
  // листы разделены строкой «---».
  const padRecords = () => LS.get('pads', {});
  const pads = () => Object.fromEntries(Object.entries(padRecords()).filter(([, record]) => !record.deleted));
  const ownNotebooks = () => LS.get('ownNotebooks', {});
  const ownNotebook = (id) => ownNotebooks()[id];
  const PAD_COLORS = {
    ivory: ['Слоновая кость', null],
    sand: ['Песочный', '#e3d0a7'],
    mist: ['Серо-голубой', '#cbd8e3'],
    sage: ['Серо-зелёный', '#c4cfc4'],
    rose: ['Серо-розовый', '#d7c4c6'],
    slate: ['Тёмно-синий сланец', '#3c4654'],
    forest: ['Тёмно-хвойный', '#343f36'],
    charcoal: ['Угольный', '#2b292c'],
  };
  const PAD_INKS = {
    cream: ['Сливочные', '#e6ddc7'],
    ice: ['Светло-голубые', '#c0d6eb'],
    paleSage: ['Светло-шалфейные', '#c6d4bc'],
    lilac: ['Светло-сиреневые', '#d6c6e1'],
    sepia: ['Сепия', '#4f3425'],
    burgundy: ['Бордовые', '#552c3b'],
    blue: ['Тёмно-синие', '#203858'],
    graphite: ['Графит', null],
  };
  const PAD_COVERS = {
    kraft: ['Крафт', '#c29868'],
    flax: ['Овсяный лён', '#d3bda0'],
    sage: ['Шалфей', '#aab59a'],
    mist: ['Пыльно-голубой', '#a3b7c5'],
    rose: ['Пыльная роза', '#c7a2a4'],
    clay: ['Розовая глина', '#bd8d78'],
    lilac: ['Пыльная сирень', '#b8a8bd'],
    ash: ['Тёплый серый', '#aba498'],
  };
  function padLuminance(hex) {
    const rgb = [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16) / 255);
    const [r, g, b] = rgb.map((channel) => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4);
    return .2126 * r + .7152 * g + .0722 * b;
  }
  function padContrast(a, b) {
    return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
  }
  function padAppearance(options) {
    const theme = getComputedStyle(document.documentElement);
    const palette = (colors, fallback) => Object.fromEntries(Object.entries(colors).map(([id, [, value]]) => {
      const color = value || theme.getPropertyValue(fallback).trim();
      return [id, { color, light: padLuminance(color) }];
    }));
    const papers = palette(PAD_COLORS, '--pad-paper');
    const inks = palette(PAD_INKS, '--pad-ink');
    const paperId = Object.hasOwn(papers, options.paper) ? options.paper : PAD_OPTIONS.paper;
    const paper = papers[paperId];
    const dark = paper.light < .20;
    const inkId = Object.hasOwn(inks, options.ink) ? options.ink : PAD_OPTIONS.ink;
    return { papers, inks, paperId, inkId, paper, ink: inks[inkId], dark };
  }
  const PAD_OPTIONS = { font: 'book', size: 16, paper: 'ivory', ink: 'graphite', rule: 'plain', navigation: 'pages', numbers: true, pinned: false };
  const padOptions = (id) => {
    const options = { ...PAD_OPTIONS, ...LS.get('padOptions', {})[id], ...ownNotebook(id)?.options };
    if (!Number.isInteger(options.size) || options.size < 12 || options.size > 24) options.size = PAD_OPTIONS.size;
    return options;
  };
  function persistPadOption(id, key, value) {
    const options = { ...padOptions(id), [key]: value };
    const own = ownNotebooks();
    if (own[id]) {
      LS.set('ownNotebooks', { ...own, [id]: { ...own[id], options } });
      return options;
    }
    const all = LS.get('padOptions', {});
    LS.set('padOptions', { ...all, [id]: options });
    return options;
  }
  function changePadOption(key, value) {
    if (!R.book) return;
    if (PADE) PADE.setOption(key, value);
    else { persistPadOption(R.id, key, value); syncPadSettings(); }
  }
  const PAD_IMAGE = /^!\[Картинка\]\(polka-pad-image:([a-z0-9]+)\/(\d+)(?:\/(-?\d+))?\)$/;
  const PAD_LINK = /^\[Открыть в книге\]\(polka:\/\/open\?book=[^)\s]+\)$/;
  const withoutPadLinks = (page) => page.split('\n').filter((line) => !PAD_LINK.test(line)).join('\n');
  const diaryPadImages = new Set();
  const padImageKey = (key) => 'pad-image-' + key;
  async function readPadImage(key) {
    const local = await DB.get('kv', padImageKey(key));
    if (local || !native?.dataRead) return local;
    const dir = await quotesDirQuiet();
    if (!dir) return null;
    const stored = await native.dataRead(dir, padImageKey(key) + '.json');
    if (!stored || stored.length > 16 * 1024 * 1024) return null;
    const data = JSON.parse(stored);
    if (typeof data !== 'string' || !data.startsWith('data:image/png;base64,')) return null;
    const bytes = Uint8Array.from(atob(data.slice(22)), (character) => character.charCodeAt(0));
    const blob = new Blob([bytes], { type: 'image/png' });
    await DB.put('kv', blob, padImageKey(key));
    diaryPadImages.add(dir + '\n' + key);
    return blob;
  }
  async function syncPadImages(body) {
    if (!native?.dataWrite) return;
    const keys = new Set(Array.from(body.matchAll(/!\[Картинка\]\(polka-pad-image:([a-z0-9]+)\/\d+(?:\/-?\d+)?\)/g), m => m[1]));
    if (!keys.size) return;
    const dir = await quotesDirQuiet();
    if (!dir) return;
    for (const key of keys) {
      const exported = dir + '\n' + key;
      if (diaryPadImages.has(exported)) continue;
      const blob = await readPadImage(key);
      if (!blob) continue;
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
      await native.dataWrite(dir, padImageKey(key) + '.json', JSON.stringify(data));
      diaryPadImages.add(exported);
    }
  }
  const padOf = (id) => { const x = padRecords()[id]; return x && !x.deleted ? { ...x, pages: x.format === 2 ? x.pages.slice() : x.pages.map(withoutPadLinks) } : null; };
  const padText = (x) => x?.format === 2 ? NotebookRich.plain(x) : (x ? x.pages.map(withoutPadLinks).join('\n\n---\n\n').trim() : '');
  const padEmpty = (x) => !x || (x.format === 2 ? !NotebookRich.plain(x).trim() : !x.pages.some((pg) => withoutPadLinks(pg).trim()));
  function padCtxFor(id) {
    if (R.book && R.id === id) return noteCtx();
    const m = L.metas[id] || {}, x = padRecords()[id] || {};
    return { id, title: m.title || x.title || 'Без названия', author: (m.authors || [])[0] || x.author || '', series: m.series || '',
      items: [].concat(((LS.get('quotes', {}) || {})[id] || []).map((it) => Object.assign({ kind: 'quote' }, it)), ((LS.get('notes', {}) || {})[id] || []).map((it) => Object.assign({ kind: 'note' }, it))) };
  }
  const writePadNote = (id) => serial(async () => {
    if (!native || !native.noteRead || ownNotebook(id)) return null;
    const record = padRecords()[id];
    if (!record?.pendingDiary) return null;
    const ctx = padCtxFor(id);
    const p = record.deleted ? await bookNotePath(ctx, false) : await ensureBookNote(ctx);
    if (!p && (!record.deleted || !await quotesDirQuiet())) return null;
    if (p) {
      const md = await readNoteForUpdate(p);
      if (!noteBelongs(md, ctx.id)) throw new Error('Файл дневника относится к другой книге');
      const lines = md.split('\n');
      const r = padRange(lines);
      const at = r ? r.at : (bookThoughtsRange(lines)?.after ?? sectionStart(lines));
      if (r) lines.splice(at, r.after - at);
      const body = record.deleted ? '' : record.format === 2 ? NotebookRich.diary(record) : padText(record);
      await syncPadImages(body);
      if (padRecords()[id]?.diaryRev !== record.diaryRev) return null;
      if (body) lines.splice(at, 0, '', PAD_SEC, '', ...body.split('\n'), '', PAD_END, '');
      if (body || r) await native.noteWrite(p, tidy(lines));
    }
    const all = padRecords();
    if (all[id]?.diaryRev === record.diaryRev) {
      if (record.deleted) delete all[id];
      else delete all[id].pendingDiary;
      LS.set('pads', all);
    }
    return p;
  });
  // при открытии книги: правки блокнота, сделанные в файле дневника, подтягиваем
  async function syncPadFromDiary() {
    if (!native || !R.book) return;
    const book = R.book, ctx = noteCtx();
    if (padRecords()[ctx.id]?.pendingDiary) await writePadNote(ctx.id);
    if (R.book !== book || padRecords()[ctx.id]?.pendingDiary) return;
    const record = padRecords()[ctx.id];
    const p = await bookNotePath(ctx, false);
    if (!p || R.book !== book) return;
    const md = await native.noteRead(p);
    const currentRecord = padRecords()[ctx.id];
    if (md == null || R.book !== book || currentRecord?.pendingDiary ||
        currentRecord?.diaryRev !== record?.diaryRev || currentRecord?.t !== record?.t) return;
    const lines = md.split('\n'), r = padRange(lines);
    if (!r) return;
    const raw = lines.slice(r.at + 1, r.e).join('\n').trim();
    const richPages = NotebookRich.fromDiary(raw);
    if (richPages) {
      const current = padOf(R.id);
      if (current?.format !== 2 || NotebookRich.diary(current) !== raw) savePad(R.id, richPages, false, null, 2);
      return;
    }
    const text = lines.slice(r.at + 1, r.e).filter((line) => !PAD_LINK.test(line)).join('\n').trim();
    if (text && text !== padText(padOf(R.id))) savePad(R.id, text.split(/\n\s*---\s*\n/).map((x) => x.replace(/^\n+|\n+$/g, '')), false);
  }
  function savePad(id, pages, toDiary, continuations, format) {
    const all = padRecords();
    const pendingDiary = toDiary !== false && !!native?.noteRead && !ownNotebook(id);
    while (pages.length > 1 && !pages[pages.length - 1].trim()) pages.pop();
    if (padEmpty({ pages, format })) {
      if (!all[id] || all[id].deleted) return true;
      if (pendingDiary) {
        const { title, author } = all[id];
        all[id] = { pages: [''], title, author, deleted: true };
      } else delete all[id];
    }
    else {
      const ctx = padCtxFor(id);
      all[id] = { pages: pages.slice(), t: Date.now(), title: ctx.title, author: ctx.author };
      if (format === 2) all[id].format = 2;
      if (continuations?.some(Boolean)) all[id].continuations = continuations.slice(0, pages.length);
    }
    if (pendingDiary) Object.assign(all[id], { pendingDiary: true, diaryRev: newId('pd') });
    if (!LS.set('pads', all)) return false;
    if (pendingDiary && toDiary !== 'defer') writePadNote(id).catch((e) => console.warn(e));
    return true;
  }

  function syncPadSettings() {
    if (!R.book) return;
    const settings = $('settings');
    const options = padOptions(R.id);
    const appearance = padAppearance(options);
    for (const [key, colors] of [['paper', appearance.papers], ['ink', appearance.inks]]) {
      const group = $('pad-' + key + '-colors');
      const order = [...group.children].sort((a, b) => colors[b.dataset.v].light - colors[a.dataset.v].light);
      order.forEach((button, index) => {
        if (group.children[index] !== button) group.insertBefore(button, group.children[index]);
        const value = colors[button.dataset.v];
        button.style.setProperty('--swatch-mark', padContrast(value.light, 0) >= padContrast(value.light, 1) ? '#171619' : '#fff');
        button.title = button.getAttribute('aria-label');
      });
    }
    const shown = { ...options, paper: appearance.paperId, ink: appearance.inkId };
    settings.querySelectorAll('[data-pad-setting]').forEach((button) => {
      const active = shown[button.dataset.padSetting] === button.dataset.v;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    $('set-pad-numbers').checked = options.numbers;
    $('set-pad-pinned').checked = options.pinned;
    $('set-pad-size').value = options.size;
    $('pad-size-value').textContent = options.size;
  }

  function offerPadResult(book, text, result) {
    if (R.filePreview) return;
    if (!book || book !== R.book || !result) return;
    const button = document.createElement('button');
    button.className = 'ic-pad';
    button.textContent = 'В блокнот';
    $('ic-body').append(button);
    try { placeNear(infoCard, JSON.parse(infoCard.dataset.anchor), true); } catch (e) { /* карточку уже закрыли */ }
    button.onclick = async () => {
      if (book !== R.book) return;
      infoCard.hidden = true;
      R.cardToken = null;
      await openPad();
      if (book !== R.book || !PADE) return;
      PADE.insertBlock(text.trim() + ' — ' + result.trim());
      toast('Добавлено в блокнот');
    };
  }

  async function notebookImage(blob) {
    if (blob.size > 24 * 1024 * 1024) throw new Error('Файл изображения слишком большой');
    const bitmap = await createImageBitmap(blob);
    try {
      const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const png = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!png) throw new Error('Не удалось прочитать изображение');
      return png;
    } finally { bitmap.close(); }
  }

  const notebookListeners = new WeakMap();
  function notebookClipboard(host, E) {
    notebookListeners.get(host)?.abort();
    const lifetime = new AbortController();
    notebookListeners.set(host, lifetime);
    const fail = () => toast('Не удалось воспользоваться буфером обмена');
    const input = () => host.contains(document.activeElement) && document.activeElement.tagName === 'TEXTAREA' ? document.activeElement : E.ta;
    const paste = (blob, target, text) => {
      if (!blob) { if (text) E.pasteText(target, text); return; }
      E.insertImage(blob, target).catch(() => toast('Не удалось вставить картинку'));
    };
    let pendingImageCopy = null;
    const copyImage = (key) => {
      const copy = (pendingImageCopy?.catch(() => {}) || Promise.resolve()).then(async () => {
        const data = await readPadImage(key);
        if (!data) throw new Error('Картинка недоступна');
        await copyPadImage(data);
      });
      pendingImageCopy = copy;
      const reset = () => { if (pendingImageCopy === copy) pendingImageCopy = null; };
      copy.then(reset, reset);
      return copy;
    };
    const pasteNative = async (target) => {
      await pendingImageCopy;
      const data = await native.padClipboardRead();
      paste(data.image && new Blob([data.image], { type: 'image/png' }), target, data.text);
    };
    host.onpaste = (ev) => {
      const item = Array.from(ev.clipboardData?.items || []).find((x) => x.kind === 'file' && x.type.startsWith('image/'));
      if (!item) {
        if (ev.target.tagName === 'TEXTAREA') return;
        const text = ev.clipboardData?.getData('text/plain');
        if (!text) return;
        ev.preventDefault();
        paste(null, input(), text);
        return;
      }
      ev.preventDefault();
      paste(item.getAsFile(), input());
    };
    host.addEventListener('keydown', (ev) => {
      if (!(ev.ctrlKey || ev.metaKey) || ev.altKey || ev.shiftKey) return;
      if ((ev.code === 'KeyC' || ev.code === 'KeyX') && E.selectedImage) {
        ev.preventDefault();
        const image = host.querySelector('.pad-image.selected');
        copyImage(E.selectedImage).then(() => {
          if (ev.code === 'KeyX' && image?.isConnected) image.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
        }).catch(fail);
      } else if (ev.code === 'KeyV' && native?.padClipboardRead) {
        ev.preventDefault();
        pasteNative(input()).catch(fail);
      }
    }, { capture: true, signal: lifetime.signal });
  }

  async function copyPadImage(blob) {
    if (native?.padClipboardWrite) {
      const copied = await native.padClipboardWrite({ image: new Uint8Array(await blob.arrayBuffer()) });
      if (!copied) throw new Error('Буфер обмена недоступен');
      return;
    }
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
  }

  const notebookLinkDialog = $('notebook-link-dialog');
  const notebookLinkForm = $('notebook-link-form');
  const notebookLinkName = $('notebook-link-name');
  $('notebook-link-cancel').onclick = () => notebookLinkDialog.close();
  notebookLinkName.oninput = () => notebookLinkName.setCustomValidity('');
  notebookLinkDialog.onclose = () => {
    if (!notebookLinkDialog.open) notebookLinkForm.onsubmit = null;
  };
  function showNotebookLinkName(selection) {
    if (!R.book || R.filePreview) return;
    const book = R.book;
    const editor = PADE;
    const anchor = editor?.linkAnchor();
    const href = 'polka://open?book=' + encodeURIComponent(R.id) +
      '&ch=' + R.ch + '&off=' + selection.off + '&len=' + selection.len + '&selection=1';
    notebookLinkForm.reset();
    notebookLinkName.setCustomValidity('');
    notebookLinkForm.onsubmit = async (event) => {
      event.preventDefault();
      const label = notebookLinkName.value.trim();
      if (!label) {
        notebookLinkName.setCustomValidity('Введите название ссылки');
        notebookLinkName.reportValidity();
        return;
      }
      notebookLinkDialog.close();
      if (R.book !== book) return;
      if (!PADE) await openPad(R.padCaret);
      if (R.book === book && PADE) PADE.insertLink(label, href, PADE === editor ? anchor : undefined);
    };
    notebookLinkDialog.showModal();
  }

  function richNotebook(hosts, id, options = {}) {
    let timer, unsynced = false;
    function flushDiary() {
      clearTimeout(timer);
      if (unsynced) {
        unsynced = false;
        writePadNote(id).catch(e => console.warn(e));
      }
    }
    const sidebar = hosts.length === 1;
    hosts.forEach(host=>notebookListeners.get(host)?.abort());
    const api = NotebookRich.editor(hosts, {
      ...options, record: padOf(id), options: padOptions(id), appearance: padAppearance,
      save(pages) {
        if (!savePad(id, pages, 'defer', null, 2)) { toast('Не удалось сохранить блокнот'); return false; }
        clearTimeout(timer); unsynced = true; timer = setTimeout(flushDiary, 700); return true;
      },
      setOption(key,value) { const valueSet=persistPadOption(id,key,value);syncPadSettings();return valueSet; },
      readImage: readPadImage, viewImage: openZoom,
      async storeImage(blob) { const data=await notebookImage(blob), key=newId('i');await DB.put('kv',data,padImageKey(key));return key; },
      message: toast,
      async copyImage(key) {
        try {
          const blob = await readPadImage(key);
          if (!blob) throw new Error('Картинка недоступна');
          await copyPadImage(blob);
          return true;
        } catch {
          toast('Не удалось скопировать из блокнота');
          return false;
        }
      },
      clipboard: native?.padClipboardRead ? async () => {
        const data = await native.padClipboardRead();
        return { text: data.text, image: data.image && new Blob([data.image], { type: 'image/png' }) };
      } : null,
      modalOpen: () => !$('zoom').hidden,
      openLink(href) {
        if (href.startsWith('polka://')) return openLink(href,sidebar ? undefined : {scrollTop:$('lib-main').scrollTop});
        if (/^https?:\/\//i.test(href)) openUrl(href);
      },
    });
    const persist=api.save;api.save=()=>{persist();flushDiary();};
    const dispose=api.dispose;api.dispose=()=>{dispose();flushDiary();};
    return api;
  }

  // ---- листок: страницы как в настоящем блокноте ----
  // Каждый лист — поле фиксированной высоты. Не влезает — хвост переезжает на следующий лист.
  function padEditor(host, id, opts) {
    opts = opts || {};
    const x = padOf(id);
    const E = { id, pages: x ? x.pages.slice() : [''], cur: 0, dirty: false, timer: null };
    const continuations = E.pages.map((_, index) => index > 0 && x?.continuations?.[index] === true);
    host.innerHTML = '<textarea class="pad-ta" spellcheck="true" lang="ru" aria-label="Блокнот"></textarea>' +
      '<div class="pad-rich" hidden></div>' +
      '<div class="pad-folio" hidden><button class="pf-prev" aria-label="Предыдущий лист">‹</button><span class="pf-n"></span><button class="pf-next" aria-label="Следующий лист">›</button></div>';
    const ta = host.querySelector('.pad-ta'), folio = host.querySelector('.pad-folio'), rich = host.querySelector('.pad-rich');
    const viewOnly = opts.viewOnly === true;
    if (viewOnly) ta.readOnly = true;
    let previewImages = [];
    let options = padOptions(id), visiblePage = 0;
    if (viewOnly) options.navigation = 'pages';
    const paged = () => options.navigation !== 'scroll';
    ta.value = E.pages[0]; // первый show() сохраняет поле в текущий лист — поле должно быть заполнено
    const commit = () => { if (!viewOnly && !ta.hidden) E.pages[E.cur] = ta.value; };
    const number = folio.querySelector('.pf-n'), prev = folio.querySelector('.pf-prev'), next = folio.querySelector('.pf-next');
    function syncFolio() {
      const n = E.pages.length;
      if (viewOnly) {
        folio.hidden = !options.numbers || E.previewMissing === true;
        prev.hidden = next.hidden = true;
        number.textContent = E.cur + 1;
        return;
      }
      folio.hidden = !paged() ? !options.numbers : n < 2 && (!options.numbers || !E.pages[0].trim());
      number.hidden = !options.numbers;
      number.innerHTML = '<b>' + ((paged() ? E.cur : visiblePage) + 1) + '</b> / ' + n;
      prev.hidden = next.hidden = !paged();
      prev.disabled = E.cur === 0;
      next.disabled = E.cur === n - 1 && !E.pages[E.cur].trim();
    }
    const show = (i, caret, saveCurrent = true) => {
      if (saveCurrent) commit();
      E.cur = Math.max(0, Math.min(E.pages.length - 1, i));
      visiblePage = E.cur;
      ta.value = E.pages[E.cur];
      if (paged()) {
        ta.scrollTop = rich.scrollTop = 0;
        host.style.removeProperty('--pad-paper-scroll');
      }
      E.selectedImage = null;
      ta.hidden = !paged() || ta.value.split('\n').some((line) => PAD_IMAGE.test(line));
      rich.hidden = !ta.hidden;
      if (ta.hidden) renderRich();
      else { rich.replaceChildren(); previewImages = []; E.ta = ta; }
      syncFolio();
      opts.onLayout?.(E);
      if (caret != null) focusAt(E.cur, caret < 0 ? E.pages[E.cur].length : caret);
      else if (!paged()) rich.querySelector('[data-pad-page="' + E.cur + '"]')?.scrollIntoView({ block: 'nearest' });
    };
    function nextSheet() {
      commit();
      if (E.cur === E.pages.length - 1) {
        if (!E.pages[E.cur].trim()) return;
        E.pages.push('');
        continuations.push(false);
      }
      show(E.cur + 1, 0, false);
    }
    const saveSoon = () => {
      if (viewOnly) return;
      E.dirty = true; clearTimeout(E.timer); E.timer = setTimeout(E.save, 1000);
    };
    E.save = () => { clearTimeout(E.timer); if (!E.dirty) return; commit(); E.dirty = false; savePad(E.id, E.pages.slice(), true, continuations); if (opts.onSave) opts.onSave(); };
    E.applyColors = () => {
      const appearance = padAppearance(options);
      host.style.setProperty('--pad-custom-paper', appearance.paper.color);
      host.style.setProperty('--pad-custom-ink', appearance.ink.color);
      host.dataset.padTone = appearance.dark ? 'dark' : 'light';
    };
    function applyAppearance() {
      host.dataset.padRule = options.rule;
      host.dataset.padFont = options.font;
      host.dataset.padNavigation = options.navigation;
      E.applyColors();
      host.style.setProperty('--pad-text-size', options.size + 'px');
      host.style.setProperty('--pad-line', lineStep() + 'px');
      host.querySelectorAll('.pad-rich-text').forEach(sizeText);
      rich.querySelectorAll('.pad-image').forEach(layoutImageText);
    }
    E.setOption = (key, value) => {
      commit();
      const hadFocus = host.contains(document.activeElement);
      const caret = cursorOffset(E.ta);
      const scrollAnchor = key === 'navigation' && value === 'pages' && !paged() ? scrollPosition() : null;
      options = persistPadOption(id, key, value);
      applyAppearance();
      if (key === 'navigation') {
        revealPaginated(scrollAnchor?.index ?? E.cur, scrollAnchor?.caret ?? caret, hadFocus, paged());
      } else if (key === 'size' || key === 'font') E.reflowAfterFont();
      else syncFolio();
      syncPadSettings();
    };
    function cursorOffset(target) {
      if (!target || target === ta) return ta.selectionStart;
      const section = target.closest('[data-pad-page]');
      const fields = Array.from(section?.children || []);
      const group = target.closest('.pad-around');
      const index = fields.indexOf(group || target);
      const prefix = group && target === group.lastElementChild ? group.firstElementChild.value.length : 0;
      return fields.slice(0, Math.max(0, index)).reduce((n, field) => n + chunkValue(field).length + 1, prefix + target.selectionStart);
    }
    function scrollPosition() {
      const view = rich.getBoundingClientRect();
      const line = parseFloat(getComputedStyle(meter).lineHeight);
      if (E.ta?.isConnected && !E.ta.hidden) {
        const caretY = E.ta.getBoundingClientRect().top + textH(E.ta.value.slice(0, E.ta.selectionStart), E.ta.clientWidth) - line;
        if (caretY >= view.top - 1 && caretY < view.bottom) return { index: E.cur, caret: cursorOffset(E.ta) };
      }
      for (const field of rich.querySelectorAll('textarea:not([hidden])')) {
        const rect = field.getBoundingClientRect();
        if (rect.bottom <= view.top || rect.top >= view.bottom) continue;
        const local = rect.top >= view.top ? 0 : fittingPrefix(field.value, (text) => textH(text, field.clientWidth) <= view.top - rect.top + line);
        return {
          index: Number(field.closest('[data-pad-page]').dataset.padPage),
          caret: cursorOffset(field) - field.selectionStart + local,
        };
      }
      return { index: visiblePage, caret: 0 };
    }
    function focusAt(index, caret, focus = true) {
      let target = ta;
      if (ta.hidden) {
        const section = rich.querySelector('[data-pad-page="' + index + '"]');
        let last;
        for (const field of section?.children || []) {
          const inputs = chunkInputs(field).filter((input) => !input.hidden);
          if (inputs.length) {
            last = inputs.at(-1);
            if (caret <= chunkValue(field).length) {
              for (const input of inputs) {
                last = input;
                if (caret <= input.value.length) break;
                caret -= input.value.length;
              }
              break;
            }
          }
          caret -= chunkValue(field).length + 1;
        }
        target = last || E.ta;
      }
      if (!target) return;
      E.ta = target;
      if (ta.hidden && !focus) target.scrollIntoView({ block: 'nearest' });
      if (focus) target.focus();
      const offset = Math.max(0, Math.min(target.value.length, caret));
      target.setSelectionRange(offset, offset);
    }
    const chunkInputs = (node) => node.tagName === 'TEXTAREA' ? [node] : Array.from(node.querySelectorAll('textarea'));
    const chunkValue = (node) => node.dataset.markdown ?? chunkInputs(node).map((field) => field.value).join('');
    function richInput(section) {
      const index = Number(section.dataset.padPage);
      E.pages[index] = Array.from(section.children, chunkValue).join('\n');
      saveSoon();
    }
    const lineStep = () => Math.round(options.size * 1.8);
    const ruled = () => options.rule === 'lines' || options.rule === 'dots';
    function sizeText(field) {
      field.style.height = '0px';
      field.style.height = Math.ceil(field.scrollHeight / lineStep()) * lineStep() + 'px';
    }
    let drawVersion = 0;
    const imageRatios = opts.imageRatios || new Map();
    function layoutImageText(figure) {
      const group = figure.nextElementSibling;
      if (!group?.classList.contains('pad-around')) return;
      const [side, below] = chunkInputs(group);
      const active = document.activeElement;
      const selection = active === side || active === below
        ? [active.selectionStart, active.selectionEnd].map((offset) => offset + (active === below ? side.value.length : 0))
        : null;
      const text = side.value + below.value;
      const image = figure.dataset.markdown.match(PAD_IMAGE);
      const { height: estimatedHeight, sideWidth } = imageMetrics(image);
      const img = figure.querySelector('img');
      const height = figure.classList.contains('pad-image-rotated') ? estimatedHeight : img?.naturalWidth ? img.offsetHeight : estimatedHeight;
      const spacing = ruled() ? Math.ceil(height / lineStep()) * lineStep() - height : 20;
      figure.style.setProperty('--pad-image-space', spacing + 'px');
      const cut = sidePrefix(text, height, sideWidth);
      const beside = sideWidth >= Math.max(82, options.size * 5) && height >= parseFloat(getComputedStyle(meter).lineHeight);
      figure.classList.toggle('wrap-text', beside);
      side.hidden = !beside;
      side.style.width = sideWidth + 'px';
      const sideValue = text.slice(0, cut), belowValue = text.slice(cut);
      if (side.value !== sideValue) side.value = sideValue;
      if (below.value !== belowValue) below.value = belowValue;
      if (beside) sizeText(side);
      sizeText(below);
      if (selection) {
        const focus = beside && selection[0] < cut ? side : below;
        const offset = focus === below ? cut : 0;
        if (active !== focus) focus.focus({ preventScroll: true });
        focus.setSelectionRange(selection[0] - offset, selection[1] - offset);
      }
    }
    function renderRich() {
      const version = ++drawVersion;
      rich.replaceChildren();
      previewImages = [];
      E.ta = null;
      const indexes = paged() ? [E.cur] : E.pages.map((_, index) => index);
      for (const index of indexes) {
        const section = document.createElement('div');
        section.className = 'pad-rich-page';
        section.dataset.padPage = index;
        const makeText = (value) => {
          const field = document.createElement('textarea');
          field.className = 'pad-rich-text';
          field.value = value;
          field.lang = 'ru';
          field.setAttribute('aria-label', 'Блокнот, лист ' + (index + 1));
          if (viewOnly) { field.readOnly = true; return field; }
          field.oninput = (event) => {
            sizeText(field);
            richInput(section);
            if (!event.isComposing) {
              const group = field.closest('.pad-around');
              if (group) layoutImageText(group.previousElementSibling);
              if (paged() && index === E.cur) fitCurrent();
            }
          };
          field.oncompositionend = fitCurrent;
          field.onfocus = () => { E.ta = field; E.cur = index; selectImage(null); syncFolio(); };
          field.onpointerdown = () => selectImage(null);
          field.onkeydown = (event) => {
            event.stopPropagation();
            if (event.key === 'Escape' || ((event.ctrlKey || event.metaKey) && event.code === 'KeyN')) { event.preventDefault(); opts.onEscape?.(); }
            else if (paged() && event.key === 'PageUp' && index > 0) { event.preventDefault(); show(index - 1, -1); }
            else if (paged() && event.key === 'PageDown') {
              event.preventDefault();
              nextSheet();
            }
          };
          return field;
        };
        const addText = (lines) => {
          const field = makeText(lines.join('\n'));
          if (section.lastElementChild?.matches('.pad-image')) {
            const group = document.createElement('div');
            group.className = 'pad-around';
            const side = makeText('');
            side.classList.add('pad-side-text');
            side.hidden = true;
            field.classList.add('pad-below-text');
            group.append(side, field);
            section.append(group);
          } else section.append(field);
          if (index === E.cur && !E.ta) E.ta = field;
        };
        let text = [];
        for (const line of E.pages[index].split('\n')) {
          const image = line.match(PAD_IMAGE);
          if (!image) { text.push(line); continue; }
          addText(text); text = [];
          addImage(section, line, image, version);
        }
        addText(text);
        rich.append(section);
        section.querySelectorAll('textarea').forEach(sizeText);
        section.querySelectorAll('.pad-image').forEach(layoutImageText);
      }
    }
    function selectImage(fig) {
      rich.querySelectorAll('[data-pad-image]').forEach((item) => item.classList.toggle('selected', item === fig));
      E.selectedImage = fig?.dataset.padImage || null;
    }
    function addImage(section, line, [, key, size, rotation], version) {
      const figure = document.createElement('figure');
      figure.className = 'pad-image';
      figure.dataset.markdown = line;
      figure.dataset.padImage = key;
      const img = document.createElement('img');
      img.alt = 'Картинка из блокнота';
      img.draggable = false;
      let angle = Number(rotation || 0), percent = Number(size);
      const width = (value) => {
        percent = Math.max(15, Math.min(100, Math.round(value)));
        figure.dataset.markdown = '![Картинка](polka-pad-image:' + key + '/' + percent + (angle ? '/' + angle : '') + ')';
        figure.classList.toggle('pad-image-rotated', !!angle);
        const geometry = angle ? imageMetrics([null, key, percent, angle]) : null;
        figure.style.width = geometry ? geometry.width + 'px' : percent + '%';
        figure.style.height = geometry ? geometry.height + 'px' : '';
        img.style.width = geometry ? geometry.imageWidth + 'px' : '';
        img.style.height = geometry ? geometry.imageHeight + 'px' : '';
        img.style.transform = geometry ? 'translate(-50%, -50%) rotate(' + angle + 'deg)' : '';
      };
      width(Number(size));
      const handle = document.createElement('button');
      handle.className = 'pad-resize';
      handle.setAttribute('aria-label', 'Изменить размер картинки');
      const rotate = document.createElement('button');
      rotate.className = 'pad-rotate';
      rotate.setAttribute('aria-label', 'Повернуть изображение');
      rotate.onpointerdown = (event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        rotate.setPointerCapture(event.pointerId);
        const rect = figure.getBoundingClientRect();
        const bearing = (e) => Math.atan2(e.clientY - rect.top - rect.height / 2, e.clientX - rect.left - rect.width / 2) * 180 / Math.PI;
        const start = bearing(event), initial = angle;
        rotate.onpointermove = (move) => {
          angle = (Math.round(initial + bearing(move) - start) + 720) % 360;
          width(percent);
        };
        rotate.onpointercancel = () => { angle = initial; width(percent); };
        rotate.onlostpointercapture = () => { rotate.onpointermove = null; layoutImageText(figure); richInput(section); fitCurrent(); };
      };
      figure.tabIndex = 0;
      figure.onfocus = figure.onpointerdown = () => selectImage(figure);
      figure.onkeydown = (event) => {
        event.stopPropagation();
        if (event.target !== figure) return;
        if (event.key !== 'Delete' && event.key !== 'Backspace') return;
        event.preventDefault();
        const before = figure.previousElementSibling, after = figure.nextElementSibling;
        const beforeText = chunkValue(before), afterText = chunkValue(after);
        const join = chunkInputs(before).at(-1);
        join.value += (beforeText && afterText ? '\n' : '') + afterText;
        after.remove(); figure.remove();
        sizeText(join); richInput(section); selectImage(null); join.focus();
        if (before.matches('.pad-around')) layoutImageText(before.previousElementSibling);
        fitCurrent();
      };
      handle.onkeydown = (event) => {
        if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
        event.preventDefault();
        width(percent + (event.key === 'ArrowRight' ? 5 : -5));
        layoutImageText(figure);
        richInput(section);
        fitCurrent();
      };
      handle.onpointerdown = (event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        handle.setPointerCapture(event.pointerId);
        const startX = event.clientX, startPercent = percent, startWidth = figure.getBoundingClientRect().width || 1;
        handle.onpointermove = (move) => {
          width(startPercent * (startWidth + move.clientX - startX) / startWidth);
          layoutImageText(figure);
        };
        handle.onlostpointercapture = () => { handle.onpointermove = null; richInput(section); fitCurrent(); };
      };
      if (viewOnly) {
        figure.setAttribute('role', 'button');
        figure.setAttribute('aria-label', 'Увеличить картинку');
        figure.onpointerdown = figure.onfocus = null;
        const enlarge = async () => {
          const blob = await readPadImage(key);
          if (!blob || !figure.isConnected) return;
          const src = URL.createObjectURL(blob);
          try {
            await openZoom({ localName: 'img', src, getBoundingClientRect: () => img.getBoundingClientRect() });
          } finally { URL.revokeObjectURL(src); }
        };
        figure.onclick = () => { enlarge().catch(console.warn); };
        figure.onkeydown = (event) => {
          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); figure.click(); }
        };
        figure.append(img);
      } else figure.append(img, handle, rotate);
      section.append(figure);
      const loading = readPadImage(key).then(async (blob) => {
        if (version !== drawVersion || !figure.isConnected) return;
        if (blob) {
          const url = URL.createObjectURL(blob);
          img.src = url;
          try {
            await img.decode();
            const ratio = img.naturalHeight / img.naturalWidth;
            if (version !== drawVersion || !figure.isConnected) return;
            if (imageRatios.get(key) !== ratio) {
              imageRatios.set(key, ratio);
              width(percent);
              layoutImageText(figure);
              if (opts.onImageRatio) opts.onImageRatio();
              else fitCurrent();
            }
          } catch (e) { /* картинка недоступна */ } finally { URL.revokeObjectURL(url); }
        } else img.replaceWith(document.createTextNode('Картинка недоступна'));
      }).catch(() => { if (figure.isConnected) img.replaceWith(document.createTextNode('Картинка недоступна')); });
      if (viewOnly) previewImages.push(loading);
    }
    function insertBlock(block, target = E.ta) {
      if (!target || !host.contains(target)) return;
      commit();
      const index = Number(target.closest('[data-pad-page]')?.dataset.padPage ?? E.cur);
      const start = cursorOffset(target), end = start + target.selectionEnd - target.selectionStart;
      const before = E.pages[index].slice(0, start), after = E.pages[index].slice(end);
      const left = before.endsWith('\n') || !before ? before : before + '\n';
      const right = after.startsWith('\n') || !after ? after : '\n' + after;
      E.pages[index] = left + block + right;
      revealPaginated(index, left.length + block.length + 1, true);
      saveSoon();
      E.save();
    }
    E.insertBlock = insertBlock;
    E.insertImage = async (blob, target) => {
      const image = await notebookImage(blob);
      if (!host.contains(target) || !host.isConnected || host.getClientRects().length === 0) return;
      const key = newId('i');
      await DB.put('kv', image, padImageKey(key));
      if (host.contains(target) && host.getClientRects().length > 0) insertBlock('![Картинка](polka-pad-image:' + key + '/100)', target);
    };
    E.pasteText = (target, text) => {
      if (!host.contains(target) || host.getClientRects().length === 0) return;
      target.focus({ preventScroll: true });
      target.setRangeText(text, target.selectionStart, target.selectionEnd, 'end');
      target.dispatchEvent(new Event('input'));
    };
    rich.onscroll = () => {
      host.style.setProperty('--pad-paper-scroll', rich.scrollTop + 'px');
      if (paged()) return;
      const top = rich.getBoundingClientRect().top;
      const section = Array.from(rich.children).find((page) => page.getBoundingClientRect().bottom > top + 1);
      if (section) { visiblePage = Number(section.dataset.padPage); syncFolio(); }
    };
    // лист переполнен — хвост переезжает на следующий лист (и так по цепочке). Меряем копией поля той же ширины.
    const meter = document.createElement('textarea'); meter.className = 'pad-ta'; meter.tabIndex = -1; meter.setAttribute('aria-hidden', 'true');
    meter.style.cssText = 'visibility:hidden;pointer-events:none';
    host.appendChild(meter);
    const fits = (t) => { meter.value = t; return meter.scrollHeight <= meter.clientHeight + 1; };
    // высота текста без рамки поля — чтобы понять, на первой или последней строке курсор
    const lines = document.createElement('textarea'); lines.className = 'pad-ta'; lines.tabIndex = -1; lines.setAttribute('aria-hidden', 'true');
    lines.style.cssText = 'visibility:hidden;pointer-events:none;bottom:auto;height:0;min-height:0';
    host.appendChild(lines);
    const textH = (t, width) => {
      lines.style.width = width == null ? '' : width + 'px';
      lines.value = t;
      return lines.scrollHeight;
    };
    const onFirstLine = () => textH(ta.value.slice(0, ta.selectionStart)) <= textH('x');
    const onLastLine = () => textH(ta.value.slice(0, ta.selectionEnd)) >= textH(ta.value);
    function fittingPrefix(t, accept) {
      if (accept(t)) return t.length;
      let lo = 0, hi = t.length;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (accept(t.slice(0, mid))) lo = mid;
        else hi = mid - 1;
      }
      const boundary = Math.max(t.lastIndexOf('\n', lo - 1), t.lastIndexOf(' ', lo - 1)) + 1;
      let cut = boundary > lo * .6 ? boundary : lo;
      if (/[\uD800-\uDBFF]/.test(t.charAt(cut - 1)) && /[\uDC00-\uDFFF]/.test(t.charAt(cut))) cut--;
      return cut;
    }
    function imageMetrics(image) {
      const available = meter.clientHeight;
      const lineHeight = parseFloat(getComputedStyle(meter).lineHeight);
      const ratio = imageRatios.get(image[1]) || 2 / 3;
      const width = meter.clientWidth * Math.max(15, Math.min(100, Number(image[2]))) / 100;
      const maxHeight = paged() ? Math.max(0, available - lineHeight * 2 - 20) : Infinity;
      const angle = Number(image[3] || 0) * Math.PI / 180;
      const sin = Math.abs(Math.sin(angle)), cos = Math.abs(Math.cos(angle));
      const widthRatio = cos + ratio * sin, heightRatio = sin + ratio * cos;
      const imageWidth = angle ? Math.min(width, meter.clientWidth / widthRatio, maxHeight / heightRatio) : width;
      const boxWidth = imageWidth * widthRatio;
      const height = Math.min(imageWidth * heightRatio, maxHeight);
      const spacing = ruled() ? Math.ceil(height / lineHeight) * lineHeight - height : 20;
      return { width: boxWidth, height, imageWidth, imageHeight: imageWidth * ratio, spacing, sideWidth: Math.max(0, meter.clientWidth - boxWidth - 12) };
    }
    function sidePrefix(text, height, width) {
      const lineHeight = parseFloat(getComputedStyle(meter).lineHeight);
      if (width < Math.max(82, options.size * 5) || height < lineHeight) return 0;
      return fittingPrefix(text, (part) => textH(part, width) <= height + 1);
    }
    function pageCut(text) {
      const entries = text.split('\n');
      if (!entries.some((line) => PAD_IMAGE.test(line))) return fittingPrefix(text, fits);
      const lineHeight = parseFloat(getComputedStyle(meter).lineHeight);
      const available = meter.clientHeight;
      let used = 0, start = 0, end = 0, wrap = null;
      const heightOf = (part) => {
        const start = wrap ? sidePrefix(part, wrap.height, wrap.sideWidth) : 0;
        return Math.max(lineHeight, textH(part.slice(start)));
      };
      for (const entry of entries) {
        const image = entry.match(PAD_IMAGE);
        if (image) {
          const before = text.slice(start, end > start ? end - 1 : end);
          const cut = fittingPrefix(before, (part) => used + heightOf(part) <= available + 1);
          if (cut < before.length) return start + cut;
          used += heightOf(before);
          wrap = imageMetrics(image);
          if (used + wrap.height + wrap.spacing + lineHeight > available + 1 && end > 0) return end;
          used += wrap.height + wrap.spacing;
          start = end + entry.length + 1;
        }
        end += entry.length + 1;
      }
      return start + fittingPrefix(text.slice(start), (part) => used + heightOf(part) <= available + 1);
    }
    function joinContinuations(index, caret) {
      const pages = [], position = { index, caret };
      for (let i = 0; i < E.pages.length; i++) {
        if (i === index) {
          position.index = continuations[i] ? pages.length - 1 : pages.length;
          if (continuations[i]) position.caret += pages.at(-1).length;
        }
        if (continuations[i]) pages[pages.length - 1] += E.pages[i];
        else pages.push(E.pages[i]);
      }
      if (pages.length !== E.pages.length) {
        E.pages = pages;
        continuations.length = pages.length;
        continuations.fill(false);
      }
      return position;
    }
    function paginate(index, caret, from = 0) {
      const position = { index, caret, changed: false };
      if (!paged() || meter.clientHeight <= 1 || !meter.clientWidth) return position;
      const limit = Math.max(0, meter.clientHeight - parseFloat(getComputedStyle(meter).lineHeight) * 2 - 20);
      host.style.setProperty('--pad-image-max-height', limit + 'px');
      if (opts.fixedPages) return position;
      for (let page = from; page < E.pages.length; page++) {
        const text = E.pages[page];
        const cut = pageCut(text);
        if (cut <= 0 || cut >= text.length) continue;
        E.pages.splice(page, 1, text.slice(0, cut), text.slice(cut));
        continuations.splice(page + 1, 0, true);
        if (position.index > page || (position.index === page && position.caret > cut)) {
          if (position.index === page) position.caret -= cut;
          position.index++;
        }
        position.changed = true;
      }
      return position;
    }
    function revealPaginated(index, caret, focus, regroup = false, force = true) {
      const before = E.pages.slice();
      const anchor = regroup ? joinContinuations(index, caret) : { index, caret };
      const position = paginate(anchor.index, anchor.caret);
      const changed = before.length !== E.pages.length || before.some((page, i) => page !== E.pages[i]);
      if (!changed && !force) return;
      const page = opts.previewIndex ? opts.previewIndex(E.pages.length) : position.index;
      show(page, null, false);
      if (!viewOnly) focusAt(page, position.caret, focus);
      if (changed) saveSoon();
    }
    function fitCurrent() {
      if (!paged() || host.getClientRects().length === 0) return;
      commit();
      const position = paginate(E.cur, cursorOffset(E.ta), E.cur);
      if (!position.changed) { syncFolio(); return; }
      const focused = host.contains(document.activeElement);
      show(position.index, null, false);
      focusAt(position.index, position.caret, focused);
      saveSoon();
    }
    E.reflowAfterFont = () => {
      if (!host.isConnected || !host.getClientRects().length) return;
      applyAppearance();
      const refresh = () => {
        if (!paged()) return;
        commit();
        revealPaginated(E.cur, cursorOffset(E.ta), host.contains(document.activeElement), true, false);
      };
      refresh();
      if (!document.fonts) return;
      const style = getComputedStyle(meter);
      document.fonts.load(style.fontSize + ' ' + style.fontFamily).then(() => {
        if (host.contains(meter) && host.getClientRects().length) {
          applyAppearance();
          refresh();
        }
      }).catch(() => {});
    };
    ta.addEventListener('input', (event) => {
      syncFolio();
      if (!event.isComposing) fitCurrent();
      saveSoon();
    });
    ta.addEventListener('compositionend', fitCurrent);
    ta.addEventListener('keydown', (ev) => {
      if (viewOnly) return;
      ev.stopPropagation();
      if (ev.key === 'Escape' || ((ev.ctrlKey || ev.metaKey) && ev.code === 'KeyN')) { ev.preventDefault(); if (opts.onEscape) opts.onEscape(); return; }
      // стрелки переходят с листа на лист, как по одной длинной странице
      if (!ev.shiftKey && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
        const a = ta.selectionStart, b = ta.selectionEnd, last = E.pages.length - 1;
        if (ev.key === 'ArrowDown' && E.cur < last && onLastLine()) { ev.preventDefault(); show(E.cur + 1, 0); return; }
        if (ev.key === 'ArrowUp' && E.cur > 0 && onFirstLine()) { ev.preventDefault(); show(E.cur - 1, -1); return; }
        if (ev.key === 'ArrowRight' && E.cur < last && a === b && b === ta.value.length) { ev.preventDefault(); show(E.cur + 1, 0); return; }
        if (ev.key === 'ArrowLeft' && E.cur > 0 && a === b && a === 0) { ev.preventDefault(); show(E.cur - 1, -1); return; }
      }
      // Backspace в начале листа — к концу предыдущего
      if (ev.key === 'Backspace' && E.cur > 0 && ta.selectionStart === 0 && ta.selectionEnd === 0) {
        ev.preventDefault();
        if (!ta.value.trim()) { E.pages.splice(E.cur, 1); continuations.splice(E.cur, 1); show(E.cur - 1, -1, false); saveSoon(); return; }
        show(E.cur - 1, -1); return;
      }
      if (ev.key === 'PageDown' || (ev.ctrlKey && ev.key === 'ArrowRight' && ev.altKey)) { ev.preventDefault(); nextSheet(); }
      if (ev.key === 'PageUp') { ev.preventDefault(); if (E.cur > 0) show(E.cur - 1, -1); }
    });
    folio.addEventListener('click', (ev) => {
      if (ev.target.closest('.pf-prev')) show(E.cur - 1, -1);
      else if (ev.target.closest('.pf-next')) nextSheet();
    });
    let wAcc = 0, wLock = 0;
    if (!viewOnly) host.onwheel = (ev) => {
      ev.stopPropagation();
      if (!paged() || E.pages.length < 2) return;
      wAcc += ev.deltaY;
      if (Date.now() < wLock || Math.abs(wAcc) < 60) return;
      const d = wAcc > 0 ? 1 : -1; wAcc = 0; wLock = Date.now() + 350;
      if (E.cur + d >= 0 && E.cur + d < E.pages.length) {
        ev.preventDefault();
        show(E.cur + d, d > 0 ? 0 : -1);
      }
    };
    if (!viewOnly) {
      notebookClipboard(host, E);
      host.onclick = (event) => {
        if (event.target.closest('textarea, button, .pad-image, .pad-folio')) return;
        const section = event.target.closest('[data-pad-page]') || (!paged() && [...rich.children]
          .findLast((sheet) => sheet.getBoundingClientRect().top <= event.clientY));
        const index = section ? Number(section.dataset.padPage) : (paged() ? E.cur : visiblePage);
        focusAt(index, E.pages[index].length);
      };
    }
    applyAppearance();
    const last = viewOnly ? 0 : E.pages.length - 1;
    revealPaginated(last, E.pages[last].length, false);
    if (!opts.fixedPages) E.reflowAfterFont();
    E.showPreview = (index, pages) => {
      if (pages) {
        E.previewMissing = index >= pages.length;
        E.pages = E.previewMissing ? [''] : pages;
      }
      paginate(index, 0);
      show(index, null, false);
    };
    E.waitForPreviewImages = async () => {
      let batch;
      do {
        batch = previewImages;
        await Promise.all(batch);
      } while (host.isConnected && batch !== previewImages);
    };
    E.previewAnchor = (index) => {
      let block = index, caret = 0;
      for (let i = 1; i <= index; i++) if (continuations[i]) block--;
      for (let i = index; i > 0 && continuations[i]; i--) caret += E.pages[i - 1].length;
      return { block, caret };
    };
    E.restorePreviewAnchor = ({ block, caret }) => {
      let index = 0;
      while (index < E.pages.length - 1 && block > 0) {
        index++;
        if (!continuations[index]) block--;
      }
      while (continuations[index + 1] && caret >= E.pages[index].length) {
        caret -= E.pages[index].length;
        index++;
      }
      show(index, null, false);
      focusAt(index, caret);
      if (!paged() && E.ta) {
        const line = parseFloat(getComputedStyle(meter).lineHeight);
        const y = E.ta.getBoundingClientRect().top + textH(E.ta.value.slice(0, E.ta.selectionStart), E.ta.clientWidth);
        rich.scrollTop += y - rich.getBoundingClientRect().top - line;
      }
    };
    E.focusEnd = () => focusAt(E.cur, E.pages[E.cur].length);
    if (!viewOnly && host.id === 'pad-sheet') {
      const capture = (field) => {
        const page=Number(field.closest('[data-pad-page]')?.dataset.padPage ?? E.cur);
        const anchor=E.previewAnchor(page), caret=anchor.caret+cursorOffset(field);
        return {block:anchor.block,caret,end:caret+field.selectionEnd-field.selectionStart};
      };
      const promote = (anchor) => {
        E.save();
        const editor = richNotebook([host], id, { onEscape: closePad });
        PADE = editor;
        editor.restorePreviewAnchor(anchor);
        return editor;
      };
      const change = (anchor, cmd, value) => {
        if (PADE !== E) return;
        promote(anchor).command(cmd, value, { block: anchor.block, start: anchor.caret, end: anchor.end });
      };
      let caretBeforeBook = null;
      const currentCaret = () => {
        if (E.ta?.isConnected) {
          const { block, caret } = capture(E.ta);
          return { block, caret };
        }
        const anchor = E.previewAnchor(E.cur);
        return { block: anchor.block, caret: anchor.caret + E.pages[E.cur].length };
      };
      E.rememberCaret = (event) => {
        if (!event && E.ta === document.activeElement) caretBeforeBook = currentCaret();
      };
      E.linkAnchor = () => E.ta === document.activeElement && !currentSelection() ? currentCaret() : caretBeforeBook || currentCaret();
      E.insertLink = (label, href, anchor = currentCaret()) => {
        if (PADE !== E) return;
        commit();
        const { block, caret } = anchor;
        // В старом блокноте картинка занимает строку Markdown, в форматированном — один символ.
        let start = 0;
        for (let index = 0; index < block; index++) {
          do { start++; } while (continuations[start]);
        }
        let end = start + 1;
        while (continuations[end]) end++;
        const prefix = E.pages.slice(start, end).join('').slice(0, caret);
        const runs = NotebookRich.decode({ pages: [prefix] })[0];
        const at = runs.reduce((length, run) => length + run.text.length, 0);
        promote({ block, caret: at }).insertLink(label, href);
      };
      const signal=notebookListeners.get(host)?.signal;
      host.addEventListener('keydown',ev=>{
        const cmd={KeyB:'bold',KeyI:'italic',KeyU:'underline'}[ev.code];
        if(PADE!==E||!cmd||!(ev.ctrlKey||ev.metaKey)||ev.target.tagName!=='TEXTAREA')return;
        ev.preventDefault();ev.stopImmediatePropagation();change(capture(ev.target),cmd);
      },{capture:true,signal});
      host.addEventListener('contextmenu',ev=>{
        const field=ev.target.closest('textarea')||E.ta;
        if(!field||PADE!==E)return;
        ev.preventDefault();
        const anchor = capture(field);
        NotebookRich.toolsAt({ x: ev.clientX, y: ev.clientY }, (cmd, value) => change(anchor, cmd, value));
      },{signal});
    }
    return E;
  }

  // ---- блокнот в книге ----
  let PADE = null;
  const padOpen = () => !$('pad').hidden;
  const padWidthHandle = $('pad-width-handle');
  if (Number.isFinite(S.padWidth)) reader.style.setProperty('--pad-custom-width', S.padWidth + 'px');
  const maxPadWidth = () => Math.max(matchMedia('(max-width: 1100px)').matches ? 290 : 360, Math.min(560, innerWidth - 460));
  function describePadWidth() {
    if (!padOpen()) return;
    const width = Math.round($('pad').getBoundingClientRect().width);
    padWidthHandle.setAttribute('aria-valuemin', '236');
    padWidthHandle.setAttribute('aria-valuemax', String(maxPadWidth()));
    padWidthHandle.setAttribute('aria-valuenow', String(width));
  }
  function setPadWidth(width) {
    const value = Math.round(Math.max(236, Math.min(maxPadWidth(), width)));
    reader.style.setProperty('--pad-custom-width', value + 'px');
    describePadWidth();
    return value;
  }
  function savePadWidth() {
    if (!padOpen()) return;
    S.padWidth = Math.round($('pad').getBoundingClientRect().width);
    saveSettings();
    PADE?.reflowAfterFont();
    relayout();
  }
  padWidthHandle.onpointerdown = (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    padWidthHandle.setPointerCapture(event.pointerId);
    const startX = event.clientX, startWidth = $('pad').getBoundingClientRect().width;
    padWidthHandle.onpointermove = (move) => setPadWidth(startWidth + startX - move.clientX);
    padWidthHandle.onlostpointercapture = () => {
      padWidthHandle.onpointermove = null;
      savePadWidth();
    };
  };
  padWidthHandle.onkeydown = (event) => {
    const width = $('pad').getBoundingClientRect().width;
    const next = { ArrowLeft: width + 12, ArrowRight: width - 12, Home: 236, End: maxPadWidth() }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    setPadWidth(next);
    savePadWidth();
  };
  async function openPad(anchor = null) {
    if (!R.book || R.filePreview || padOpen()) return;
    closePanels();
    $('pad').hidden = false; reader.classList.add('pad-on'); $('btn-pad').classList.add('active');
    PADE = padOf(R.id)?.format === 2 ? richNotebook([$('pad-sheet')], R.id, { onEscape: closePad }) : padEditor($('pad-sheet'), R.id, { onEscape: closePad });
    describePadWidth();
    syncSettings();
    const editor = PADE;
    if (!anchor) editor.focusEnd();
    await relayout();
    if (anchor && PADE === editor) editor.restorePreviewAnchor(anchor);
  }
  async function closePad() {
    if (!padOpen()) return;
    if (PADE) R.padCaret = PADE.linkAnchor();
    if (PADE) { if(PADE.dispose)PADE.dispose();else PADE.save(); }
    PADE = null;
    if ($('pad').contains(document.activeElement)) document.activeElement.blur();
    $('pad').hidden = true; reader.classList.remove('pad-on'); $('btn-pad').classList.remove('active');
    syncSettings();
    await relayout();
  }
  const togglePad = () => (padOpen() ? closePad() : openPad());
  window.__pad = { open: openPad, close: closePad, editor: () => PADE };
  $('btn-pad').onclick = togglePad;
  $('set-pad-numbers').onchange = (event) => changePadOption('numbers', event.target.checked);
  $('set-pad-pinned').onchange = (event) => changePadOption('pinned', event.target.checked);
  $('set-pad-size').oninput = (event) => { $('pad-size-value').textContent = event.target.value; };
  $('set-pad-size').onchange = (event) => changePadOption('size', event.target.valueAsNumber);
  // клик по тексту книги (не по полям для листания) закрывает листок
  stage.addEventListener('mousedown', (ev) => {
    if (!padOpen() || ev.button !== 0 || ev.target.closest('button')) return;
    const z = zoneOf(ev.clientX - stage.getBoundingClientRect().left);
    if (!z) setTimeout(() => {
      if (padOpen() && !padOptions(R.id).pinned && !String(window.getSelection())) closePad();
    }, 0);
  });

  // ---- раздел «Блокноты» на главной ----
  const PADV = { open: null, query: '', spread: null };
  const padArrangement = () => LS.get('padArrangement', { order: [], stacks: [] });

  function confirmPadDeletion(id) {
    closeCtx();
    const own = ownNotebook(id), record = padOf(id);
    if (!own && padEmpty(record)) return;
    const dialog = $('pad-delete-dialog');
    const cancel = $('pad-delete-cancel'), confirm = $('pad-delete-confirm'), error = $('pad-delete-error');
    const title = own?.title || L.metas[id]?.title || record?.title || 'Без названия';
    const linkedDiary = !own && native?.noteRead;
    $('pad-delete-message').textContent = 'Записи блокнота «' + title + '» будут удалены без возможности восстановления.' +
      (linkedDiary ? ' В дневнике будет удалён раздел «Блокнот», если он есть.' : '');
    error.hidden = true;
    cancel.onclick = () => dialog.close();
    dialog.oncancel = (event) => { if (confirm.disabled) event.preventDefault(); };
    confirm.onclick = async () => {
      confirm.disabled = cancel.disabled = true;
      error.hidden = true;
      try {
        if (linkedDiary) await serial(async () => {
          const ctx = padCtxFor(id);
          const path = await bookNotePath(ctx, false);
          if (!path) return;
          const md = await readNoteForUpdate(path);
          if (!noteBelongs(md, id)) throw new Error('Файл дневника относится к другой книге');
          const lines = md.split('\n');
          const range = padRange(lines.map((line) => line.replace(/\r$/, '')));
          if (range) {
            lines.splice(range.at, range.after - range.at);
            await native.noteWrite(path, lines.join('\n'));
          }
        });
        const { order, stacks } = padArrangement();
        const remainingStacks = stacks.map((stack) => stack.ids.includes(id)
          ? { ...stack, ids: stack.ids.filter((member) => member !== id) } : stack)
          .filter((stack, index) => stack.ids.length || !stacks[index].ids.length);
        if (!LS.set('padArrangement', { order: order.filter((member) => member !== id), stacks: remainingStacks })) {
          throw new Error('Не удалось сохранить состав стопок');
        }
        for (const key of ['archivedPads', 'padOptions', 'pads', 'ownNotebooks']) {
          const entries = LS.get(key, {});
          if (!Object.hasOwn(entries, id)) continue;
          delete entries[id];
          if (!LS.set(key, entries)) throw new Error('Не удалось сохранить данные блокнотов');
        }
        if (!remainingStacks.some((stack) => stack.id === PADV.fullStack)) PADV.fullStack = null;
        dialog.close();
        renderLibrary();
        toast('Блокнот удалён');
      } catch (cause) {
        console.warn(cause);
        error.textContent = 'Не удалось удалить блокнот. ' + cause.message;
        error.hidden = false;
      } finally {
        confirm.disabled = cancel.disabled = false;
      }
    };
    dialog.showModal();
  }

  function padCoverHtml(id, caption) {
    const cover = ownNotebook(id)?.cover;
    return '<span class="padc-art' + (cover ? ' pad-own-cover' : '') + '" data-cover="' +
      esc(Object.hasOwn(PAD_COVERS, cover) ? cover : 'kraft') + '" aria-hidden="true">' +
      notebookCover(false, caption) + '</span>';
  }

  function padCardArt(id, title, author) {
    const own = ownNotebook(id);
    const caption = '<span class="padc-imprint"><span class="padc-t">' + esc(title) + '</span>' +
      (!own && author ? '<span class="padc-a">' + esc(author) + '</span>' : '') + '</span>';
    if (own) return padCoverHtml(id, caption);
    const cover = L.metas[id]?.cover;
    const [tone, shade] = PALETTE[hash(title) % PALETTE.length];
    const book = cover
      ? '<img class="padc-book" src="' + esc(cover) + '" alt="" loading="lazy" draggable="false">'
      : '<span class="padc-book" style="background:linear-gradient(155deg,' + tone + ',' + shade + ')"></span>';
    return '<span class="padc-art" aria-hidden="true">' + book + notebookCover(false, caption) + '</span>';
  }

  function editOwnNotebook(id) {
    const existing = ownNotebook(id);
    const options = padOptions(id);
    const appearance = padAppearance(options);
    const dialog = $('pad-options-dialog');
    const swatches = (key, name, values, selected) => '<div class="set-label" id="own-label-' + key + '">' + name +
      '</div><div class="pad-colors" role="group" aria-labelledby="own-label-' + key + '">' +
      Object.entries(values).map(([value, [label, color]]) => {
        const mark = padLuminance(color) < .22 ? '#fff' : '#24201a';
        return '<button type="button" data-option="' + key + '" data-value="' + value + '" title="' + label +
          '" aria-label="' + label + '" style="--swatch:' + color + ';--swatch-mark:' + mark +
          '" aria-pressed="' + (value === selected) + '" class="' + (value === selected ? 'active' : '') + '"></button>';
      }).join('') + '</div>';
    const segments = (key, name, values) => '<div class="set-label" id="own-label-' + key + '">' + name +
      '</div><div class="segmented full pad-options" role="group" aria-labelledby="own-label-' + key + '">' +
      values.map(([value, label]) => '<button type="button" data-option="' + key + '" data-value="' + value +
        '" aria-pressed="' + (value === options[key]) + '" class="' + (value === options[key] ? 'active' : '') + '">' + label + '</button>').join('') + '</div>';
    const resolved = (colors, values) => Object.fromEntries(Object.entries(colors).map(([key, [label]]) => [key, [label, values[key].color]]));
    dialog.innerHTML = '<form><header><h2 id="pad-options-heading">' + (existing ? 'Оформление блокнота' : 'Новый блокнот') +
      '</h2><button type="button" data-close-pad-form aria-label="Закрыть">×</button></header>' +
      '<label class="set-label" for="own-pad-title">Название</label><input id="own-pad-title" placeholder="Как назовём блокнот?" required maxlength="100" value="' +
      esc(existing?.title || '') + '">' +
      swatches('cover', 'Цвет обложки', PAD_COVERS, existing?.cover || 'flax') +
      swatches('paper', 'Цвет бумаги', resolved(PAD_COLORS, appearance.papers), appearance.paperId) +
      swatches('ink', 'Цвет чернил', resolved(PAD_INKS, appearance.inks), appearance.inkId) +
      segments('font', 'Шрифт блокнота', [['book', 'Книжный'], ['hand', 'Рукописный']]) +
      segments('rule', 'Разметка листа', [['plain', 'Без разметки'], ['lines', 'Линейка'], ['dots', 'Точки']]) +
      '<footer><button type="submit" class="qp-save">' + (existing ? 'Сохранить' : 'Создать') + '</button></footer></form>';
    dialog.onclick = (event) => {
      if (event.target.closest('[data-close-pad-form]')) { dialog.close(); return; }
      const button = event.target.closest('[data-option]');
      if (!button) return;
      for (const sibling of button.parentElement.children) {
        sibling.classList.toggle('active', sibling === button);
        sibling.setAttribute('aria-pressed', String(sibling === button));
      }
    };
    dialog.querySelector('form').onsubmit = (event) => {
      event.preventDefault();
      const title = dialog.querySelector('input').value.trim();
      if (!title) { dialog.querySelector('input').focus(); return; }
      const choices = Object.fromEntries(Array.from(dialog.querySelectorAll('[data-option].active'), (button) => [button.dataset.option, button.dataset.value]));
      const { cover, ...style } = choices;
      const key = id || 'own-' + crypto.randomUUID();
      if (!LS.set('ownNotebooks', { ...ownNotebooks(), [key]: { title, cover, options: { ...options, ...style }, t: existing?.t || Date.now() } })) return;
      dialog.close();
      if (NB.view === 'archive') { ARCH.open = key; renderArchive(); }
      else { PADV.open = key; renderPads(); }
    };
    dialog.showModal();
    dialog.querySelector('input').focus();
  }

  function movePadCard(source, target, after) {
    const { order, stacks } = padArrangement();
    const original = stacks.find((stack) => stack.ids.includes(source));
    const otherStacks = stacks.map((stack) => ({ ...stack, ids: stack.ids.filter((id) => id !== source) }));
    if (target === 'new') {
      otherStacks.push({ id: crypto.randomUUID(), title: 'Новая стопка', ids: [source] });
    } else if (target.startsWith('stack:')) {
      const next = otherStacks.find((stack) => 'stack:' + stack.id === target);
      if (!next) return;
      if (original?.id === next.id) return;
      next.ids.push(source);
    } else {
      if (source === target) return;
      const container = otherStacks.find((stack) => stack.ids.includes(target));
      const visibleOrder = Array.from($('pads').querySelectorAll('.pads-grid [data-pad]'), (button) => button.dataset.pad);
      const row = container ? container.ids : visibleOrder.concat(order.filter((id) => !visibleOrder.includes(id)));
      const items = row.filter((id) => id !== source);
      const index = items.indexOf(target);
      if (index < 0) return;
      items.splice(index + Number(after), 0, source);
      if (container) container.ids = items;
      else { order.splice(0, order.length, ...items); }
    }
    if (!LS.set('padArrangement', { order, stacks: otherStacks.filter((stack) => stack.id !== original?.id || stack.ids.length > 0) })) return;
    renderPads();
  }

  function closePadStack() { $('pad-stack-pop').hidden = true; PADV.stack = null; }
  function placePadStack() {
    const popup = $('pad-stack-pop');
    const button = PADV.stack;
    if (popup.hidden || !button?.isConnected) { closePadStack(); return; }
    const r = button.getBoundingClientRect(), viewport = window.visualViewport;
    const top = Math.max((viewport?.offsetTop || 0) + 12, $('lib-main').getBoundingClientRect().top + 10);
    const bottom = (viewport?.offsetTop || 0) + (viewport?.height || innerHeight) - 12;
    if (r.bottom < top || r.top > bottom) { closePadStack(); return; }
    popup.style.maxHeight = '';
    const height = popup.getBoundingClientRect().height;
    const above = r.top - top - 8, below = bottom - r.bottom - 8;
    const width = viewport?.width || innerWidth;
    const offset = viewport?.offsetLeft || 0;
    const popupWidth = popup.getBoundingClientRect().width;
    const centered = width < 540 || Math.max(above, below) < Math.min(150, height);
    const openBelow = below >= height || (above < height && below >= above);
    const available = centered ? bottom - top : openBelow ? below : above;
    const fitted = Math.min(height, available);
    popup.style.left = Math.max(offset + 12, Math.min(centered ? offset + (width - popupWidth) / 2 : r.left, offset + width - popupWidth - 12)) + 'px';
    popup.style.top = (centered ? top + (available - fitted) / 2 : openBelow ? r.bottom + 8 : r.top - 8 - fitted) + 'px';
    popup.style.maxHeight = fitted + 'px';
  }

  function showPadStack(button) {
    if (PADV.stack === button) { closePadStack(); return; }
    const stack = padArrangement().stacks.find((item) => item.id === button.dataset.padStack);
    if (!stack) return;
    const all = pads();
    const popup = $('pad-stack-pop');
    const members = stack.ids.filter((id) => !isArchived('pad', id) && (ownNotebook(id) || !padEmpty(all[id])));
    popup.innerHTML = '<header><h2>' + esc(stack.title) + '</h2><button type="button" class="icon-btn" data-expand-stack aria-label="Открыть стопку на весь экран" title="Открыть стопку на весь экран"><svg viewBox="0 0 24 24"><path d="M9 4H4v5m11-5h5v5M4 15v5h5m11 0h5v-5"/></svg></button></header>' +
      '<div class="pad-stack-list">' + (members.length ? members.map((id) => {
        const title = ownNotebook(id)?.title || L.metas[id]?.title || all[id]?.title || 'Блокнот';
        const author = L.metas[id]?.authors?.[0] || all[id]?.author || '';
        return '<button type="button" draggable="true" data-pad="' + esc(id) + '">' +
          padCoverHtml(id, '') + '<span><b>' + esc(title) + '</b>' + (author ? '<small>' + esc(author) + '</small>' : '') + '</span></button>';
      }).join('') : '<p class="nothing">Перетащите сюда блокнот</p>') + '</div>';
    PADV.stack = button;
    popup.hidden = false;
    placePadStack();
    popup.querySelector('[data-expand-stack]').focus({ preventScroll: true });
  }
  window.addEventListener('resize', debounce(() => {
    describePadWidth();
    PADE?.reflowAfterFont();
    PADV.spread?.resize();
  }, 120));
  function closePadSpread() {
    const previous = PADV.backToStack;
    PADV.backToStack = null;
    PADV.open = null;
    renderPads();
    if (!previous) return;
    $('lib-main').scrollTop = previous.scroll;
    const button = Array.from($('pads').querySelectorAll('[data-pad-stack]')).find((item) => item.dataset.padStack === previous.id);
    if (button) showPadStack(button);
  }
  function snapshotPadLeaf(sheet) {
    const copy = sheet.cloneNode(true);
    const computed = getComputedStyle(sheet);
    Object.assign(copy.style, { width: '100%', height: '100%', animation: 'none', boxShadow: computed.boxShadow, borderRadius: computed.borderRadius });
    for (const key of ['--pad-top', '--pad-side', '--pad-bottom']) copy.style.setProperty(key, computed.getPropertyValue(key));
    const folio = getComputedStyle(sheet.querySelector('.pad-folio'));
    Object.assign(copy.querySelector('.pad-folio').style, { left: folio.left, right: folio.right });
    copy.querySelectorAll('.nr-image-grip').forEach((grip) => grip.remove());
    copy.querySelectorAll('.nr-image-frame.selected').forEach((frame) => frame.classList.remove('selected'));
    copy.querySelectorAll('textarea').forEach((field, i) => { field.value = sheet.querySelectorAll('textarea')[i].value; });
    // Снимок сохраняет уже декодированные картинки, даже если их blob-адрес был освобождён.
    const images = sheet.querySelectorAll('img');
    copy.querySelectorAll('img').forEach((target, i) => {
      const image = images[i];
      if (!image.naturalWidth || !image.offsetWidth || !image.offsetHeight) return;
      const canvas = document.createElement('canvas'), scale = Math.min(2, devicePixelRatio || 1);
      canvas.width = Math.ceil(image.offsetWidth * scale);
      canvas.height = Math.ceil(image.offsetHeight * scale);
      const ctx = canvas.getContext('2d');
      const fit = Math.min(canvas.width / image.naturalWidth, canvas.height / image.naturalHeight);
      const width = image.naturalWidth * fit, height = image.naturalHeight * fit;
      ctx.drawImage(image, 0, (canvas.height - height) / 2, width, height);
      Object.assign(canvas.style, { display: 'block', width: image.offsetWidth + 'px', height: image.offsetHeight + 'px', borderRadius: getComputedStyle(image).borderRadius });
      if (target.classList.contains('nr-image')) {
        canvas.className = target.className;
        canvas.style.transform = target.style.transform;
      }
      target.replaceWith(canvas);
    });
    return copy;
  }
  function makePadTurnSlot(sheet, overlay, rect) {
    const slot = makeSlot(overlay);
    slot.classList.add('on');
    Object.assign(slot.style, { left: rect.left + 'px', top: rect.top + 'px', width: rect.width + 'px', height: rect.height + 'px' });
    slot.firstChild.replaceChildren(snapshotPadLeaf(sheet));
    return slot;
  }
  async function imprintPadCover(leaf, url, title) {
    const fallback = document.createElement('div');
    fallback.className = 'pad-cover-fallback';
    fallback.textContent = title;
    leaf.append(fallback);
    if (!url) return;
    try {
      const bookCover = new Image();
      bookCover.src = url;
      await bookCover.decode();
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 400 / Math.max(bookCover.naturalWidth, bookCover.naturalHeight));
      const w = canvas.width = Math.max(1, Math.round(bookCover.naturalWidth * scale));
      const h = canvas.height = Math.max(1, Math.round(bookCover.naturalHeight * scale));
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bookCover, 0, 0, w, h);
      const image = ctx.getImageData(0, 0, w, h);
      const { data } = image;
      const source = new Uint8ClampedArray(data);
      const luminance = (i) => .299 * source[i] + .587 * source[i + 1] + .114 * source[i + 2];
      const feather = Math.max(1, Math.min(w, h) * .045);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          const sample = (Math.min(y + 2, h - 1) * w + Math.min(x + 2, w - 1)) * 4;
          const shade = luminance(i);
          const edge = luminance(sample) - shade;
          const depth = edge < -5 ? -edge * 1.41 : Math.max(0, 169 - shade) * .79 + Math.max(0, edge) * 1.6;
          const fade = Math.min(1, x / feather, y / feather, (w - x - 1) / feather, (h - y - 1) / feather);
          const tone = edge < -5 ? [248, 223, 190] : [84, 54, 33];
          data.set(tone, i);
          data[i + 3] = Math.min(121, depth) * fade * source[i + 3] / 255;
        }
      }
      ctx.putImageData(image, 0, 0);
      const imprint = new Image();
      imprint.alt = 'Обложка книги «' + title + '»';
      imprint.src = canvas.toDataURL();
      await imprint.decode();
      leaf.replaceChildren(imprint);
    } catch (error) { console.warn('Не удалось подготовить оттиск обложки', error); }
  }
  function openPadSpread(box, id, bookTitle, available, settings = {}) {
    const own = ownNotebook(id), standalone = settings.standalone || !!own;
    const back = settings.archived ? '← Архив' : PADV.fullStack ? '← К стопке' : '← Все блокноты';
    const action = standalone
      ? '<button type="button" class="po-action" data-own-pad-style="' + esc(id) + '">Оформление</button>'
      : available
        ? '<button type="button" class="po-action" data-pad-book="' + esc(id) + '">Открыть книгу →</button>'
        : '<span class="po-action po-miss">Книги сейчас нет в папке</span>';
    box.innerHTML = '<div class="pads-open' + (standalone ? ' pads-open-standalone' : '') + '">' +
      '<header class="pad-spread-heading"><button type="button" class="po-back" data-pad-back>' + back + '</button>' +
      '<h2 class="po-t">' + esc(bookTitle) + '</h2>' + action +
      '<button type="button" class="po-share" title="Поделиться разворотом">Поделиться' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M12 15V3m-4 4 4-4 4 4M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/></svg></button></header>' +
      '<div class="pad-spread" tabindex="-1" aria-label="Разворот блокнота"><section class="pad-sheet spread-leaf" aria-label="Левый лист"></section><section class="pad-sheet spread-leaf" aria-label="Правый лист"></section>' +
      '<div class="pad-spread-binding" aria-hidden="true">' + '<i></i>'.repeat(19) + '</div></div></div>';
    const [leftSheet, rightSheet] = box.querySelectorAll('.pad-spread .pad-sheet');
    const spread = leftSheet.parentElement;
    spread.style.setProperty('--pad-spread-kraft', 'url("' + notebookCoverSrc + '")');
    const binding = box.querySelector('.pad-spread-binding');
    const coverLeaf = standalone ? null : document.createElement('div');
    if (coverLeaf) coverLeaf.className = 'pad-cover-leaf';
    else spread.style.setProperty('--own-cover', (PAD_COVERS[own?.cover] || PAD_COVERS.flax)[1]);
    let overlay = null, animation = null;
    const stop = () => {
      animation?.cancel();
      animation = null;
      overlay?.remove();
      overlay = null;
    };
    function beginTurn(delta) {
      stop();
      const dir = Math.sign(delta), moving = dir > 0 ? rightSheet : leftSheet;
      const other = dir > 0 ? leftSheet : rightSheet;
      const rect = moving.getBoundingClientRect();
      if (spread.contains(document.activeElement)) spread.focus({ preventScroll: true });
      if (!rect.width || !rect.height || S.flip === 'off' || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      if (S.flip === 'slide') return () => spread.animate([{ opacity: .55 }, { opacity: 1 }], { duration: 240 });
      overlay = document.createElement('div');
      overlay.className = 'pad-turn-overlay';
      overlay.inert = true;
      overlay.setAttribute('aria-hidden', 'true');
      overlay.dataset.turning = dir > 0 ? 'right' : 'left';
      overlay.style.perspectiveOrigin = (dir > 0 ? rect.left : rect.right) + 'px ' + (rect.top + rect.height / 2) + 'px';
      document.body.append(overlay);
      const current = overlay;
      const stat = makePadTurnSlot(other, current, other.getBoundingClientRect());
      const leaf = makePadTurnSlot(moving, current, rect);
      leaf.style.transformOrigin = (dir > 0 ? 'left' : 'right') + ' center';
      const bindingRect = binding.getBoundingClientRect();
      const bindingCopy = binding.cloneNode(true);
      Object.assign(bindingCopy.style, { left: bindingRect.left + bindingRect.width / 2 + 'px', top: bindingRect.top + 'px', bottom: 'auto', height: bindingRect.height + 'px' });
      current.append(bindingCopy);
      return () => {
        leaf.lastChild.replaceChildren(snapshotPadLeaf(other));
        const duration = 600;
        stat.animate([{ opacity: 1, offset: 0 }, { opacity: 1, offset: .38 }, { opacity: 0, offset: .62 }, { opacity: 0, offset: 1 }], { duration, fill: 'both' });
        animation = leaf.animate([{ transform: 'rotateY(0deg)' }, { transform: 'rotateY(' + (-dir * 180) + 'deg)' }],
          { duration, easing: 'cubic-bezier(.32, .08, .48, 1)', fill: 'both' });
        animation.onfinish = () => { if (overlay === current) stop(); };
      };
    }
    const view = richNotebook([leftSheet, rightSheet], id, {
      cover: coverLeaf, beginTurn, onEscape: settings.archived ? closeArchivedPad : closePadSpread,
    });
    PADV.spread = {
      anchor: view.anchor, move: view.move, applyColors: view.applyColors,
      resize: () => { stop(); view.reflowAfterFont(); },
      save: view.save, stop, dispose: () => { stop(); view.dispose(); },
    };
    const coverReady = coverLeaf && imprintPadCover(coverLeaf, L.metas[id]?.cover, bookTitle);
    const share = box.querySelector('.po-share');
    share.onclick = async () => {
      share.disabled = true;
      try {
        const blob = await window.PolkaNotebookExport.render(spread, {
          title: bookTitle, standalone, coverReady: coverLeaf && !coverLeaf.hidden ? coverReady : null,
        });
        const name = (bookTitle.slice(0, 96) + ' — разворот.png').replace(/[<>:"/\\|?*]/g, '');
        if (share.isConnected) showSharePreview(blob, { title: 'Разворот блокнота', name, savePng: native?.saveNotebookPng, trigger: share });
      } catch (error) {
        console.warn('Не удалось экспортировать разворот', error);
        toast('Не удалось экспортировать разворот');
      } finally {
        share.disabled = false;
      }
    };
  }

  function renderPads() {
    const box = $('pads');
    closePadStack();
    PADV.spread?.dispose();
    PADV.spread = null;
    const all = pads(), q = PADV.query.trim().toLowerCase().replace(/ё/g, 'е');
    const own = ownNotebooks(), arrangement = padArrangement();
    const rank = (id) => arrangement.order.includes(id) ? arrangement.order.indexOf(id) : Infinity;
    const ids = [...new Set([...Object.keys(all), ...Object.keys(own)])].filter((id) => !isArchived('pad', id) && (own[id] || !padEmpty(all[id])))
      .sort((a, b) => (rank(a) - rank(b)) || ((all[b]?.t || own[b]?.t || 0) - (all[a]?.t || own[a]?.t || 0)));
    const title = (id) => own[id]?.title || L.metas[id]?.title || all[id]?.title || 'Без названия';
    const author = (id) => L.metas[id]?.authors?.[0] || all[id]?.author || '';
    if (PADV.open && (own[PADV.open] || all[PADV.open])) {
      const id = PADV.open, inLib = L.entries.some((e) => e.id === id);
      openPadSpread(box, id, title(id), inLib, { standalone: !!own[id] });
      return;
    }
    PADV.open = null;
    const grouped = new Set(arrangement.stacks.flatMap((stack) => stack.ids));
    const expanded = arrangement.stacks.find((stack) => stack.id === PADV.fullStack);
    const candidates = expanded ? expanded.ids.filter((id) => ids.includes(id)) : ids;
    const list = candidates.filter((id) => q ? (title(id) + ' ' + author(id) + ' ' + padText(all[id])).toLowerCase().replace(/ё/g, 'е').includes(q) : expanded || !grouped.has(id));
    const piles = q || expanded ? '' : '<div class="pad-stack-row" aria-label="Стопки">' +
      arrangement.stacks.filter((stack) => !stack.ids.length || stack.ids.some((id) => ids.includes(id))).map((stack) => padStackCard(stack.title, stack.id)).join('') +
      padStackCard('Создать стопку', '') + '</div>';
    const canCreate = !q && !expanded;
    const create = canCreate ? '<button type="button" class="padc pad-new-card" data-new-pad aria-label="Создать блокнот">' +
      '<span class="padc-art" aria-hidden="true">' + notebookCover(false, '') + '</span><span class="pad-create-label">Создать блокнот</span></button>' : '';
    box.innerHTML = '<div class="pads-head pad-list-head">' + (expanded ? '<button class="po-back" data-exit-stack>← Все блокноты</button>' : '') +
      '<h2>' + esc(expanded?.title || 'Блокноты') + '<span>' + (q || expanded ? list.length : ids.length) + '</span></h2></div>' +
      (list.length || canCreate ? '<div class="pads-grid">' + list.map((id) => {
        const name = title(id), who = author(id);
        const label = esc(who ? name + ' — ' + who : name);
        return '<button type="button" draggable="' + !q + '" class="padc" data-pad="' + esc(id) + '" aria-label="' + label + '" title="' + label + '">' +
          padCardArt(id, name, who) + '</button>';
      }).join('') + create + '</div>' : q ? '<p class="nothing">Ничего не найдено</p>' : '<p class="nothing">В стопке пока нет блокнотов</p>') + piles;
  }

  function padStackCard(title, id) {
    return '<button type="button" class="pad-stack-card' + (id ? '' : ' pad-stack-empty') + '" data-pad-stack="' + esc(id) +
      '" aria-label="' + esc(title) + '"><span class="pad-stack-art" aria-hidden="true">' +
      '<i></i>'.repeat(5) + '</span><span' + (id ? '' : ' class="pad-create-label"') + '>' + esc(title) + '</span></button>';
  }

  function openStackNameDialog(id) {
    const { stacks } = padArrangement();
    const stack = stacks.find((item) => item.id === id);
    const dialog = $('pad-options-dialog');
    dialog.innerHTML = '<form><header><h2 id="pad-options-heading">' + (stack ? 'Переименовать стопку' : 'Создать стопку') +
      '</h2><button type="button" data-close-pad-form aria-label="Закрыть">×</button></header>' +
      '<label class="set-label" for="own-pad-title">Название</label><input id="own-pad-title" maxlength="100" required value="' +
      esc(stack?.title || '') + '"><footer><button class="qp-save">' + (stack ? 'Сохранить' : 'Создать') + '</button></footer></form>';
    dialog.onclick = (event) => { if (event.target.closest('[data-close-pad-form]')) dialog.close(); };
    dialog.querySelector('form').onsubmit = (event) => {
      event.preventDefault();
      const title = dialog.querySelector('input').value.trim();
      if (!title) return;
      const arrangement = padArrangement();
      const item = arrangement.stacks.find((candidate) => candidate.id === id);
      if (item) item.title = title;
      else arrangement.stacks.push({ id: crypto.randomUUID(), title, ids: [] });
      if (!LS.set('padArrangement', arrangement)) return;
      dialog.close();
      renderPads();
    };
    dialog.showModal();
    dialog.querySelector('input').focus();
  }

  function openPadCard(id) {
    PADV.backToStack = PADV.stack ? { id: PADV.stack.dataset.padStack, scroll: $('lib-main').scrollTop } : null;
    PADV.open = id;
    renderPads();
    $('lib-main').scrollTop = 0;
  }
  function exitExpandedStack() {
    const id = PADV.fullStack;
    PADV.fullStack = null;
    renderPads();
    $('lib-main').scrollTop = PADV.stackScroll || 0;
    [...$('pads').querySelectorAll('[data-pad-stack]')].find((item) => item.dataset.padStack === id)?.focus({ preventScroll: true });
  }
  $('pads').addEventListener('click', (ev) => {
    if (ev.target.closest('[data-exit-stack]')) { exitExpandedStack(); return; }
    if (ev.target.closest('[data-new-pad]')) { editOwnNotebook(); return; }
    const appearance = ev.target.closest('[data-own-pad-style]');
    if (appearance) { editOwnNotebook(appearance.dataset.ownPadStyle); return; }
    const stack = ev.target.closest('[data-pad-stack]');
    if (stack) { stack.dataset.padStack ? showPadStack(stack) : openStackNameDialog(); return; }
    const c = ev.target.closest('[data-pad]');
    if (c) { openPadCard(c.dataset.pad); return; }
    if (ev.target.closest('[data-pad-back]')) { closePadSpread(); return; }
    const b = ev.target.closest('[data-pad-book]');
    if (b) {
      const padAnchor = PADV.spread?.anchor();
      PADV.spread?.save();
      const e = L.entries.find((x) => x.id === b.dataset.padBook);
      if (e && isArchived('book', e.id)) openArchivedBookFromNotebook(e, padAnchor);
      else if (e) openEntry(e, null, { withPad: true, padAnchor });
    }
  });
  $('pad-stack-pop').addEventListener('click', (event) => {
    if (event.target.closest('[data-expand-stack]') && PADV.stack) {
      PADV.fullStack = PADV.stack.dataset.padStack;
      PADV.stackScroll = $('lib-main').scrollTop;
      renderPads();
      $('lib-main').scrollTop = 0;
      $('pads').querySelector('[data-exit-stack]')?.focus({ preventScroll: true });
      return;
    }
    const card = event.target.closest('[data-pad]');
    if (card) openPadCard(card.dataset.pad);
  });
  for (const node of [$('pads'), $('pad-stack-pop')]) {
    node.addEventListener('dragstart', (event) => {
      const card = event.target.closest('[data-pad]');
      if (!card) return;
      PADV.drag = card.dataset.pad;
      event.dataTransfer.setData('text/plain', PADV.drag);
      event.dataTransfer.effectAllowed = 'move';
    });
    node.addEventListener('dragend', () => {
      PADV.drag = null;
      $('pads').querySelectorAll('.pad-drop-target').forEach((target) => target.classList.remove('pad-drop-target'));
    });
    node.addEventListener('dragover', (event) => {
      const target = event.target.closest('[data-pad-stack], [data-pad]');
      if (!PADV.drag || !target || target.dataset.pad === PADV.drag) return;
      event.preventDefault();
      target.classList.add('pad-drop-target');
    });
    node.addEventListener('dragleave', (event) => event.target.closest('[data-pad-stack], [data-pad]')?.classList.remove('pad-drop-target'));
    node.addEventListener('drop', (event) => {
      const target = event.target.closest('[data-pad-stack], [data-pad]');
      if (!PADV.drag || !target) return;
      event.preventDefault();
      const rect = target.getBoundingClientRect();
      const after = node.id === 'pad-stack-pop' ? event.clientY >= rect.top + rect.height / 2 : event.clientX >= rect.left + rect.width / 2;
      const stack = PADV.stack?.dataset.padStack;
      movePadCard(PADV.drag, target.dataset.pad || (target.dataset.padStack ? 'stack:' + target.dataset.padStack : 'new'), after);
      PADV.drag = null;
      const reopened = stack && Array.from($('pads').querySelectorAll('[data-pad-stack]')).find((button) => button.dataset.padStack === stack);
      if (reopened) showPadStack(reopened);
    });
    node.addEventListener('contextmenu', (event) => {
      const card = event.target.closest('[data-pad], [data-pad-stack]');
      if (!card || card.dataset.padStack === '') return;
      event.preventDefault();
      const id = card.dataset.pad, stackId = card.dataset.padStack;
      const arrangement = padArrangement();
      const siblings = Array.from(card.parentElement.querySelectorAll('[data-pad]'));
      const index = siblings.indexOf(card);
      const group = id && arrangement.stacks.find((stack) => stack.ids.includes(id));
      const menu = $('pad-list-menu');
      const action = (key, label, other = '') => '<button type="button" data-command="' + key + '" data-to="' + esc(other) + '">' + esc(label) + '</button>';
      menu.innerHTML = id ? (ownNotebook(id) ? action('style', 'Оформление блокнота') : '') +
        action('new', 'Создать стопку') +
        arrangement.stacks.filter((stack) => stack.id !== group?.id).map((stack) => action('pile', 'В стопку «' + stack.title + '»', stack.id)).join('') +
        (group ? action('remove', 'Вынуть из стопки') : '') +
        (index > 0 ? action('before', 'Переместить раньше', siblings[index - 1].dataset.pad) : '') +
        (index >= 0 && index + 1 < siblings.length ? action('after', 'Переместить позже', siblings[index + 1].dataset.pad) : '') +
        action('archive', 'В архив') + action('delete', 'Удалить блокнот') :
        action('rename', 'Переименовать стопку') + action('unpile', 'Разобрать стопку');
      menu.hidden = false;
      const rect = card.getBoundingClientRect();
      menu.style.left = Math.max(8, Math.min(event.clientX || rect.left, innerWidth - menu.offsetWidth - 8)) + 'px';
      menu.style.top = Math.max(8, Math.min(event.clientY || rect.top, innerHeight - menu.offsetHeight - 8)) + 'px';
      menu.querySelector('button').focus({ preventScroll: true });
      menu.onclick = (click) => {
        const command = click.target.closest('[data-command]');
        if (!command) return;
        menu.hidden = true;
        if (command.dataset.command === 'style') { editOwnNotebook(id); return; }
        if (command.dataset.command === 'archive') { archiveItem('pad', id); return; }
        if (command.dataset.command === 'delete') { card.focus(); confirmPadDeletion(id); return; }
        if (command.dataset.command === 'rename') { openStackNameDialog(stackId); return; }
        if (['before', 'after'].includes(command.dataset.command)) { movePadCard(id, command.dataset.to, command.dataset.command === 'after'); return; }
        if (command.dataset.command === 'new') { movePadCard(id, 'new'); return; }
        if (command.dataset.command === 'pile') { movePadCard(id, 'stack:' + command.dataset.to); return; }
        const next = padArrangement();
        if (command.dataset.command === 'unpile') next.stacks = next.stacks.filter((stack) => stack.id !== stackId);
        else if (group) {
          const current = next.stacks.find((stack) => stack.id === group.id);
          if (current) current.ids = current.ids.filter((value) => value !== id);
          next.stacks = next.stacks.filter((stack) => stack.ids.length);
        }
        LS.set('padArrangement', next);
        renderPads();
      };
    });
  }
  document.addEventListener('pointerdown', (event) => {
    if ($('pad-delete-dialog').open) return;
    if (!event.target.closest('#pad-list-menu')) $('pad-list-menu').hidden = true;
    if (event.button === 0 && !event.target.closest('#pad-stack-pop, #pad-list-menu, [data-pad-stack]')) closePadStack();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || sharePreview.open || rememberDialog.open || $('pad-delete-dialog').open) return;
    if (!$('pad-list-menu').hidden) { event.stopImmediatePropagation(); $('pad-list-menu').hidden = true; }
    else if (!$('pad-stack-pop').hidden) { event.stopImmediatePropagation(); const stack = PADV.stack; closePadStack(); stack?.focus(); }
    else if (reader.hidden && NB.view === 'pads' && PADV.fullStack && !PADV.open) { event.stopImmediatePropagation(); exitExpandedStack(); }
  }, true);
  $('lib-main').addEventListener('scroll', () => { PADV.spread?.stop(); placePadStack(); }, { passive: true });
  window.addEventListener('resize', placePadStack);
  window.visualViewport?.addEventListener('resize', placePadStack);
  document.documentElement.style.setProperty('--pad-stack-cover', 'url("' + notebookCoverSrc + '")');

  // запуск
  buildSettings();
  applyFocus();
  if (native) {
    native.onOpenFile((p) => openPath(p));
    if (native.onOpenUrl) native.onOpenUrl((u) => openLink(u));
  }
  (async () => {
    await loadLibrary();
    if (native) {
      const f = await native.initialFile(); if (f) openPath(f);
      const u = native.initialUrl && await native.initialUrl(); if (u) openLink(u);
    }
  })();

  // для отладки и автотестов
  // кнопка, нажатая мышью, не держит фокус: иначе после первой же клавиши (стрелки, T, B)
  // Chromium зажигает на ней кольцо :focus-visible, а во время чтения ничего не должно светиться
  document.addEventListener('click', (ev) => {
    if (!ev.detail) return; // Enter/пробел с клавиатуры — фокус остаётся, кольцо нужно
    const b = ev.target.closest && ev.target.closest('button');
    if (b) setTimeout(() => { if (document.activeElement === b) b.blur(); }); // после обработчиков, даже если они остановили всплытие
  }, true);
  window.__polka = { R, L, S, openEntry, next, prev, goTo, scan, relayout, changeSetting, openLink: (u) => openLink(u), meaning: (t) => showMeaning(t, [{ left: 500, right: 600, top: 300, bottom: 320 }]) };
})();
