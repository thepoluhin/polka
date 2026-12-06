// Кадры встроенного путеводителя: npm run build; node test/guide-shots.js [папка вывода]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '..');
const output = path.resolve(process.argv[2] || path.join(root, 'src/guide/img'));
const app = pathToFileURL(path.join(root, 'dist/app/index.html')).href;
const books = new Map();
const day = 24 * 60 * 60 * 1000;

const media = path.resolve(process.argv[3] || path.join(root, 'dist/release-media'));
const sources = [
  { key: 'chekhov', first: 'Антон', last: 'Чехов', title: 'Дама с собачкой', year: 1899, art: '436536', paper: '#f0dfc6', ink: '#403127', blurb: 'Знакомство на ялтинской набережной неожиданно меняет жизни двух людей.', opening: 'Говорили, что на набережной' },
  { key: 'pushkin', first: 'Александр', last: 'Пушкин', title: 'Пиковая дама', year: 1834, art: '437997', paper: '#e5d2d4', ink: '#542f3b', blurb: 'Молодой инженер пытается узнать тайну трёх выигрышных карт.', opening: 'Однажды играли в карты' },
  { key: 'gogol', first: 'Николай', last: 'Гоголь', title: 'Ночь перед Рождеством', year: 1832, art: '436535', paper: '#d8e1cf', ink: '#314238', blurb: 'В рождественскую ночь кузнец Вакула отправляется за царскими черевичками.', opening: 'Последний день перед Рождеством' },
];
const xml = text => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
let paragraphs;

async function prepareBooks(browser) {
  const page = await browser.newPage();
  try {
    for (const book of sources) {
      const html = fs.readFileSync(path.join(media, book.key + '.html'), 'utf8');
      const art = fs.readFileSync(path.join(media, book.art + '.jpg')).toString('base64');
      const { sections, cover } = await page.evaluate(async ({ html, art, book }) => {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const source = doc.querySelector('.mw-parser-output');
        source.querySelectorAll('sup, .ws-noexport, .reference').forEach(el => el.remove());
        const sections = [];
        let started = false;
        for (const el of source.querySelectorAll('h2, p')) {
          const text = el.textContent.replace(/\s+/g, ' ').trim();
          if (el.tagName === 'H2' && /^(I|II|III|IV)$/.test(text)) {
            if (started) sections.push([]);
            continue;
          }
          if (started && el.tagName === 'H2') break;
          if (!started && text.startsWith(book.opening)) {
            started = true;
            sections.push([]);
          }
          if (started && text && el.tagName === 'P') sections.at(-1).push(text);
        }
        if (sections.length === 1) {
          const selected = sections[0].slice(0, 24);
          sections.splice(0, 1, selected.slice(0, 8), selected.slice(8, 16), selected.slice(16));
        }
        const image = new Image();
        image.src = 'data:image/jpeg;base64,' + art;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = 400;
        canvas.height = 600;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = book.paper;
        ctx.fillRect(0, 0, 400, 600);
        const scale = Math.max(352 / image.width, 315 / image.height);
        ctx.save();
        ctx.beginPath();
        ctx.rect(24, 140, 352, 315);
        ctx.clip();
        ctx.drawImage(image, 200 - image.width * scale / 2, 297 - image.height * scale / 2, image.width * scale, image.height * scale);
        ctx.restore();
        ctx.strokeStyle = book.ink;
        ctx.globalAlpha = .48;
        ctx.strokeRect(16.5, 16.5, 367, 567);
        ctx.globalAlpha = 1;
        ctx.fillStyle = book.ink;
        ctx.textAlign = 'center';
        ctx.font = '19px Georgia';
        ctx.fillText((book.first + ' ' + book.last).toUpperCase(), 200, 71);
        ctx.font = 'bold 32px Georgia';
        const lines = book.title === 'Ночь перед Рождеством' ? ['Ночь перед', 'Рождеством'] : [book.title];
        lines.forEach((line, i) => ctx.fillText(line, 200, 503 + 35 * i));
        return { sections: sections.filter(section => section.length), cover: canvas.toDataURL('image/jpeg', .91).split(',')[1] };
      }, { html, art, book });
      assert.ok(sections[0]?.length >= 3, book.title);
      if (book.key === 'chekhov') paragraphs = sections[0];
      const fb2 = '<FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0" xmlns:l="http://www.w3.org/1999/xlink">' +
        '<description><title-info><author><first-name>' + book.first + '</first-name><last-name>' + book.last + '</last-name></author>' +
        '<book-title>' + xml(book.title) + '</book-title><annotation><p>' + xml(book.blurb) + '</p></annotation>' +
        '<coverpage><image l:href="#cover.jpg"/></coverpage><lang>ru</lang></title-info><publish-info><year>' + book.year + '</year></publish-info></description><body>' +
        sections.map((section, i) => '<section><title><p>' + ['I', 'II', 'III', 'IV'][i] + '</p></title>' +
          section.map(p => '<p>' + xml(p) + '</p>').join('') + '</section>').join('') +
        '</body><binary id="cover.jpg" content-type="image/jpeg">' + cover + '</binary></FictionBook>';
      books.set('/demo/' + book.last + ' — ' + book.title + '.fb2', Buffer.from(fb2));
    }
  } finally {
    await page.close();
  }
}

async function setup(page) {
  await page.exposeFunction('guideDemoScan', () => [...books].map(([filename, bytes]) => ({
    path: filename, name: path.basename(filename), size: bytes.length, mtime: 1,
  })));
  await page.exposeFunction('guideDemoRead', (name) => books.get(name).toString('base64'));
  await page.addInitScript(() => {
    localStorage.setItem('polka.folder', JSON.stringify('/demo'));
    localStorage.setItem('polka.helpHinted', 'true');
    window.shelf = {
      scan: () => window.guideDemoScan(),
      read: async (name) => Uint8Array.from(atob(await window.guideDemoRead(name)), (c) => c.charCodeAt(0)),
      initialFile: async () => null, initialUrl: async () => null, onOpenFile() {}, onOpenUrl() {},
      setTheme() {}, diaryDir: async () => ({ dir: null }), padClipboardWrite: async ({ image }) => image?.length > 24, saveQuotePng: async ({ bytes }) => bytes?.length > 24,
    };
  });
  await page.goto(app);
  await ready(page);
  await page.evaluate(({ paragraphs, day }) => {
    const { L, S } = window.__polka;
    const house = L.entries.find(e => e.name.includes('Чехов')).id;
    const letters = L.entries.find(e => e.name.includes('Пушкин')).id;
    const lighthouse = L.entries.find(e => e.name.includes('Гоголь')).id;
    const now = Date.now();
    const quotes = {
      [house]: [
        { id: 'window', ch: 1, off: 0, len: paragraphs[0].length, text: paragraphs[0], pct: .06, tags: ['начало'], note: 'Как несколько деталей сразу задают место и настроение.', t: now - 9 * day },
        { id: 'letter', ch: 1, off: paragraphs[0].length + 1, len: paragraphs[1].length, text: paragraphs[1], pct: .12, tags: ['перечитать'], t: now - 5 * day },
        { id: 'silence', ch: 1, off: paragraphs[0].length + paragraphs[1].length + 2, len: paragraphs[2].length, text: paragraphs[2], pct: .36, tags: ['тишина'], note: 'Сравнить с последней главой.', t: now - 3 * day },
      ],
    };
    const date = new Date();
    localStorage.setItem('polka.remember', JSON.stringify({
      day: [date.getFullYear(), date.getMonth() + 1, date.getDate()].join('-'),
      keys: [house + '#window', house + '#letter'],
    }));
    localStorage.setItem('polka.settings', JSON.stringify({ ...S, theme: 'night', sound: 'off', cols: 'auto', focus: 'off', flip: 'curl' }));
    localStorage.setItem('polka.quotes', JSON.stringify(quotes));
    localStorage.setItem('polka.progress', JSON.stringify({
      [house]: { ch: 1, off: 480, pct: .14, t: now, chap: 'I', snip: paragraphs[1] },
      [letters]: { ch: 1, off: 65, pct: .08, t: now - day, chap: 'I', snip: 'Однажды играли в карты у конногвардейца Нарумова.' },
    }));
    localStorage.setItem('polka.shelves', JSON.stringify([{ id: 'evening', name: 'На вечер', books: [house, lighthouse] }]));
    localStorage.setItem('polka.bookNotes', JSON.stringify({ [house]: { body: 'За лёгким началом о случайном знакомстве скрывается история о второй жизни, о которой никому нельзя рассказывать.', t: now } }));
    localStorage.setItem('polka.pads', JSON.stringify({
      [house]: { pages: [
        'Ялта\n\nГуров замечает незнакомку на набережной. О ней сначала говорит весь город, а имени ещё никто не знает.',
        'Два города\n\nСравнить ялтинские сцены с возвращением Гурова в Москву.',
        'Что перечитать\n\nНабережная и финальный разговор.',
      ], t: now, title: 'Дама с собачкой', author: 'Антон Чехов' },
      [letters]: { pages: ['Сравнить карточный анекдот из первой главы с финалом.'], t: now - day, title: 'Пиковая дама', author: 'Александр Пушкин' },
    }));
    localStorage.setItem('polka.padOptions', JSON.stringify({
      [house]: { paper: 'sand', font: 'hand', ink: 'burgundy', rule: 'lines', navigation: 'pages', numbers: true, size: 16 },
      [letters]: { paper: 'sage', rule: 'dots' },
    }));
  }, { paragraphs, day });
  await page.reload();
  await ready(page);

}

function ready(page) {
  return page.waitForFunction(() => {
    const library = window.__polka?.L;
    return library && !library.scanning && library.entries.length === 3 && library.entries.every(e => library.metas[e.id]);
  });
}

async function openChekhov(page, settings = {}) {
  await page.evaluate(async (settings) => {
    const polka = window.__polka;
    for (const [key, value] of Object.entries(settings)) await polka.changeSetting(key, value);
    const river = polka.L.entries.find(e => e.name.includes('Чехов'));
    if (!polka.R.book || polka.R.entry?.id !== river.id) await polka.openEntry(river);
    await polka.goTo(1, { page: 0 });
  }, settings);
  await page.locator('#flow p').first().waitFor();
}

async function selectExcerpt(page) {
  await page.evaluate(() => {
    const p = document.querySelectorAll('#flow section > p')[2];
    const range = document.createRange();
    range.selectNodeContents(p);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    p.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
  });
  await page.locator('#sel-bar').waitFor();
}

async function insertIllustration(page) {
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#e8dabd';
    ctx.fillRect(0, 0, 320, 180);
    ctx.lineWidth = 20;
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#7a9b9c';
    ctx.beginPath(); ctx.moveTo(-20, 152); ctx.bezierCurveTo(74, 160, 122, 51, 202, 67); ctx.quadraticCurveTo(260, 96, 344, 30); ctx.stroke();
    ctx.strokeStyle = '#927f62';
    ctx.lineWidth = 2;
    ctx.strokeRect(146, 128, 30, 26);
    ctx.beginPath(); ctx.moveTo(139, 130); ctx.lineTo(160, 113); ctx.lineTo(182, 130); ctx.stroke();
    ctx.font = '17px Georgia';
    ctx.fillStyle = '#514939';
    ctx.fillText('Павильон', 190, 149);
    ctx.fillText('Море', 227, 74);
    const editor = window.__pad.editor();
    editor.ta.setSelectionRange(editor.ta.value.length, editor.ta.value.length);
    await editor.insertImage(await new Promise(resolve => canvas.toBlob(resolve)), editor.ta);
  });
  await page.waitForFunction(() => document.querySelector('#pad-sheet .pad-image img')?.naturalWidth === 320);
}

async function main() {
  fs.mkdirSync(output, { recursive: true });
  const browser = await chromium.launch();
  try {
    await prepareBooks(browser);
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const shot = async (name) => {
      await page.evaluate(() => document.fonts.ready);
      if (name.startsWith('share-')) await page.waitForFunction(() => document.getElementById('share-preview-png').naturalWidth > 0);
      await page.screenshot({ path: path.join(output, name + '.jpg'), type: 'jpeg', quality: 90, animations: 'disabled', caret: 'hide' });
      console.log(name);
    };

    await setup(page);
    await page.evaluate(() => {
      window.shelf.saveQuotePng = async ({ bytes }) => {
        window.guideQuotePng = Array.from(bytes);
        return true;
      };
    });
    await page.locator('.sh-tab[data-shelf="reading"]').click();
    await page.locator('.rm-card').nth(1).waitFor();
    await page.mouse.move(4, 4);
    await shot('01b-opisanie');
    await page.locator('#lib-tabs [data-view="notebook"]').click();
    await page.locator('.nb-card').nth(2).waitFor();
    await shot('07-zapisnaya-knizhka');
    await page.locator('#lib-tabs [data-view="pads"]').click();
    await page.locator('.padc').nth(1).waitFor();
    await shot('12c-katalog-bloknotov');

    await openChekhov(page, { theme: 'sepia', cols: '2' });
    await page.keyboard.press('KeyT');
    await page.locator('#drawer-tabs [data-tab="impression"]').click();
    await page.locator('#n-list .bn-card').nth(1).waitFor();
    await shot('02b-o-knige');
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.__pad.open());
    await page.mouse.move(850, 16);
    await page.locator('#btn-settings').click();
    await page.locator('#set-tabs [data-tab="read"]').click();
    await shot('08b-aa-chtenie');
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.__pad.close());

    await openChekhov(page, { theme: 'dusk', focus: 'sent' });
    await page.keyboard.press('ArrowDown');
    await shot('06-fokus-predlozhenie');
    await openChekhov(page, { theme: 'sepia', focus: 'off', cols: '1' });
    await shot('reader');
    await selectExcerpt(page);
    await shot('05-vydelenie');
    await page.locator('#sel-bar [data-act="quote"]').click();
    await page.locator('#quote-pop').waitFor();
    await page.locator('#qp-addthought').click();
    await page.locator('#qp-body').fill('Из нескольких наблюдений вырастает портрет героя.');
    await shot('05-citata');
    await page.locator('#qp-export').click();
    await shot('share-quote');
    await page.locator('#share-preview-save').click();
    await page.waitForFunction(() => window.guideQuotePng?.length > 24 && !document.getElementById('qp-export').disabled);
    await page.locator('#share-preview-close').click();
    assert.equal(await page.locator('#qp-notice').textContent(), '');
    const quotePng = Buffer.from(await page.evaluate(() => window.guideQuotePng));
    const cardPreview = await browser.newPage({ viewport: page.viewportSize(), deviceScaleFactor: 1 });
    await cardPreview.setContent('<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#e9e3d7}img{height:720px;max-width:100%;object-fit:contain;box-shadow:0 12px 36px #43352144}</style><img alt="Карточка с цитатой" src="data:image/png;base64,' + quotePng.toString('base64') + '">');
    await cardPreview.locator('img').evaluate((img) => img.decode());
    await cardPreview.screenshot({ path: path.join(output, '05-delyatsya.jpg'), type: 'jpeg', quality: 90 });
    await cardPreview.close();
    await page.locator('#qp-close').click();

    await openChekhov(page, { theme: 'night', cols: 'auto' });
    await page.evaluate(() => window.__pad.open());
    const previousSheet = page.locator('#pad-sheet .pf-prev');
    for (let pageIndex = 0; pageIndex < 2 && await previousSheet.isEnabled(); pageIndex++) await previousSheet.click();
    await insertIllustration(page);
    await shot('12-bloknot');
    await page.mouse.move(840, 14);
    await page.locator('#btn-settings').click();
    await page.locator('#set-tabs [data-tab="pad"]').click();
    await page.getByText('Оставлять блокнот открытым', { exact: true }).click();
    await page.getByRole('button', { name: 'Тёмно-синий сланец', exact: true }).click();
    await page.getByRole('button', { name: 'Светло-голубые', exact: true }).click();
    await shot('12b-aa-bloknot');
    await page.getByRole('button', { name: 'Песочный', exact: true }).click();
    await page.getByRole('button', { name: 'Бордовые', exact: true }).click();
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.__pad.close());
    await page.mouse.move(34, 18);
    await page.locator('#btn-back').click();
    await page.locator('#lib-tabs [data-view="pads"]').click();
    await page.getByRole('button', { name: /Дама с собачкой/ }).click();
    await page.waitForFunction(() => document.querySelector('.pad-cover-leaf img')?.naturalWidth > 0);
    await shot('12d-razvorot-bloknota');
    await page.getByRole('button', { name: 'Поделиться', exact: true }).click();
    await shot('share-notebook');
    await page.locator('#share-preview-close').click();

    await openChekhov(page, { theme: 'sepia', cols: '1', flip: 'off' });
    await page.waitForFunction(() => !window.__polka.R.rendering && window.__polka.R.geo?.cols === 1);
    await page.evaluate(async () => {
      const polka = window.__polka;
      const { R } = polka;
      await polka.goTo(R.book.chapters.length - 1, 'last');
      for (let index = 0, limit = R.pages + 1; index < limit && !R.endShown; index++) await polka.next();
    });
    await page.locator('#book-end').waitFor();
    await page.locator('#be-ta').fill('За лёгким началом о случайном знакомстве скрывается история о второй жизни, о которой никому нельзя рассказывать.');
    await page.locator('#be-rating button').nth(4).click();
    await shot('09-kniga-prochitana');
    await page.locator('#book-end').getByRole('button', { name: 'Поделиться' }).click();
    await shot('share-impression');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
