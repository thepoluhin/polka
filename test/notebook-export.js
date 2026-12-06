const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

const bookTitle = 'Дом у реки';
const notebookTitle = 'Мысли вслух';
const paragraph = 'Иногда полезно вернуться к книге через неделю и перечитать свои заметки. Тогда видно, какие сцены остались в памяти, а какие пришлось записать.';
const paragraphs = [
  paragraph,
  'В первой главе герой всё время прислушивается к тому, что происходит за окном. Во второй он уже смотрит на улицу.',
  'Выписать фразу про вечерний свет. В ней хорошо слышно, как автор меняет темп. После коротких предложений хочется остановиться и посмотреть на комнату.',
];

async function exportSpread(page, preview) {
  await page.evaluate(() => { window.savedNotebook = window.copiedNotebook = null; });
  await page.getByRole('button', { name: 'Поделиться', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Разворот блокнота' });
  await dialog.locator('img').evaluate((image) => image.decode());
  const beforeSave = await dialog.boundingBox();
  assert.deepEqual(await page.evaluate(() => [window.savedNotebook, window.copiedNotebook]), [null, null]);
  await dialog.getByRole('button', { name: 'Сохранить' }).click();
  await page.waitForFunction(() => window.savedNotebook);
  await dialog.getByText('Изображение сохранено').waitFor();
  assert.deepEqual(await dialog.boundingBox(), beforeSave);
  assert.equal(await page.evaluate(() => window.copiedNotebook), null);
  await dialog.getByRole('button', { name: 'Скопировать' }).click();
  await page.waitForFunction(() => window.savedNotebook && window.copiedNotebook);
  const png = await page.evaluate(async (preview) => {
    const { name, bytes } = window.savedNotebook;
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0);
    const spread = document.querySelector('.pad-spread');
    const rect = spread.getBoundingClientRect();
    const scale = 1166 / rect.width;
    const sheet = spread.children[1];
    const body = sheet.querySelector('.nr-body').getBoundingClientRect();
    const sample = (x, y) => ctx.getImageData(x, y, 1, 1).data.slice(0, 3).join(',');
    const left = 118 + Math.ceil((body.left - rect.left) * scale);
    const spreadTop = 176;
    const top = spreadTop + Math.ceil((body.top - rect.top) * scale);
    const ink = ctx.getImageData(left, top, 380, 26).data;
    const bottomQuarter = spreadTop + Math.round((body.bottom - rect.top) * scale) - 54;
    const rule = ctx.getImageData(left + 30, bottomQuarter, 200, 45).data;
    const ring = spread.querySelector('.pad-spread-binding i').getBoundingClientRect();
    const ringY = spreadTop + Math.round((ring.top - rect.top) * scale);
    const binding = ctx.getImageData(681, ringY, 40, 24).data;
    const captionTop = spreadTop + Math.round(rect.height * scale) + 48;
    const caption = ctx.getImageData(107, captionTop, 360, 48).data;
    const data = preview && canvas.toDataURL().split(',')[1];
    return {
      name, width: bitmap.width, height: bitmap.height, spreadHeight: rect.height * scale,
      ink: Array.from(ink).join(','), rule: Array.from(rule).join(','),
      paper: sample(1200, 233), cover: sample(114, 270),
      mat: sample(4, 4), sheet: sample(76, 80), upperRight: sample(1340, 60), shadow: sample(43, 100),
      binding: binding.some((value, i) => i % 4 !== 3 && value < 105),
      caption: caption.some((value, i) => i % 4 === 0 && value < 145),
      firstLeaf: sample(367, 230),
      sameBytes: bytes.length === window.copiedNotebook.length && bytes.every((byte, i) => byte === window.copiedNotebook[i]), data,
    };
  }, Boolean(process.env.POLKA_EXPORT_PREVIEWS && preview));
  if (png.data) fs.writeFileSync(path.join(process.env.POLKA_EXPORT_PREVIEWS, preview + '.png'), Buffer.from(png.data, 'base64'));
  assert.equal(png.width, 1402);
  assert.ok(Math.abs(png.height - png.spreadHeight - 304) < 80, 'The open spread keeps its aspect ratio');
  assert.ok(png.binding, 'The app spiral is visible near the fold');
  assert.ok(png.caption, 'The caption is visible below the spread');
  assert.equal(png.mat, '246,239,228');
  assert.equal(png.sheet, '243,232,214');
  assert.equal(png.upperRight, png.sheet, 'The upper right corner is flat');
  assert.notEqual(png.shadow, png.mat, 'The sheet casts the shared export shadow');
  assert.ok(png.sameBytes, 'The same PNG is sent to the save dialog and clipboard');
  await dialog.getByRole('button', { name: 'Закрыть' }).click();
  return png;
}

async function run() {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1120 } });
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    const file = path.join(__dirname, '../testbooks/Северова - Дом у реки.fb2');
    const fixture = fs.readFileSync(file);
    await page.exposeFunction('bookFixture', () => fixture.toString('base64'));
    await page.addInitScript(({ filename, size, bookTitle, notebookTitle, paragraphs }) => {
      const id = filename + '|' + size;
      localStorage.setItem('polka.folder', JSON.stringify('/books'));
      localStorage.setItem('polka.pads', JSON.stringify({
        [id]: { title: bookTitle, author: 'Анна Северова', pages: [paragraphs.join('\n\n'), paragraphs[0], paragraphs[1]], t: 1 },
        'own-test': { pages: [paragraphs.join('\n\n'), paragraphs.slice().reverse().join('\n\n')], t: 1 },
      }));
      localStorage.setItem('polka.padOptions', JSON.stringify({ [id]: { rule: 'dots', font: 'book' } }));
      localStorage.setItem('polka.ownNotebooks', JSON.stringify({
        'own-test': { title: notebookTitle, cover: 'lilac', options: { paper: 'mist', rule: 'lines', font: 'hand' }, t: 1 },
      }));
      window.shelf = {
        scan: async () => [{ path: '/books/' + filename, name: filename, size, mtime: 1 }],
        read: async () => Uint8Array.from(atob(await window.bookFixture()), (character) => character.charCodeAt(0)),
        initialFile: async () => null,
        onOpenFile() {}, setTheme() {},
        padClipboardWrite: async ({ image }) => { window.copiedNotebook = image; return true; },
        saveNotebookPng: async (png) => { window.savedNotebook = png; return true; },
      };
    }, { filename: path.basename(file), size: fixture.length, bookTitle, notebookTitle, paragraphs });
    await page.goto(pathToFileURL(path.resolve(__dirname, '../dist/app/index.html')).href);
    await page.waitForFunction(() => window.__polka?.L.entries.length === 1 && !window.__polka.L.scanning);
    await page.locator('[data-view="pads"]').click();
    await page.getByRole('button', { name: /^Дом у реки/ }).click();
    await page.locator('.pad-cover-leaf img').waitFor();
    const header = page.locator('.pad-spread-heading');
    assert.ok(!(await header.textContent()).includes('Анна Северова'));
    const position = await header.evaluate((node) => {
      const title = node.querySelector('h2').getBoundingClientRect();
      const share = node.querySelector('.po-share').getBoundingClientRect();
      return { below: share.top >= title.bottom, centered: Math.abs(share.x + share.width / 2 - title.x - title.width / 2) < 1 };
    });
    assert.deepEqual(position, { below: true, centered: true });
    const book = await exportSpread(page, 'share-live-book');
    assert.equal(book.name, bookTitle + ' — разворот.png');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.locator('.pad-spread').press('ArrowRight');
    await page.locator('.pad-cover-leaf').waitFor({ state: 'hidden' });
    const later = await exportSpread(page);
    assert.notEqual(book.firstLeaf, later.firstLeaf, 'The second export shows the current spread without the first cover leaf');
    await page.locator('[data-pad-back]').click();
    await page.getByRole('button', { name: notebookTitle }).click();
    const lined = await exportSpread(page, 'share-live-personal');
    assert.equal(lined.name, notebookTitle + ' — разворот.png');
    assert.notEqual(book.cover, lined.cover);
    assert.notEqual(book.paper, lined.paper);

    async function changeStyle(...values) {
      await page.getByRole('button', { name: 'Оформление', exact: true }).click();
      const dialog = page.locator('#pad-options-dialog');
      for (const [key, value] of values) await dialog.locator(`[data-option="${key}"][data-value="${value}"]`).click();
      await dialog.locator('button[type=submit]').click();
    }
    await changeStyle(['rule', 'dots']);
    const dotted = await exportSpread(page);
    await changeStyle(['rule', 'plain']);
    const plain = await exportSpread(page);
    assert.notEqual(lined.rule, dotted.rule);
    assert.notEqual(lined.rule, plain.rule);
    assert.notEqual(dotted.rule, plain.rule);
    assert.equal(lined.paper, plain.paper);
    await changeStyle(['font', 'book']);
    const typeset = await exportSpread(page);
    assert.notEqual(typeset.ink, plain.ink, 'The chosen font changes the PNG text');
    assert.deepEqual(errors, []);
    console.log('Notebook export OK');
  } finally {
    await browser.close();
  }
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
