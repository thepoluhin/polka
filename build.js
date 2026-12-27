// Сборка: dist/Полка.html (один файл) + dist/app (файлы для Electron)
const fs = require('fs');
const path = require('path');
const FS = path.join(__dirname, 'node_modules/@fontsource');
const FONTS = [['literata', 'Literata'], ['pt-serif', 'PT Serif'], ['lora', 'Lora'], ['ibm-plex-serif', 'IBM Plex Serif'], ['pt-sans', 'PT Sans']];

function fontCss() {
  let css = '';
  for (const [pkg, family] of FONTS) {
    for (const w of ['400', '700']) for (const it of ['', '-italic']) {
      const src = fs.readFileSync(path.join(FS, pkg, w + it + '.css'), 'utf8');
      for (const block of src.split('@font-face').slice(1)) {
        const name = (block.match(/files\/([\w-]+)\.woff2/) || [])[1];
        if (!name || !/-(?:cyrillic|latin)-\d/.test(name)) continue;
        const b64 = fs.readFileSync(path.join(FS, pkg, 'files', name + '.woff2')).toString('base64');
        const range = (block.match(/unicode-range:\s*([^;]+);/) || [])[1];
        css += `@font-face{font-family:'${family}';font-style:${it ? 'italic' : 'normal'};font-weight:${w};font-display:swap;src:url(data:font/woff2;base64,${b64}) format('woff2');unicode-range:${range};}\n`;
      }
    }
  }
  return css;
}

const src = (f) => fs.readFileSync(path.join(__dirname, 'src', f), 'utf8');
const fflate = fs.readFileSync(path.join(__dirname, 'node_modules/fflate/umd/index.js'), 'utf8');
const BUILD_DATE = new Date().toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UTC';
// скрипты программы; CSP разрешает выполнять только их (по sha256-отпечаткам) — код из книг не запустится
// «Плавное скольжение» — встраиваем выбранный WAV без перекодирования.
const pageSound = fs.readFileSync(path.join(__dirname, 'src/sounds/glide.wav'));
const SOUNDS = 'window.POLKA_SOUNDS = ' + JSON.stringify([pageSound.toString('base64')]) + ';';
const quoteBackground = src('quote-card-background.svg');
const base64 = (value) => Buffer.from(value).toString('base64');
const shareAccent = quoteBackground.match(/<g id="quote-marks" fill="(#[\da-f]+)">/i)[1];
const shareText = (script) => script
  .replace('__SHARE_INK__', '#392c20')
  .replace('__SHARE_MUTED_INK__', '#71604e');
const impressionBackground = quoteBackground.replace(/<g id="quote-marks"[^>]*>[\s\S]*?<\/g>\s*<\/g>/, '');
const quoteCard = shareText(src('quote-card.js'))
  .replace('__QUOTE_BACKGROUND__', base64(quoteBackground))
  .replace('__IMPRESSION_BACKGROUND__', base64(impressionBackground))
  .replace('__SHARE_ACCENT__', shareAccent);
const brand = quoteBackground.match(/<g id="polka-brand"[^>]*>[\s\S]+?<\/g>/)[0];
const shareMat = quoteBackground.match(/<rect id="share-mat"[^>]*\/>/)[0].replace('width="1080" height="1350"', 'width="100%" height="100%"');
const sheetLayers = quoteBackground.match(/<g id="share-sheet"[^>]*>[\s\S]*?<\/g>/)[0];
const sheetFilters = Array.from(quoteBackground.matchAll(/<filter id="(?:shadow|edge)"[^>]*>[\s\S]*?<\/filter>/g), ([filter]) => filter).join('');
const notebookPaper = `<svg xmlns="http://www.w3.org/2000/svg" width="__WIDTH__" height="__HEIGHT__">`
  + `<defs>${sheetFilters}<path id="sheet" d="M48 44H__RIGHT__V__BOTTOM__H48Z"/></defs>${shareMat}${sheetLayers}</svg>`;
const notebookExport = shareText(src('notebook-export.js'))
  .replace('__NOTEBOOK_EXPORT_PAPER__', () => JSON.stringify(notebookPaper))
  .replace('__NOTEBOOK_EXPORT_BRAND__', base64('<svg xmlns="http://www.w3.org/2000/svg" viewBox="892 1145 134 140">' + brand + '</svg>'))
  .replace('__NOTEBOOK_EXPORT_QUILL__', fs.readFileSync(path.join(__dirname, 'src/notebook-export-quill.png')).toString('base64'));
const notebookCover = fs.readFileSync(path.join(__dirname, 'src/notebook-cover.webp')).toString('base64');
const notebookWire = fs.readFileSync(path.join(__dirname, 'src/notebook-wire.png')).toString('base64');
const app = src('app.js').replace('__BUILD_DATE__', BUILD_DATE).replace('__NOTEBOOK_COVER__', notebookCover);
const { transformSync } = require('esbuild');
const scripts = [fflate, fs.readFileSync(path.join(__dirname, 'build/hyph.js'), 'utf8'), src('parsers.js'), src('diary.js'), src('notebook-rich.js'), SOUNDS, quoteCard, notebookExport, app]
  .map((code) => transformSync(code, {
    minify: true, charset: 'utf8', legalComments: 'inline', target: 'es2022',
  }).code)
  // HTML normalizes CRLF before checking inline-script CSP hashes.
  .map((code) => '\n' + code.replace(/\r\n?/g, '\n') + '\n');
const crypto = require('crypto');
const hashes = scripts.map((code) => "'sha256-" + crypto.createHash('sha256').update(code, 'utf8').digest('base64') + "'");
const CSP = [
  "default-src 'none'",
  'script-src ' + hashes.join(' '),
  "style-src 'unsafe-inline'",
  "img-src data: blob: https://upload.wikimedia.org",
  "font-src data:",
  // сеть из окна нужна только веб-версии (в программе запросы идут через главный процесс)
  "connect-src https://translate.googleapis.com https://*.wikipedia.org https://*.wiktionary.org",
  "media-src 'none'", "object-src 'none'", "frame-src 'none'", "worker-src 'none'", "base-uri 'none'", "form-action 'none'",
].join('; ');
const html = src('index.html')
  .replace('<meta charset="utf-8">', () => '<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="' + CSP + '">')
  .replace('<!--STYLES-->', () => '<style>\n' + fontCss() + '</style>\n<style>\n' + src('styles.css').replace('__NOTEBOOK_WIRE__', notebookWire) + '\n</style>')
  .replace('<!--SCRIPTS-->', () => scripts.map((code) => '<script>' + code + '</script>').join('\n'));

fs.mkdirSync('dist/app', { recursive: true });
fs.writeFileSync('dist/Полка.html', html);
fs.writeFileSync('dist/app/index.html', html);
for (const f of ['main.js', 'preload.js', 'cloud.js', 'cloud-api.js', 'cloud-preview.js', 'package.json']) fs.copyFileSync(path.join('electron', f), path.join('dist/app', f));
if (fs.existsSync('src/guide/guide.fb2')) fs.copyFileSync('src/guide/guide.fb2', 'dist/app/guide.fb2');
if (fs.existsSync('build/icon.png')) fs.copyFileSync('build/icon.png', 'dist/app/icon.png');
console.log('dist/Полка.html', (Buffer.byteLength(html) / 1024).toFixed(0) + ' KB');
