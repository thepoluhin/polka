'use strict';
const fs=require('node:fs'),path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {configs,providerApi,authorize}=require('./cloud-api');
const preview=require('./cloud-preview');
// Публичный идентификатор настольного приложения. Вход через PKCE без секрета.
const yandexClientId='2a776ec47f7841a3b178d1fc07b71ef0';
const hash=value=>createHash('sha256').update(value).digest('hex');
function library({dir,vault,open,env=process.env,api=providerApi,login=authorize}) {
  const file=path.join(dir,'sources.json');
  let sources=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{};
  let pending,controller,challenge,budget=8*1024*1024;
  const clientFile=path.join(dir,'clients.json');
  let local={};
  try { if(fs.existsSync(clientFile)) local=JSON.parse(fs.readFileSync(clientFile,'utf8'))||{}; }
  catch { /* Ошибка локальных настроек не должна мешать чтению скачанных книг. */ }
  // Однократный импорт файла Desktop app, явно помещённого в профиль Полки.
  const incoming=path.join(dir,'google-desktop.json');
  if(fs.existsSync(incoming)&&!local.google&&vault?.isEncryptionAvailable()&&process.platform==='win32'){
    const tmp=clientFile+'.'+randomUUID();
    try {
      const g=JSON.parse(fs.readFileSync(incoming,'utf8')).installed;
      if(g?.project_id==='polka-reader'&&/^[\w-]+\.apps\.googleusercontent\.com$/.test(g.client_id)&&
          typeof g.client_secret==='string'&&g.client_secret){
        const encrypted=vault.encryptString(g.client_secret);
        if(vault.decryptString(encrypted)!==g.client_secret)throw new Error('Ошибка шифрования');
        const next={...local,google:g.client_id,googleProtected:encrypted.toString('base64')};
        fs.writeFileSync(tmp,JSON.stringify(next),{mode:0o600});
        fs.renameSync(tmp,clientFile);
        local=next;
        fs.unlinkSync(incoming);
      }
    } catch { /* Если импорт не удался, файл остаётся для повторной попытки. */ }
    finally { fs.rmSync(tmp,{force:true}); }
  }
  const downloads=new Map(), failures=new Map();
  function commit(next) {
    fs.mkdirSync(dir,{recursive:true});
    const tmp=file+'.'+randomUUID();
    try {
      fs.writeFileSync(tmp,JSON.stringify(next),{mode:0o600});
      fs.renameSync(tmp,file);
      sources=next;
    } finally { fs.rmSync(tmp,{force:true}); }
  }
  function session(key,src) {
    const auth=vault.decryptString(Buffer.from(src.token,'base64'));
    return {auth:JSON.parse(auth),save(){
      if(sources[key]!==src)return;
      src.token=vault.encryptString(JSON.stringify(this.auth)).toString('base64');
      commit(sources);
    }};
  }
  function client(key){
    const override=env['POLKA_'+key.toUpperCase()+'_CLIENT_ID'];
    const id=override||local[key]||(key==='yandex'?yandexClientId:undefined);
    if(key!=='google')return {id};
    if(!override&&local.googleProtected){
      try { return {id,secret:vault.decryptString(Buffer.from(local.googleProtected,'base64'))}; }
      catch { return {}; }
    }
    return {id,secret:env.POLKA_GOOGLE_CLIENT_SECRET};
  }
  const cache=item=>path.join(dir,hash(item.id+'|'+item.version+'|'+item.size)+'.book');
  const offline=item=>fs.statSync(cache(item),{throwIfNoEntry:false})?.size===item.size;
  function status(){
    return Object.entries(configs).map(([key,[label]])=>{
      const src=sources[key];
      return {key,label,ready:!!client(key).id,folder:src?.folder.name,
        books:(src?.books||[]).map(item=>({id:item.id,name:item.name,size:item.size,version:item.version,cloud:key,offline:offline(item)}))};
    });
  }
  async function collect(key,folder,connection) {
    const remote=api(key,client(key)), queue=[folder.key], visited=new Set(),books=[];
    for(const folderKey of queue){
      if(connection.folders && pending!==connection)throw new Error('Выбор отменён');
      if(visited.has(folderKey))continue;
      visited.add(folderKey);
      for(const x of await remote.list(connection,folderKey)){
        if(x.dir)queue.push(x.key);
        else if(/\.(fb2|fb2\.zip|epub)$/i.test(x.name) && Number.isSafeInteger(x.size)&&x.size>=0){
          books.push({...x,id:'cloud-'+hash(key+'|'+(x.uid||x.key))});
        }
      }
    }
    return books;
  }
  function cancel(){controller?.abort();controller=null;pending=null;challenge=null;}
  async function action(op,key,arg) {
    if(op==='status')return status();
    if(op==='cancel'){cancel();return;}
    if(!Object.hasOwn(configs,key))throw new Error('Неизвестное облако');
    const remote=api(key,client(key)),src=sources[key];
    if(op==='login'||op==='confirmCode'){
      let params,current;
      if(op==='confirmCode'){
        if(key!=='yandex'||!challenge||Date.now()>challenge.until||typeof arg!=='string'||!/^[a-zA-Z0-9._~-]{1,512}$/.test(arg))
          throw new Error('Запросите новый код Яндекса');
        current=controller;
        params={code:arg,code_verifier:challenge.verifier,grant_type:'authorization_code'};
        challenge=null;
      } else {
        cancel();
        if(!client(key).id)throw new Error('Для этого сервиса ещё не настроен вход.');
        if(!vault.isEncryptionAvailable() || (process.platform==='linux' && vault.getSelectedStorageBackend?.()==='basic_text'))throw new Error('Недоступно защищённое хранение системы');
        current=controller=new AbortController();
        params=await login(key,client(key).id,open,current.signal);
        if(current!==controller)throw new Error('Вход отменён');
        if(key==='yandex'&&params.manual){
          challenge={verifier:params.code_verifier,until:Date.now()+600000};
          return {manual:true};
        }
      }
      const auth=await remote.token(params);
      if(current!==controller)throw new Error('Вход отменён');
      pending={key,auth,folders:new Map([['root',{key:remote.root,name:configs[key][0]}]])};
      return action('browse',key,'root');
    }
    if(op==='browse'||op==='choose'){
      const p=pending,folder=p?.folders.get(arg);
      if(!folder||p.key!==key)throw new Error('Повторите вход');
      if(op==='browse'){
        const children=(await remote.list(p,folder.key)).filter(x=>x.dir);
        return children.map(x=>{const id=randomUUID();p.folders.set(id,x);return {id,name:x.name};});
      }
      const books=await collect(key,folder,p);
      if(p!==pending)throw new Error('Выбор отменён');
      commit({...sources,[key]:{folder,books,token:vault.encryptString(JSON.stringify(p.auth)).toString('base64')}});
      failures.delete(key);cancel();return status();
    }
    if(!src)throw new Error('Папка отключена');
    if(op==='disconnect'){const next={...sources};delete next[key];commit(next);return status();}
    if(op==='refresh'){
      failures.delete(key);
      const books=await collect(key,src.folder,session(key,src));
      if(sources[key]===src)commit({...sources,[key]:{...src,books}});
      return status();
    }
    const item=src.books.find(x=>x.id===arg?.id&&x.version===arg.version);
    if(!item)throw new Error('Обновите облачную папку');
    const dest=cache(item);
    if(op==='cached') {
      if(!offline(item)) throw new Error('Локальная копия недоступна');
      return fs.promises.readFile(dest);
    }
    if(op==='preview'){
      if(offline(item)||budget<128||(failures.get(key)||0)>=3)return {};
      const connection=session(key,src);
      return preview(item,async range=>{
        const n=range[1]-range[0]+1;
        if(n>budget||sources[key]!==src)throw new Error('Лимит');
        budget-=n;
        try {
          const result=await remote.read(connection,item,range);
          failures.delete(key);
          return result;
        } catch(error) {
          failures.set(key,(failures.get(key)||0)+1);
          throw error;
        }
      },budget);
    }
    if(op!=='read')throw new Error('Неизвестная команда');
    if(offline(item))return fs.promises.readFile(dest);
    if(item.size>256*1024*1024)throw new Error('Книга больше 256 МБ');
    if(!downloads.has(dest))downloads.set(dest,(async()=>{
      const data=await remote.read(session(key,src),item);
      if(sources[key]!==src || data.length!==item.size)throw new Error('Повторите загрузку');
      if(key==='yandex' && /^[a-f0-9]{64}$/i.test(item.version) && hash(data)!==item.version.toLowerCase())throw new Error('Файл изменился. Обновите список.');
      const tmp=dest+'.'+randomUUID();
      try{await fs.promises.writeFile(tmp,data,{mode:0o600}); await fs.promises.rename(tmp,dest);}
      finally{await fs.promises.unlink(tmp).catch(()=>{});}
      return data;
    })().finally(()=>downloads.delete(dest)));
    return downloads.get(dest);
  }
  return action;
}
module.exports=library;
