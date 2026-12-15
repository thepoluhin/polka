const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

// node test/reader-memory.js [index.html ...]
// Сравниваем удерживаемую память JS после сборки мусора. Размер зависит от Chromium,
// поэтому проверяем состояние книги и списка, а не фиксированный порог в мегабайтах.
async function measure(browser, file) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    const paragraph = '<p>На опушке леса стоял дом. В доме жила большая семья. Несколько лет назад они приехали сюда из города.</p>';
    const chapters = Array.from({ length: 100 }, (_, i) =>
      '<section><title><p>Раздел ' + i + '</p></title>' + paragraph.repeat(210) + '</section>');
    const bytes = new TextEncoder().encode('<FictionBook><description><title-info><book-title>Проба</book-title></title-info></description><body>'
      + chapters.join('') + '</body></FictionBook>');
    window.shelf = {
      pickFolder: async () => '/books',
      scan: async () => [{ name: 'test.fb2', path: '/books/test.fb2', size: bytes.length, mtime: 1 }],
      read: async () => bytes, initialFile: async () => null, onOpenFile() {}, setTheme() {},
    };
  });
  await page.goto(pathToFileURL(file).href);
  await page.click('#btn-folder-empty');
  await page.waitForFunction(() => window.__polka.L.entries.length && !window.__polka.L.scanning);
  await page.evaluate(() => window.__polka.openEntry(window.__polka.L.entries[0]));
  await page.waitForFunction(() => !!window.__polka.R.snipText?.book);
  const cdp = await page.context().newCDPSession(page);
  async function sample(stage) {
    await cdp.send('HeapProfiler.collectGarbage');
    const { usedSize } = await cdp.send('Runtime.getHeapUsage');
    const state = await page.evaluate(() => {
      const { R } = window.__polka;
      return {
        bookLength: R.book?.totalLen || 0, cachedLength: R.snipText?.book?.totalLen || 0,
        matches: R.searchRes?.length || 0, rows: document.querySelectorAll('.sr-item').length,
      };
    });
    console.log(file, stage, usedSize, state);
    return state;
  }
  await sample('open');
  await page.evaluate(() => {
    const input = document.getElementById('book-search');
    input.value = 'лес';
    input.dispatchEvent(new Event('input'));
  });
  await page.waitForFunction(() => window.__polka.R.searchRes?.length === 5000);
  assert.equal((await sample('search')).rows, 500);
  await page.evaluate(() => document.getElementById('btn-back').click());
  await page.waitForTimeout(800);
  const closed = await sample('closed');
  // Проверяем переход за пределы 500 показанных строк.
  await page.evaluate(() => window.__polka.openEntry(window.__polka.L.entries[0]));
  await page.evaluate(() => {
    const input = document.getElementById('book-search');
    input.value = 'лес';
    input.dispatchEvent(new Event('input'));
  });
  await page.waitForFunction(() => window.__polka.R.searchRes?.length === 5000);
  await page.evaluate(() => { window.__polka.R.searchIdx = 499; });
  await page.keyboard.press('F3');
  await page.waitForFunction(() => {
    const { R } = window.__polka;
    return R.searchIdx === 500 && R.ch === R.searchRes[500].ch && !R.rendering && CSS.highlights.has('search');
  });
  assert.equal(await page.evaluate(() => [...CSS.highlights.get('search')][0].toString().replace(/\u00ad/g, '')), 'лес');
  await page.close();
  assert.deepEqual(errors, []);
  return closed;
}

(async () => {
  const browser = await chromium.launch();
  try {
    const files = process.argv.slice(2);
    if (!files.length) files.push(path.resolve(__dirname, '../dist/app/index.html'));
    let closed;
    for (const file of files) closed = await measure(browser, file);
    assert.deepEqual(closed, { bookLength: 0, cachedLength: 0, matches: 0, rows: 0 });
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
