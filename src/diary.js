/* Разделы читательского дневника, общие для чтения и записи. */
const DiaryMarkdown = (() => {
  const BOOK_SEC = '## Мои мысли о книге';
  const PAD_SEC = '## Блокнот';
  const PAD_END = '<!-- polka:pad-end -->';
  const isRecord = (line) => /^> \[!(quote|note)\]/.test(line);

  function sectionRange(lines, heading, stopsAt, endMarker) {
    const at = lines.indexOf(heading);
    if (at < 0) return null;
    const end = endMarker ? lines.indexOf(endMarker, at + 1) : -1;
    if (end >= 0) return { at, e: end, after: end + 1 };
    let e = at + 1;
    while (e < lines.length && !isRecord(lines[e]) && !stopsAt(lines[e])) e++;
    return { at, e, after: e };
  }

  const bookThoughtsRange = (lines) => sectionRange(lines, BOOK_SEC, (line) => /^## /.test(line));
  const padRange = (lines) => sectionRange(lines, PAD_SEC, (line) => line === BOOK_SEC, PAD_END);

  function sectionStart(lines) {
    const link = lines.findIndex((line) => /\[открыть в Полке\]\(polka:\/\/open\?book=[^&)]*\)\s*$/.test(line));
    return link >= 0 ? link + 1 : lines.findIndex((line) => /^# /.test(line)) + 1;
  }

  function frontmatterEnd(lines) {
    const delimiter = /^---[ \t]*\r?$/;
    return delimiter.test(lines[0]?.replace(/^\uFEFF/, '')) ? lines.findIndex((line, index) => index > 0 && delimiter.test(line)) : -1;
  }

  function readBookRating(lines) {
    const end = frontmatterEnd(lines);
    const field = end > 0 && lines.slice(1, end).find((line) => /^оценка\s*:/.test(line));
    const match = field && field.trimEnd().match(/^оценка\s*:\s*([1-5])\s*(?:#.*)?$/);
    return match ? Number(match[1]) : 0;
  }

  function writeBookRating(lines, score) {
    const end = frontmatterEnd(lines);
    if (end < 0) {
      if (!score) return;
      const bom = lines[0]?.startsWith('\uFEFF') ? '\uFEFF' : '';
      if (bom) lines[0] = lines[0].slice(1);
      lines.unshift(bom + '---', 'оценка: ' + score, '---', '');
      return;
    }
    const key = /^оценка\s*:/;
    const first = lines.findIndex((line, index) => index > 0 && index < end && key.test(line));
    for (let index = end - 1; index > first && index > 0; index--) {
      if (key.test(lines[index])) lines.splice(index, 1);
    }
    if (first > 0) {
      if (score) lines[first] = 'оценка: ' + score;
      else lines.splice(first, 1);
    } else if (score) lines.splice(end, 0, 'оценка: ' + score);
  }

  return { BOOK_SEC, PAD_SEC, PAD_END, bookThoughtsRange, padRange, sectionStart, readBookRating, writeBookRating };
})();
