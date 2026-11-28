/* A notebook keeps its authored page breaks. Each screen computes its own slices. */
const NotebookRich = (() => {
  const version = '<!-- polka:rich-1 -->';
  const separator = '\n<!-- polka:page -->\n';
  const imagePattern = /!\[Картинка\]\(polka-pad-image:([a-z0-9]+)\/(\d+)\)/g;
  const colors = { yellow: ['Жёлтый', '#ecc345'], rose: ['Розовый', '#ec8497'], green: ['Зелёный', '#84b979'], blue: ['Голубой', '#7bbce2'] };
  const tags = { bold: 'b', italic: 'i', underline: 'u', quote: 'q' };
  const entities = { '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&#33;': '!', '&#91;': '[' };
  const escape = (s) => s.replace(/[&<>]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[ch]));
  const unescape = (s) => s.replace(/&(?:lt|gt|amp|quot|#33|#91);/g, x => entities[x]);
  function safeHref(value) {
    try { const u = new URL(value); return ['https:', 'http:'].includes(u.protocol) || (u.protocol === 'polka:' && u.host === 'open' && u.searchParams.has('book')) ? u.href : ''; }
    catch { return ''; }
  }
  function clean(runs) {
    const result = [];
    for (const r of runs) {
      if (!r.text) continue;
      const last = result.at(-1);
      if (last && !r.image && !last.image && Object.keys({...last, ...r}).every(k => k === 'text' || last[k] === r[k])) last.text += r.text;
      else result.push({...r});
    }
    return result;
  }
  const length = runs => runs.reduce((n,r) => n + r.text.length, 0);
  function slice(runs, start, end = Infinity) {
    const result = [];
    let offset = 0;
    for (const r of runs) {
      const next = offset + r.text.length;
      if (next > start && offset < end) result.push({...r, text: r.text.slice(Math.max(0, start-offset), Math.min(r.text.length, end-offset))});
      if (next >= end) break;
      offset = next;
    }
    return result;
  }
  function parsePage(source, rich) {
    const runs = [], attrs = {};
    const tokens = rich ? /!\[Картинка\]\(polka-pad-image:([a-z0-9]+)\/(\d+)\)|<\/?(?:b|i|u|q)>|<mark data-polka-color="(?:yellow|rose|green|blue)">|<\/mark>|<a href="[^"]+">|<\/a>|<br>\n?/g : new RegExp('^' + imagePattern.source + '$','gm');
    const add = text => { if (text) runs.push({text: rich ? unescape(text) : text, ...attrs}); };
    let after = 0;
    for (const m of source.matchAll(tokens)) {
      add(source.slice(after, m.index));
      const t = m[0];
      if (m[1]) runs.push({text:'\uFFFC', image: m[1], width: Math.min(100, Math.max(15, Number(m[2])))});
      else if (t.startsWith('<br>')) add('\n');
      else if (t.startsWith('<a ')) { const link = safeHref(unescape(t.slice(9,-2))); if (link) attrs.link = link; }
      else if (t === '</a>') delete attrs.link;
      else if (t.startsWith('<mark ')) attrs.marker = t.split('"')[1];
      else if (t === '</mark>') delete attrs.marker;
      else { const key = Object.keys(tags).find(k => tags[k] === t.replace(/[<>/]/g,'')); if (t[1] === '/') delete attrs[key]; else attrs[key] = true; }
      after = m.index + t.length;
    }
    add(source.slice(after));
    return clean(runs);
  }
  function encodePage(runs) {
    return runs.map(r => {
      if (r.image) return '![Картинка](polka-pad-image:' + r.image + '/' + r.width + ')';
      let text = escape(r.text).replace(/!\[/g,'&#33;[').replace(/\n/g,'<br>\n');
      for (const k of Object.keys(tags)) if (r[k]) text = '<' + tags[k] + '>' + text + '</' + tags[k] + '>';
      if (r.marker && colors[r.marker]) text = '<mark data-polka-color="' + r.marker + '">' + text + '</mark>';
      if (r.link && safeHref(r.link)) text = '<a href="' + escape(r.link).replace(/"/g,'&quot;') + '">' + text + '</a>';
      return text;
    }).join('');
  }
  function decode(record) {
    if (!record?.pages?.length) return [[]];
    const blocks = [];
    for (const [i,page] of record.pages.entries()) {
      if (i > 0 && record.continuations?.[i]) blocks[blocks.length-1] += page;
      else blocks.push(page);
    }
    return blocks.map(p => parsePage(p, record.format === 2));
  }
  function plain(record) {
    return decode(record).map(p => p.map(r => r.image ? 'Картинка' : r.text).join('')).join('\n');
  }
  function diary(record) { return version + '\n' + record.pages.join(separator) + '\n<!-- polka:rich-end -->'; }
  function fromDiary(body) {
    if (!body.startsWith(version+'\n') || !body.endsWith('\n<!-- polka:rich-end -->')) return null;
    return body.slice(version.length+1, -'\n<!-- polka:rich-end -->'.length).split(separator);
  }
  const button = (label, glyph, action) => {
    const b = document.createElement('button'); b.type = 'button'; b.title = label; b.setAttribute('aria-label',label);
    b.textContent = glyph; b.dataset.command = action; return b;
  };
  let panel;
  let markerColor = 'yellow';
  function closePanel() { panel?.remove(); panel = null; }
  function toolsAt(point, apply, bookLink, clipboard) {
    closePanel();
    const bar = document.createElement('div'); panel = bar; bar.className = 'nr-toolbar'; bar.setAttribute('role','toolbar'); bar.setAttribute('aria-label','Оформление записи');
    const tools = [['Жирный (Ctrl+B)','Ж','bold'],['Курсив (Ctrl+I)','К','italic'],['Подчёркивание (Ctrl+U)','Ч','underline'],['Маркер','●','marker'],['Цитата','❝','quote'],['Ссылка','','link']];
    if (bookLink) tools.push(['Ссылка на место в книге','⌖','book']);
    if (clipboard) tools.push(['Копировать','⧉','copy'],['Вставить','▣','paste']);
    for (const [label,glyph,key] of tools) {
      const item = button(label,glyph,key);
      if (key === 'marker') {
        item.style.color = colors[markerColor][1];
        item.setAttribute('aria-label', 'Маркер: ' + colors[markerColor][0]);
      }
      if (key === 'link') {
        item.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 13a4 4 0 0 0 5.7 0l4-4a4 4 0 0 0-5.7-5.7l-2.3 2.3m2.3 5.4a4 4 0 0 0-5.7 0l-4 4a4 4 0 0 0 5.7 5.7l2.3-2.3"/></svg>';
      }
      bar.append(item);
    }
    bar.onpointerdown = e => { if (e.target.closest('button')) e.preventDefault(); };
    function position() {
      bar.style.left = Math.max(6, Math.min(point.x, innerWidth - bar.offsetWidth - 6))+'px';
      const y = point.y > bar.offsetHeight + 12 ? point.y - bar.offsetHeight - 7 : point.y + 12;
      bar.style.top = Math.max(6,Math.min(y, innerHeight - bar.offsetHeight - 6))+'px';
    }
    bar.onclick = e => {
      const cmd = e.target.closest('button')?.dataset.command;
      if (!cmd) return;
      if (cmd === 'marker') {
        bar.replaceChildren();
        for (const [key,[label,color]] of Object.entries(colors)) {
          const b=button(label,'●','color-'+key); b.style.color=color; bar.append(b);
        }
        bar.append(button('Убрать маркер','×','color-off')); position(); return;
      }
      if (cmd === 'link') {
        bar.replaceChildren();
        const input = document.createElement('input'); input.type='url'; input.placeholder='Адрес ссылки'; input.setAttribute('aria-label','Адрес ссылки');
        const submit=button('Применить ссылку','✓','submit'), remove=button('Убрать ссылку','×','unlink');
        bar.append(input,submit,remove);
        const confirm=() => { const url=safeHref(input.value.trim()); if (!url) {input.setCustomValidity('Введите адрес http, https или ссылку на место в Полке');input.reportValidity();return;} closePanel();apply('link',url); };
        input.oninput=()=>input.setCustomValidity(''); input.onkeydown=ev=>{ ev.stopPropagation(); if(ev.key==='Enter'){ev.preventDefault();confirm();} else if(ev.key==='Escape')closePanel(); };
        submit.onclick=confirm; remove.onclick=()=>{closePanel();apply('link',null);}; input.focus(); position(); return;
      }
      closePanel();
      if (cmd.startsWith('color-')) {
        if (cmd !== 'color-off') markerColor = cmd.slice(6);
        apply('marker', cmd === 'color-off' ? null : markerColor);
      }
      else apply(cmd);
    };
    document.body.append(bar); position();
  }
  document.addEventListener('pointerdown', e => { if (panel && !panel.contains(e.target)) closePanel(); },true);
  document.addEventListener('keydown', e=>{if(e.key==='Escape' && panel)closePanel();},true);

  function editor(hosts, config) {
    let pages=decode(config.record), opts={...config.options}, spans=[], first=0, dirty=false, disposed=false;
    let selection={block:0,start:0,end:0}, typing={}, typingSet=false, selectedImage=null;
    let history=[], future=[], versionNo=0, reflowQueued=false, measuring=false;
    const spread=hosts.length===2, urls=new Map(), sizes=new Map(), loading=new Set();
    const bodies=[], numbers=[], controls=[];
    const editable=()=>config.editable!==false;
    const scrolling=()=>!spread && opts.navigation==='scroll';
    const readSelection=() => {
      const sel=window.getSelection();
      if (!sel?.anchorNode || !sel.focusNode) return selection;
      const endpoint=(node,offset) => {
        const field=(node.nodeType===1?node:node.parentElement)?.closest('[data-nr-block]');
        if (!field || !hosts.some(h=>h.contains(field))) return null;
        const range=document.createRange(); range.selectNodeContents(field); range.setEnd(node,offset);
        const frag=range.cloneContents();
        return {block:Number(field.dataset.nrBlock), at:Number(field.dataset.nrStart)+frag.textContent.length+frag.querySelectorAll('[data-nr-image]').length};
      };
      const a=endpoint(sel.anchorNode,sel.anchorOffset), b=endpoint(sel.focusNode,sel.focusOffset);
      if(a && b && a.block===b.block) selection={block:a.block,start:Math.min(a.at,b.at),end:Math.max(a.at,b.at)};
      return selection;
    };
    function setSelection(pos,focus=true) {
      selection={...pos};
      const fields=bodies.flatMap(b=>Array.from(b.querySelectorAll('[data-nr-block]'))).filter(f=>Number(f.dataset.nrBlock)===pos.block);
      function endpoint(at,preferNext) {
        const f=fields.find(el=>+el.dataset.nrStart<=at && (preferNext ? at<+el.dataset.nrEnd : at<=+el.dataset.nrEnd)) || fields.findLast(el=>+el.dataset.nrStart<=at && at<=+el.dataset.nrEnd);
        if(!f)return null;
        let n=at-Number(f.dataset.nrStart);
        const walker=document.createTreeWalker(f,NodeFilter.SHOW_TEXT|NodeFilter.SHOW_ELEMENT);
        for(let node=walker.nextNode();node;node=walker.nextNode()){
          if(node.nodeType===1 && node.hasAttribute('data-nr-image')) {
            if(n<=1){return [node.parentNode,Array.prototype.indexOf.call(node.parentNode.childNodes,node)+n,f];} n--;
          } else if(node.nodeType===3){if(n<=node.length)return [node,n,f];n-=node.length;}
        }
        return [f,f.childNodes.length,f];
      }
      const a=endpoint(pos.start,true), b=pos.end===pos.start?a:endpoint(pos.end,false);
      if(!a||!b)return;
      if(focus)a[2].focus({preventScroll:true});
      const r=document.createRange();r.setStart(a[0],a[1]);r.setEnd(b[0],b[1]);const sel=getSelection();sel.removeAllRanges();sel.addRange(r);
      if(scrolling()&&focus)a[2].scrollIntoView({block:'nearest'});
    }
    function loadImage(key) {
      if(urls.has(key)||loading.has(key)||disposed)return;
      loading.add(key);
      config.readImage(key).then(async blob=>{
        if(!blob||disposed)return;
        const url=URL.createObjectURL(blob); urls.set(key,url); const img=new Image(); img.src=url;
        await img.decode(); if(disposed)return;
        sizes.set(key,img.naturalHeight/img.naturalWidth);
        if(!reflowQueued){reflowQueued=true;requestAnimationFrame(()=>{reflowQueued=false;if(!disposed&&hosts[0].isConnected)refresh();});}
      }).catch(()=>{}).finally(()=>loading.delete(key));
    }
    function appendRuns(field,runs,host,width,height) {
      const fragment=document.createDocumentFragment();
      for(const r of runs) {
        if(r.image) {
          const img=document.createElement('img'); img.className='nr-image';img.dataset.nrImage=r.image;img.alt='Иллюстрация';img.draggable=false;img.contentEditable='false';
          const ratio=sizes.get(r.image)||.68, w=Math.max(1,Math.min(width*r.width/100,Math.max(32,height-28)/ratio));
          img.style.width=w+'px';img.style.height=Math.round(w*ratio)+'px';
          if(urls.has(r.image))img.src=urls.get(r.image);else loadImage(r.image);
          fragment.append(img); continue;
        }
        let node=document.createTextNode(r.text);
        for(const k of Object.keys(tags))if(r[k]){const tag=document.createElement(k==='quote'?'span':tags[k]);if(k==='quote')tag.className='nr-quote';tag.append(node);node=tag;}
        if(r.marker&&colors[r.marker]){const t=document.createElement('mark');t.style.backgroundColor=colors[r.marker][1]+'80';t.append(node);node=t;}
        if(r.link){const a=document.createElement('a');a.href=r.link;a.dataset.nrLink=r.link;a.append(node);node=a;}
        fragment.append(node);
      }
      if(!fragment.childNodes.length)fragment.append(document.createElement('br'));
      field.replaceChildren(fragment);
    }
    function appearance(){
      const a=config.appearance(opts);
      hosts.forEach(h=>{
        h.dataset.padRule=opts.rule;h.dataset.padFont=opts.font;h.dataset.padTone=a.dark?'dark':'light';h.dataset.padNavigation=scrolling()?'scroll':'pages';
        h.style.setProperty('--pad-custom-paper',a.paper.color);h.style.setProperty('--pad-custom-ink',a.ink.color);
        h.style.setProperty('--pad-text-size',opts.size+'px');h.style.setProperty('--pad-line',Math.round(opts.size*1.8)+'px');
      });
    }
    const meter=document.createElement('div');meter.className='nr-field nr-meter';meter.setAttribute('aria-hidden','true');
    function layout() {
      if(measuring)return;measuring=true;
      try {
        const width=bodies.at(-1).clientWidth, height=bodies.at(-1).clientHeight;
        meter.style.width=width+'px';spans=[];
        pages.forEach((p,block)=>{
          const n=length(p);let start=0;
          do {
            let end=n;
            if(width>5&&height>10&&!scrolling()){
              const fits=k=>{appendRuns(meter,slice(p,start,k),hosts.at(-1),width,height);return meter.offsetHeight<=height+1;};
              let lo=start,hi=Math.min(n,start+256);
              while(hi<n&&fits(hi)){lo=hi;hi=Math.min(n,start+(hi-start)*2);}
              if(!fits(hi)){
                while(lo+1<hi){const mid=(lo+hi)>>1;if(fits(mid))lo=mid;else hi=mid;}
                end=Math.max(start+1,lo);
                const text=slice(p,start,end).map(r=>r.text).join('');
                const soft=Math.max(text.lastIndexOf(' '),text.lastIndexOf('\n'))+1;
                if(soft>text.length*.75)end=start+soft;
                else if(/[\uD800-\uDBFF]/.test(text.slice(-1))&&end>start+1)end--;
              }
            }
            spans.push({block,start,end});start=end;
          } while(start<n);
        });
      } finally {measuring=false;}
    }
    const spreadStart=i=>spread&&i>0?1+2*Math.floor((i-1)/2):i;
    const locate=pos=>{let index=spans.findIndex(s=>s.block===pos.block&&s.start<=pos.start&&pos.start<s.end);if(index<0)index=spans.findLastIndex(s=>s.block===pos.block);return Math.max(0,index);};
    function fill(body,indices) {
      body.replaceChildren();
      for(const i of indices){
        const span=spans[i];if(!span)continue;
        const field=document.createElement('div');field.className='nr-field';field.dataset.nrBlock=span.block;field.dataset.nrStart=span.start;field.dataset.nrEnd=span.end;
        field.contentEditable=String(editable());field.spellcheck=true;field.lang='ru';field.setAttribute('role','textbox');field.setAttribute('aria-multiline','true');
        field.setAttribute('aria-label','Блокнот, лист '+(i+1));
        appendRuns(field,slice(pages[span.block],span.start,span.end),body.parentElement,body.clientWidth,body.clientHeight);body.append(field);
      }
    }
    function paint(){
      first=spreadStart(Math.min(Math.max(0,first),spans.length-1));
      const ids=spread?(first===0?[-1,0]:[first,first+1]):[first];
      bodies.forEach((b,i)=>{
        const j=ids[i];
        fill(b,scrolling()?spans.map((_,i)=>i):[j]);
        b.hidden=j<0; numbers[i].textContent=j<0||j>=spans.length?'':String(j+1); numbers[i].hidden=!opts.numbers;
      });
      if(config.cover)config.cover.hidden=first!==0;
      const atEnd=(spread?(first===0?1:first+2):first+1)>=spans.length;
      for(const nav of controls){nav.prev.disabled=first===0;nav.next.disabled=atEnd&&(!editable()||!length(pages.at(-1)));nav.container.hidden=scrolling()||(nav.external&&!editable()&&spans.length<=1);}
      versionNo++;
    }
    function refresh(anchor,focus=false){
      appearance();layout();if(anchor)first=spreadStart(locate(anchor));paint();if(anchor&&focus)setSelection(anchor,true);
    }
    function save(){
      if(!dirty)return;
      const result=config.save(pages.map(encodePage));if(result!==false)dirty=false;
    }
    const snapshot=()=>({pages:pages.map(r=>r.map(x=>({...x}))),selection:{...selection}});
    function remember(){history.push(snapshot());if(history.length>80)history.shift();future=[];}
    function restore(undo){
      const src=undo?history:future,dst=undo?future:history;if(!src.length)return;
      dst.push(snapshot());const old=src.pop();pages=old.pages;selection=old.selection;typingSet=false;dirty=true;refresh(selection,true);save();
    }
    function attrsAt(pos){
      const r=slice(pages[pos.block],Math.max(0,pos.start-1),Math.max(1,pos.start))[0]||{};
      const {text,image,width,...attrs}=r;return attrs;
    }
    function replaceAt(pos,inserted,historyEntry=true){
      if(!editable()||disposed)return;
      if(historyEntry)remember();const p=pages[pos.block];if(!p)return;
      pages[pos.block]=clean([...slice(p,0,pos.start),...inserted,...slice(p,pos.end)]);
      const at=pos.start+length(inserted);selection={block:pos.block,start:at,end:at};dirty=true;
      refresh(selection,true);save();
    }
    function replaceText(pos,text){replaceAt(pos,text?[{text,...(typingSet?typing:attrsAt(pos))}]:[]);}
    function move(delta,append=true){
      closePanel();typingSet=false;
      let to=spread?(first===0?1:first+delta):first+Math.sign(delta);
      if(delta<0&&first===0)return;
      if(to>=spans.length){
        if(!append||!editable()||!length(pages.at(-1)))return;
        remember();pages.push([]);dirty=true;layout();to=spans.length-1;
      }
      first=spreadStart(Math.max(0,to));paint();const s=spans[Math.max(0,to)];selection={block:s.block,start:s.start,end:s.start};if(editable())setSelection(selection);save();
    }
    function command(key,value,pos={...readSelection()}){
      if(!editable()||disposed)return;
      if(key==='copy'){config.copy(pages[pos.block]&&slice(pages[pos.block],pos.start,pos.end).map(r=>r.text).join(''),selectedImage);return;}
      if(key==='paste'){config.paste().then(async data=>{if(!disposed){if(data.image)await insertImage(data.image,pos);else if(data.text)replaceText(pos,data.text);}}).catch(()=>config.message('Не удалось вставить из буфера'));return;}
      if(key==='book'){const target=config.bookLink?.();if(target)replaceAt(pos,[{text:target.label,link:target.href}]);return;}
      if(key==='link'&&value&&pos.start===pos.end){replaceAt(pos,[{text:value,link:value}]);return;}
      if(pos.start===pos.end&&key==='quote'){
        const text=pages[pos.block].map(r=>r.text).join('');pos={...pos,start:text.lastIndexOf('\n',pos.start-1)+1,end:text.indexOf('\n',pos.end)};if(pos.end<0)pos.end=text.length;
      }
      const chosen=slice(pages[pos.block],pos.start,pos.end), active=typingSet?typing:attrsAt(pos);
      const mode=value===undefined?(chosen.length?!chosen.filter(r=>!r.image).every(r=>r[key]):!active[key]):value;
      function apply(r){const updated={...r};if(mode)updated[key]=mode;else delete updated[key];return updated;}
      if(pos.start===pos.end){typing=apply(active);typingSet=true;setSelection(pos);return;}
      remember();pages[pos.block]=clean([...slice(pages[pos.block],0,pos.start),...chosen.map(r=>r.image?r:apply(r)),...slice(pages[pos.block],pos.end)]);
      dirty=true;refresh(pos,true);save();
    }
    async function insertImage(blob,pos) {
      const key=await config.storeImage(blob);
      if(!disposed&&hosts[0].isConnected) replaceAt(pos,[{text:'\uFFFC',image:key,width:100}]);
    }
    const menu=(event,includeClipboard)=>{
      const pos={...readSelection()};if(!includeClipboard&&pos.start===pos.end)return;
      const rect=getSelection()?.rangeCount?getSelection().getRangeAt(0).getBoundingClientRect():null;
      toolsAt({x:event.clientX??rect?.left??0,y:event.clientY??rect?.top??0},(k,v)=>command(k,v,pos),!!config.bookLink,includeClipboard);
    };
    function keydown(e){
      if(!editable())return;
      const ctrl=e.ctrlKey||e.metaKey, action={KeyB:'bold',KeyI:'italic',KeyU:'underline'}[e.code];
      if(ctrl&&action){e.preventDefault();e.stopPropagation();command(action);return;}
      if(ctrl&&['KeyZ','KeyY'].includes(e.code)){e.preventDefault();restore(e.code==='KeyZ'&&!e.shiftKey);return;}
      if(e.key==='Escape'||(ctrl&&e.code==='KeyN')){e.preventDefault();config.onEscape?.();return;}
      if(e.key==='PageDown'||e.key==='PageUp'){e.preventDefault();move((e.key==='PageDown'?1:-1)*(spread?2:1));return;}
      if(ctrl||e.altKey||e.shiftKey)return;
      if(e.key.startsWith('Arrow')){typingSet=false;const pos=readSelection(),f=e.target.closest('[data-nr-block]');if(!f||pos.start!==pos.end)return;
        const ahead=e.key==='ArrowRight'&&pos.end===+f.dataset.nrEnd,back=e.key==='ArrowLeft'&&pos.start===+f.dataset.nrStart;
        if(ahead||back){const i=spans.findIndex(s=>s.block===+f.dataset.nrBlock&&s.start===+f.dataset.nrStart),next=spans[i+(ahead?1:-1)];if(next){e.preventDefault();first=spreadStart(i+(ahead?1:-1));paint();const at=ahead?next.start:next.end;setSelection({block:next.block,start:at,end:at});}}
      }
      if(e.key==='Enter'&&(e.ctrlKey||e.metaKey))e.preventDefault();
    }
    let composing=null;
    function bind(b){
      b.addEventListener('keydown',e=>{keydown(e);if(editable())e.stopPropagation();});
      b.addEventListener('compositionstart',()=>{composing={...readSelection()};});
      b.addEventListener('compositionend',e=>{if(composing){const pos=composing;composing=null;replaceText(pos,e.data||'');}});
      b.addEventListener('beforeinput',e=>{
        if(!editable()||composing||e.isComposing)return;
        const type=e.inputType,pos={...readSelection()};
        if(type==='insertFromPaste'||type==='insertFromDrop'){e.preventDefault();return;}
        if(type==='historyUndo'||type==='historyRedo'){e.preventDefault();restore(type==='historyUndo');return;}
        if(type.startsWith('format')){e.preventDefault();const k={formatBold:'bold',formatItalic:'italic',formatUnderline:'underline'}[type];if(k)command(k);return;}
        if(type.startsWith('insert')){e.preventDefault();replaceText(pos,/LineBreak|Paragraph/.test(type)?'\n':e.data??'');return;}
        if(type.startsWith('delete')){
          e.preventDefault();if(pos.start===pos.end){const text=pages[pos.block].map(r=>r.text).join('');const backwards=/Backward/.test(type);const t=backwards?text.slice(0,pos.start):text.slice(pos.start);
            const range=e.getTargetRanges?.()[0];if(range){const s=getSelection(),r=document.createRange();r.setStart(range.startContainer,range.startOffset);r.setEnd(range.endContainer,range.endOffset);s.removeAllRanges();s.addRange(r);const rangePos=readSelection();if(rangePos.start!==rangePos.end){replaceText(rangePos,'');return;}}
            const step=/Word/.test(type)?(backwards?t.match(/\s*\S+\s*$/u):t.match(/^\s*\S+\s*/u))?.[0].length:0;
            if(backwards)pos.start=Math.max(0,pos.start-(step||Array.from(t).at(-1)?.length||0));else pos.end+=step||Array.from(t)[0]?.length||0;
          }if(pos.end>pos.start)replaceText(pos,'');return;
        }
        e.preventDefault();
      });
      b.addEventListener('pointerdown',()=>{typingSet=false;selectedImage=null;});
      b.addEventListener('pointerup',e=>{if(editable()&&!e.target.closest('[data-nr-image]')&&e.button===0)menu(e,false);});
      b.addEventListener('keyup',e=>{if(editable()&&e.shiftKey&&e.key.startsWith('Arrow'))menu(e,false);});
      b.addEventListener('contextmenu',e=>{if(editable()){e.preventDefault();menu(e,true);}});
      b.addEventListener('paste',async e=>{if(!editable())return;e.preventDefault();e.stopPropagation();const pos={...readSelection()};
        const file=Array.from(e.clipboardData.items).find(x=>x.kind==='file'&&x.type.startsWith('image/'));
        if(file)await insertImage(file.getAsFile(),pos).catch(()=>config.message('Не удалось вставить картинку'));else replaceText(pos,e.clipboardData.getData('text/plain'));
      });
      b.addEventListener('drop',e=>e.preventDefault());
      b.addEventListener('click',e=>{
        const a=e.target.closest('[data-nr-link]'),img=e.target.closest('[data-nr-image]');
        if(a){e.preventDefault();if(!editable()||e.ctrlKey||e.metaKey)config.openLink(a.dataset.nrLink);}
        if(img){
          if(!editable()){config.viewImage?.(img);return;}
          selectedImage=img.dataset.nrImage;
          const f=img.closest('[data-nr-block]'),p=pages[+f.dataset.nrBlock];
          let at=0;for(const run of p){if(run.image===selectedImage&&at>=+f.dataset.nrStart)break;at+=run.text.length;}
          selection={block:+f.dataset.nrBlock,start:at,end:at+1};setSelection(selection);
          closePanel();panel=document.createElement('div');panel.className='nr-toolbar';document.body.append(panel);
          for(const [label,sign,d] of [['Уменьшить иллюстрацию','−',-10],['Увеличить иллюстрацию','+',10]]){
            const btn=button(label,sign,'resize');btn.onpointerdown=x=>x.preventDefault();btn.onclick=()=>{const r=slice(p,at,at+1)[0];if(!r?.image)return;replaceAt(selection,[{...r,width:Math.max(15,Math.min(100,r.width+d))}]);closePanel();};panel.append(btn);
          }
          panel.style.left=Math.min(e.clientX,innerWidth-panel.offsetWidth-8)+'px';panel.style.top=Math.max(4,e.clientY-panel.offsetHeight-5)+'px';
        }
      });
    }
    hosts.forEach((h,i)=>{
      h.onwheel=h.onclick=h.onpaste=h.oncontextmenu=null;h.replaceChildren();
      const b=document.createElement('div');b.className='nr-body';bodies.push(b);h.append(b);bind(b);
      const nav=document.createElement('div');nav.className='pad-folio';const num=document.createElement('span');numbers.push(num);
      if(!spread){const prev=button('Предыдущий лист','‹','prev'),next=button('Следующий лист','›','next');prev.onclick=()=>move(-1);next.onclick=()=>move(1);nav.append(prev,num,next);controls.push({prev,next,container:nav});}
      else nav.append(num);
      h.append(nav);
    });
    if(config.cover)hosts[0].append(config.cover);
    if(config.nav)controls.push(config.nav);
    hosts.at(-1).append(meter);
    function dispose(){
      save();disposed=true;closePanel();for(const url of urls.values())URL.revokeObjectURL(url);urls.clear();
    }
    refresh();
    const api={save,dispose,move,command,refresh,applyColors:appearance,reflowAfterFont:()=>{if(hosts[0].isConnected&&hosts[0].getClientRects().length){const focused=hosts.some(h=>h.contains(document.activeElement));refresh({...readSelection()},focused);}},
      get pages(){return pages.map(p=>p.map(r=>r.text).join(''));},get cur(){return first;},
      anchor:()=>{const s=spans[first];return {block:s.block,caret:s.start};},
      setOption:(key,value)=>{opts=config.setOption(key,value);api.reflowAfterFont();},
      focusEnd:()=>{const block=pages.length-1,at=length(pages[block]);api.restorePreviewAnchor({block,caret:at});},
      restorePreviewAnchor:({block,caret,end},focus=true)=>{block=Math.max(0,Math.min(block,pages.length-1));const start=Math.max(0,Math.min(caret,length(pages[block])));const p={block,start,end:Math.max(start,Math.min(end??start,length(pages[block])))};selection=p;refresh(p,focus);},
      insertBlock:text=>replaceText({...readSelection()},'\n'+text+'\n'),
    };
    return api;
  }
  return {editor,toolsAt,closePanel,decode,encodePage,plain,diary,fromDiary};
})();
