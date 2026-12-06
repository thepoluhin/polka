const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

const note = '/diary/Книги/Дом у реки.md';
const initialPad = 'Старая запись из дневника';
const updatedPad = 'Новая запись в Полке';
const quoteId = 'qpersistence';

async function run() {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    const fixture = fs.readFileSync(path.join(__dirname, '../testbooks/Северова - Дом у реки.fb2'));
    const notes = new Map();
    let denyWrite = false;
    let failedWrites = 0;
    let holdRead;
    await page.exposeFunction('readDiaryNote', (file, id) => {
      if (!notes.has(note)) {
        const link = 'polka://open?book=' + encodeURIComponent(id);
        notes.set(note, '---\npolka: "' + link + '"\nоценка: 2\n---\n\n# Дом у реки\n\n' +
          '## Блокнот\n\n<!-- polka:rich-1 -->\n' + initialPad + '\n<!-- polka:rich-end -->\n\n<!-- polka:pad-end -->\n\n' +
          '> [!quote] Глава · 10%\n> Первая цитата\n>\n' +
          '> 05.12.2026 · [открыть в Полке](' + link + '&ch=1&off=32&len=14&q=' + quoteId + ')\n');
      }
      const snapshot = notes.get(file) ?? null;
      if (holdRead && file === note && --holdRead.before === 0) {
        const { acquired, released } = holdRead;
        holdRead = null;
        acquired();
        return released.then(() => snapshot);
      }
      return snapshot;
    });
    await page.exposeFunction('writeDiaryNote', (file, value) => {
      if (file === note && denyWrite) { failedWrites++; throw new Error('EACCES'); }
      notes.set(file, value);
      return true;
    });
    await page.exposeFunction('createDiaryNote', (file, value) => {
      if (!notes.has(file)) notes.set(file, value);
      return file;
    });
    await page.addInitScript(({ size, base64 }) => {
      localStorage.setItem('polka.folder', JSON.stringify('/books'));
      const resolve = ({ dir, sub, name }) => [dir, ...sub, name + '.md'].join('/');
      window.shelf = {
        onOpenFile() {}, setTheme() {}, initialFile: async () => null,
        scan: async () => [{ path: '/books/book.fb2', name: 'book.fb2', size, mtime: 1 }],
        read: async () => Uint8Array.from(atob(base64), (character) => character.charCodeAt(0)),
        diaryDir: async () => ({ dir: '/diary' }),
        noteResolve: async (options) => resolve(options),
        noteCreate: (options) => window.createDiaryNote(resolve(options), options.content),
        noteRead: (file) => window.readDiaryNote(file, window.__polka.R.id),
        noteWrite: (file, value) => window.writeDiaryNote(file, value),
      };
    }, { size: fixture.length, base64: fixture.toString('base64') });

    const app = process.env.POLKA_PERSISTENCE_INDEX || path.resolve(__dirname, '../dist/app/index.html');
    const open = async () => {
      await page.goto(pathToFileURL(app).href);
      await page.waitForFunction(() => window.__polka?.L.entries.length === 1 && !window.__polka.L.scanning);
      return page.evaluate(async () => {
        await window.__polka.openEntry(window.__polka.L.entries[0]);
        return window.__polka.R.id;
      });
    };
    const bookId = await open();
    const storedPad = () => page.evaluate((id) => JSON.parse(localStorage.getItem('polka.pads') || '{}')[id], bookId);
    const waitForPad = (value) => page.waitForFunction(({ bookId, value }) => {
      return JSON.parse(localStorage.getItem('polka.pads') || '{}')[bookId]?.pages?.some((page) => page.includes(value));
    }, { bookId, value });
    const localQuote = () => page.evaluate(({ bookId, quoteId }) => {
      return (JSON.parse(localStorage.getItem('polka.quotes') || '{}')[bookId] || []).some((item) => item.id === quoteId);
    }, { bookId, quoteId });

    await waitForPad(initialPad);
    assert.equal((await storedPad()).format, 2, 'The diary restores the authored rich notebook');
    denyWrite = true;
    await page.evaluate(() => window.__pad.open());
    await page.locator('#pad-sheet .nr-field[contenteditable=true]').first().fill(updatedPad);
    await page.evaluate(() => window.__pad.close());
    await waitForPad(updatedPad);
    await page.waitForFunction(() => Boolean(document.querySelector('#pad').hidden));
    assert.match(notes.get(note), new RegExp(initialPad), 'The mocked filesystem still contains the old version');

    // Reopen with the disk still unavailable. The failed write must have left a durable revision.
    assert.equal(await open(), bookId);
    await page.waitForFunction(() => window.__polka.R.book && !window.__polka.R.rendering);
    await page.evaluate(() => window.__syncBook());
    assert.equal((await storedPad())?.pages.join('\n'), updatedPad);
    assert.ok(failedWrites > 0);

    // Restore write access and reopen. The pending copy must become the diary version before it can be read back.
    denyWrite = false;
    assert.equal(await open(), bookId);
    for (let attempt = 0; attempt < 30 && !notes.get(note).includes(updatedPad); attempt++) {
      await page.waitForTimeout(50);
    }
    assert.match(notes.get(note), new RegExp(updatedPad));
    await waitForPad(updatedPad);

    await page.keyboard.press('KeyT');
    await page.locator('#drawer-tabs [data-tab="quotes"]').click();
    const deleteQuote = page.locator('#q-list [data-qdel="' + quoteId + '"]');
    await deleteQuote.click();
    assert.equal(await localQuote(), false);
    await page.evaluate(() => window.__syncBook());
    assert.match(notes.get(note), new RegExp(quoteId), 'A diary sync must respect the undo grace period');
    assert.equal(await localQuote(), false, 'A diary sync must not immediately resurrect the deleted quote');
    await page.locator('#toast .toast-act').click();
    await page.evaluate(() => window.__syncBook());
    assert.equal(await localQuote(), true);
    assert.match(notes.get(note), new RegExp(quoteId), 'The restored quote remains present in the diary');

    denyWrite = true;
    const failuresBeforeDelete = failedWrites;
    await deleteQuote.click();
    for (let attempt = 0; attempt < 75 && failedWrites === failuresBeforeDelete; attempt++) {
      await page.waitForTimeout(100);
    }
    assert.ok(failedWrites > failuresBeforeDelete, 'The delete failed after the grace period');
    await page.evaluate(() => window.__syncBook());
    assert.equal(await localQuote(), false, 'A failed delete must not resurrect the quote');
    assert.match(notes.get(note), new RegExp(quoteId));
    denyWrite = false;
    await page.evaluate(() => window.__syncBook());
    assert.doesNotMatch(notes.get(note), new RegExp(quoteId), 'The persisted delete is retried');

    await page.locator('#drawer-tabs [data-tab="impression"]').click();
    await page.evaluate(() => window.__syncBook());
    let releaseRead;
    const released = new Promise((resolve) => { releaseRead = resolve; });
    const acquired = new Promise((resolve) => { holdRead = { before: 2, acquired: resolve, released }; });
    const staleSync = page.evaluate(() => window.__syncBook());
    try {
      await Promise.race([acquired, staleSync.then(() => { throw new Error('The diary snapshot was not intercepted'); })]);
      await page.locator('#bn-rating [data-score="5"]').click();
      await page.waitForFunction((id) => {
        const rating = JSON.parse(localStorage.getItem('polka.bookRatings') || '{}')[id];
        return rating?.score === 5 && rating.pending === false;
      }, bookId);
      assert.match(notes.get(note), /оценка: 5/);
    } finally { releaseRead(); }
    await staleSync;
    assert.equal(await page.locator('#bn-rating').getAttribute('data-rating'), '5');
    assert.equal(await page.evaluate((id) => JSON.parse(localStorage.getItem('polka.bookRatings'))[id].score, bookId), 5,
      'An older diary read must not revert a newly persisted rating');

    denyWrite = true;
    await page.evaluate(() => window.__pad.open());
    await page.locator('#pad-sheet .nr-field[contenteditable=true]').first().fill('');
    await page.evaluate(() => window.__pad.close());
    assert.equal((await storedPad()).deleted, true);
    assert.match(notes.get(note), new RegExp(updatedPad));
    assert.equal(await open(), bookId);
    await page.evaluate(() => window.__pad.open());
    assert.equal(await page.locator('#pad-sheet textarea[aria-label="Блокнот"]').inputValue(), '', 'Pending deletion does not return as a live notebook');
    await page.evaluate(() => window.__pad.close());
    assert.equal((await storedPad()).deleted, true);

    denyWrite = false;
    assert.equal(await open(), bookId);
    await page.waitForFunction((id) => !JSON.parse(localStorage.getItem('polka.pads') || '{}')[id], bookId);
    assert.doesNotMatch(notes.get(note), /## Блокнот/);
  } finally {
    await browser.close();
  }
}

run().then(() => console.log('Diary persistence regressions passed')).catch((error) => { console.error(error); process.exitCode = 1; });
