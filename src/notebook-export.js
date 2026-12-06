(() => {
  'use strict';

  const SVG = 'http://www.w3.org/2000/svg';
  const paperTemplate = __NOTEBOOK_EXPORT_PAPER__;
  const width = 1402;
  const margin = 118;
  const spreadWidth = width - 2 * margin;
  const spill = 40;
  const omitted = '.pad-folio, .nr-image-grip, .nr-meter, .pad-rotate';
  const tags = new Set('div section span p br b strong i em u s strike mark small sub sup a ul ol li blockquote figure figcaption img'.split(' '));
  const properties = (
    'display position z-index isolation visibility opacity box-sizing top right bottom left width height min-width min-height max-width max-height ' +
    'margin-top margin-right margin-bottom margin-left padding-top padding-right padding-bottom padding-left ' +
    'overflow-x overflow-y float clear transform transform-origin object-fit object-position filter ' +
    'grid-template-columns grid-template-rows align-items align-content justify-items justify-content align-self justify-self row-gap column-gap flex-direction flex-shrink ' +
    'background-color background-image background-size background-position background-repeat box-shadow border-radius border-width border-style border-color ' +
    'color font-family font-style font-weight font-size line-height text-align text-indent text-decoration-line text-decoration-color text-decoration-style ' +
    'text-underline-offset text-shadow letter-spacing white-space overflow-wrap word-break hyphens vertical-align list-style-type'
  ).split(' ');

  async function loadImage(src) {
    const image = new Image();
    image.src = src;
    await image.decode();
    return image;
  }

  function declarations(style) {
    return properties.map((key) => key + ':' + style.getPropertyValue(key)).join(';');
  }

  function imageData(node) {
    const src = node.currentSrc || node.src;
    if (src.startsWith('data:')) return src;
    // Embedded notebook images can use object URLs, which cannot be loaded from an SVG image.
    const canvas = document.createElement('canvas');
    canvas.width = node.naturalWidth;
    canvas.height = node.naturalHeight;
    canvas.getContext('2d').drawImage(node, 0, 0);
    return canvas.toDataURL();
  }

  function snapshot(spread, rect) {
    const svg = document.createElementNS(SVG, 'svg');
    const sourceSpill = spill * rect.width / spreadWidth;
    const sourceWidth = rect.width + 2 * sourceSpill;
    const sourceHeight = rect.height + 2 * sourceSpill;
    const height = Math.ceil(sourceHeight * spreadWidth / rect.width);
    svg.setAttribute('width', spreadWidth + 2 * spill);
    svg.setAttribute('height', height);
    svg.setAttribute('viewBox', [0, 0, sourceWidth, sourceHeight].join(' '));
    const foreign = document.createElementNS(SVG, 'foreignObject');
    foreign.setAttribute('width', sourceWidth);
    foreign.setAttribute('height', sourceHeight);
    svg.append(foreign);
    const root = document.createElement('div');
    foreign.append(root);
    root.style.padding = sourceSpill + 'px';
    const rules = Array.from(document.styleSheets).flatMap((sheet) => Array.from(sheet.cssRules))
      .filter((rule) => rule.type === CSSRule.FONT_FACE_RULE).map((rule) => rule.cssText);
    let index = 0;

    function copy(node) {
      if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.data);
      if (node.nodeType !== Node.ELEMENT_NODE || node.matches(omitted)) return null;
      const style = getComputedStyle(node);
      if (style.display === 'none') return null;
      const tag = node.localName;
      const result = document.createElement(tags.has(tag) ? tag : 'span');
      result.style.cssText = declarations(style);
      if (node.lang) result.lang = node.lang;
      if (tag === 'img') {
        if (node.naturalWidth) result.src = imageData(node);
        return result;
      }
      for (const pseudo of ['::before', '::after']) {
        const computed = getComputedStyle(node, pseudo);
        if (computed.content === 'none' || computed.content === 'normal') continue;
        result.id ||= 'piece-' + ++index;
        rules.push('#' + result.id + pseudo + '{content:' + computed.content + ';' + declarations(computed) + '}');
      }
      for (const child of node.childNodes) {
        const cloned = copy(child);
        if (cloned) result.append(cloned);
      }
      return result;
    }

    const leafPair = copy(spread);
    leafPair.style.width = rect.width + 'px';
    leafPair.style.height = rect.height + 'px';
    const css = document.createElement('style');
    css.textContent = rules.join('\n');
    root.append(css, leafPair);
    return { height, src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg)) };
  }

  function quillClearance(spread, rect, quill, x, width, height) {
    const right = spread.querySelector('.spread-leaf:nth-child(2) .nr-body');
    if (!right) return 0;
    const area = right.getBoundingClientRect();
    const scale = spreadWidth / rect.width;
    const mask = document.createElement('canvas');
    mask.width = width;
    mask.height = Math.ceil(height);
    const ctx = mask.getContext('2d');
    ctx.drawImage(quill, 0, 0, width, height);
    const { data } = ctx.getImageData(0, 0, mask.width, mask.height);
    const topByColumn = Array.from({ length: width }, (_, column) => {
      for (let y = 0; y < mask.height; y++) {
        if (data[(y * width + column) * 4 + 3] > 24) return y;
      }
      return Infinity;
    });
    const range = document.createRange();
    const text = document.createTreeWalker(right, NodeFilter.SHOW_TEXT);
    let top = 0;
    function include(bounds) {
      if (!bounds.width || !bounds.height || bounds.top >= area.bottom) return;
      const start = Math.max(0, Math.floor((bounds.left - rect.left) * scale + margin - x - 8));
      const end = Math.min(width, Math.ceil((bounds.right - rect.left) * scale + margin - x + 8));
      const bottom = (Math.min(area.bottom, bounds.bottom) - rect.top) * scale;
      for (let column = start; column < end; column++) top = Math.max(top, bottom + 10 - topByColumn[column]);
    }
    while (text.nextNode()) {
      if (!text.currentNode.data.trim()) continue;
      range.selectNodeContents(text.currentNode);
      for (const bounds of range.getClientRects()) include(bounds);
    }
    for (const node of right.querySelectorAll('img, .nr-quote')) include(node.getBoundingClientRect());
    return top;
  }

  function headerLines(ctx, text, font, maxWidth) {
    ctx.font = font;
    const lines = [];
    let line = '';
    for (const word of text.trim().split(/\s+/u)) {
      if (ctx.measureText(word).width > maxWidth) {
        if (line) lines.push(line);
        line = '';
        for (const character of word) {
          if (line && ctx.measureText(line + character).width > maxWidth) {
            lines.push(line);
            line = '';
          }
          line += character;
        }
      } else {
        if (line && ctx.measureText(line + ' ' + word).width > maxWidth) {
          lines.push(line);
          line = '';
        }
        line += (line ? ' ' : '') + word;
      }
    }
    return [...lines, line];
  }

  async function render(spread, { title, standalone, coverReady }) {
    const titleFont = '64px Literata, Georgia, serif';
    const caption = standalone ? 'Блокнот' : 'Заметки к книге';
    const captionFont = '28px Literata, Georgia, serif';
    const [brand, quill] = await Promise.all([
      loadImage('data:image/svg+xml;base64,__NOTEBOOK_EXPORT_BRAND__'),
      loadImage('data:image/png;base64,__NOTEBOOK_EXPORT_QUILL__'),
      coverReady,
      document.fonts.load(titleFont, title),
      document.fonts.load(captionFont, caption),
    ]);
    await document.fonts.ready;
    await Promise.all(Array.from(spread.querySelectorAll('img'), (img) => img.decode().catch(() => {})));
    const rect = spread.getBoundingClientRect();
    if (!rect.width || !rect.height) throw new Error('Разворот уже закрыт');

    const scale = spreadWidth / rect.width;
    const leftEdge = margin + parseFloat(getComputedStyle(spread, '::before').left) * scale;
    const rightEdge = width - margin - parseFloat(getComputedStyle(spread, '::after').right) * scale;
    const quillWidth = 270;
    const quillHeight = quill.naturalHeight * quillWidth / quill.naturalWidth;
    const quillX = width - margin - quillWidth + 36;
    const clearance = quillClearance(spread, rect, quill, quillX, quillWidth, quillHeight);
    const fragment = snapshot(spread, rect);
    const page = await loadImage(fragment.src);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    const ctx = canvas.getContext('2d');
    const titleLines = headerLines(ctx, title, titleFont, spreadWidth - 124);
    const spreadY = 176 + (titleLines.length - 1) * 76;
    const spreadHeight = fragment.height - 2 * spill;
    const captionY = spreadY + spreadHeight + 82;
    const quillY = Math.max(captionY - 178, spreadY + clearance);
    canvas.height = Math.max(spreadY + spreadHeight + 128, Math.ceil(quillY + quillHeight + 38));

    const paper = paperTemplate.replace('__WIDTH__', width).replace('__HEIGHT__', canvas.height)
      .replace('__RIGHT__', width - 44).replace('__BOTTOM__', canvas.height - 32);
    const background = await loadImage('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(paper));
    ctx.drawImage(background, 0, 0);
    ctx.drawImage(page, margin - spill, spreadY - spill);
    ctx.font = titleFont;
    ctx.fillStyle = '__SHARE_INK__';
    titleLines.forEach((line, i) => ctx.fillText(line, leftEdge, 111 + i * 76));
    ctx.font = captionFont;
    ctx.fillStyle = '__SHARE_MUTED_INK__';
    ctx.fillText(caption, leftEdge, captionY);
    ctx.drawImage(brand, rightEdge - 82, 65, 82, 82 * brand.naturalHeight / brand.naturalWidth);
    ctx.drawImage(quill, quillX, quillY, quillWidth, quillHeight);
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Не удалось создать PNG')), 'image/png');
    });
  }

  window.PolkaNotebookExport = { render };
})();
