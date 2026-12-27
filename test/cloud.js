'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require('playwright');
const library=require('../electron/cloud');
const {bytes,configs,providerApi,authorize}=require('../electron/cloud-api');
const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'polka-cloud-'));
const vault={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};
const providers=Object.keys(configs);
const names=['Северова - Дом у реки.fb2','Morgan - The Lighthouse Keeper.epub','Классика/Ильин - Зимние письма.fb2.zip'];
const data=names.map(name=>fs.readFileSync(path.join(__dirname,'../testbooks',name)));
const stats=[0,0,0];let reads=0,blocked=false,version='1';
let expectedCode='0123456',listCalls=0;
const options={dir,vault,env:Object.fromEntries(providers.map(k=>['POLKA_'+k.toUpperCase()+'_CLIENT_ID','test'])),
  login:async key=>key==='yandex'?{manual:true,code_verifier:'private-verifier'}:{},api:key=>{
    const i=providers.indexOf(key),file=data[i];
    return {root:'r',token:async params=>{
      if(key==='yandex')assert.deepEqual(params,{code:expectedCode,code_verifier:'private-verifier',grant_type:'authorization_code'});
      return {access:'private-token'};
    },list:async(s,k)=>{
      listCalls++;
      if(blocked)throw Error('Offline');
      return k==='r'?[{key:'x',name:'Мои книги',dir:true}]:k==='x'?[{key:'y',name:'Вложенная',dir:true}]:
        [{key:'q',name:'42'+['.fb2','.epub','.fb2.zip'][i],size:file.length,version},{name:'skip.txt'}];
    },read:async(s,x,r)=>{
      if(blocked)throw Error('Offline');
      if(!r){reads++;return file;}
      stats[i]+=r[1]-r[0]+1;
      return file.subarray(r[0],r[1]+1);
    }};
  }};
async function transport(){
  let stopped=false;
  await assert.rejects(bytes(new Response(new ReadableStream({cancel(){stopped=true;}})),4,[0,3],100));
  assert.ok(stopped);
  await assert.rejects(bytes(new Response('abc',{status:206,headers:{'Content-Range':'bytes 0-3/10'}}),4,[0,3],10));
  for(const key of providers){
    const auth=await authorize(key,'demo',async url=>{
      const q=new URL(url).searchParams;
      assert.equal(q.get('code_challenge_method'),'S256');
      if(key==='yandex'){
        assert.equal(q.get('redirect_uri'),'https://oauth.yandex.ru/verification_code');
        assert.equal(q.get('scope'),'cloud_api:disk.read');return;
      }
      const back=q.get('redirect_uri')+'?code=test&state=';
      assert.equal((await fetch(back+'wrong')).status,400);
      await fetch(back+q.get('state'));
    },new AbortController().signal);
    assert.ok(auth.code_verifier.length>42);
    const remote=providerApi(key,{id:'test'},async(url,opts)=>{
      if(String(url).includes('/resources/download?'))return Response.json({href:'https://downloader.disk.yandex.ru/example'});
      assert.equal(opts.headers.Range,'bytes=2-4');
      if(key==='yandex')assert.equal(opts.headers.Authorization,undefined);
      return new Response('abc',{status:206,headers:{'content-range':'bytes 2-4/100'}});
    });
    assert.equal((await remote.read({auth:{access:'abc'}},{key:'x',size:100},[2,4])).toString(),'abc');
    let count=0;
    const api=providerApi(key,{id:'test'},async(url,opts)=>{
      assert.match(opts.headers.Authorization,/abc$/);
      count++;
      const entry={name:'42.fb2',size:100,id:'123',mimeType:'application/octet-stream',path:'disk:/42.fb2'};
      return Response.json(key==='google'?{files:[entry],nextPageToken:count===1?'more':null}:
        key==='dropbox'?{entries:[entry],has_more:count===1,cursor:'more'}:{_embedded:{items:[entry],total:2}});
    });
    assert.equal((await api.list({auth:{access:'abc'}},api.root)).length,2);
  }
}
(async()=>{
  await transport();
  if(process.platform==='win32'){
    const temp=path.join(dir,'google-import');
    fs.mkdirSync(temp);
    const incoming=path.join(temp,'google-desktop.json');
    const installed={client_id:'demo.apps.googleusercontent.com',project_id:'polka-reader',client_secret:'test-only'};
    fs.writeFileSync(incoming,JSON.stringify({installed}));
    fs.writeFileSync(path.join(temp,'clients.json'),JSON.stringify({dropbox:'mock'}));
    const imported=library({dir:temp,env:{},vault});
    assert.deepEqual((await imported('status')).map(s=>s.ready),[true,true,true]);
    assert.equal(fs.existsSync(incoming),false);
    assert.ok(!fs.readFileSync(path.join(temp,'clients.json'),'utf8').includes('test-only'));
    assert.equal((await library({dir:temp,env:{},vault})('status'))[2].ready,true);
  }
  let action=library(options);
  assert.deepEqual(await action('login','yandex'),{manual:true});
  await action('cancel');
  await assert.rejects(action('confirmCode','yandex','0123456'));
  const b=await chromium.launch();
  try{
    const p=await b.newPage();p.setDefaultTimeout(8000);
    const errors=[];p.on('pageerror',e=>errors.push(e.message));
    await p.exposeFunction('callCloud',async(...args)=>{
      const result=await action(...args);
      if(JSON.stringify(result)?.includes('private-token'))throw Error('credential exposed');
      return result===undefined?null:JSON.parse(JSON.stringify(result),(key,x)=>x?.type==='Buffer'?x.data:x);
    });
    await p.addInitScript(()=>{window.shelf={cloud:window.callCloud,initialFile:async()=>null,onOpenFile(){},setTheme(){},
      pickFolder:async()=>'/local',scan:async()=>[{name:'local.fb2',path:'/local/local.fb2',size:123,mtime:1}],
      read:async()=>new TextEncoder().encode('<FictionBook><body><section><p>Local</p></section></body></FictionBook>')}});
    const configured=action;
    action=library({dir:path.join(dir,'clean'),env:{},vault});
    const clean=(await action('status')).filter(s=>s.ready).map(s=>s.key);
    console.log('Fresh profile',clean);
    assert.deepEqual(clean,['yandex']);
    await p.goto(pathToFileURL(path.resolve(__dirname,'../dist/app/index.html')).href);
    await p.click('#cloud-empty');
    await p.locator('#cloud-list button').first().waitFor();
    assert.equal(await p.locator('#cloud-list strong').count(),clean.length);
    assert.equal(await p.getByText('Войти и выбрать папку',{exact:true}).count(),clean.length);
    await p.getByText('Яндекс Диск',{exact:true}).waitFor();
    await p.click('#cloud-close');
    action=configured;
    await p.locator('#btn-folder-empty').waitFor();
    for(let i=0;i<3;i++){
      await p.click(i?'#cloud-open':'#cloud-empty');
      await p.getByText('Войти и выбрать папку',{exact:true}).first().click();
      if(!i){
        const code=p.getByPlaceholder('Код Яндекса');
        const confirm=p.getByText('Подтвердить код');
        for(const invalid of ['   ','https://example.org/','x'.repeat(513)]){
          await code.fill(invalid);
          assert.ok(await confirm.isDisabled());
        }
        for(const fake of ['012345','01234567','Demo-123']){
          expectedCode=fake;
          await code.fill(' \u200b'+fake+' ');
          await confirm.click();
          await p.getByText('Мои книги',{exact:true}).waitFor();
          await p.getByText('К списку облаков',{exact:true}).click();
          await p.getByText('Войти и выбрать папку',{exact:true}).first().click();
        }
        expectedCode='0123456';
        await code.fill('012 3456');
        await code.press('Enter');
      }
      await p.getByText('Мои книги',{exact:true}).click();
      await p.getByText('Вложенная',{exact:true}).waitFor();
      await p.getByText('Подключить эту папку с подпапками',{exact:true}).click();
      await p.waitForFunction(n=>document.querySelectorAll('#grid .cloud-mark').length===n,i+1);
      await p.waitForFunction(n=>Object.values(window.__polka.L.metas).filter(x=>x.partial).length===n,i+1);
    }
    const meta=await p.evaluate(()=>Object.values(window.__polka.L.metas).map(m=>[m.title,m.authors,!!m.cover]));
    console.log(meta,stats);assert.ok(meta.every(m=>m[0]&&m[0]!=='42'&&m[1].length));
    assert.equal(reads,0);assert.ok(stats.every((n,i)=>n>0&&n<=data[i].length*.45));
    const epub=p.locator('[data-book-name="42.epub"]');
    await epub.click({button:'right'});
    p.once('dialog',d=>d.dismiss());
    await p.getByText('Уточнить данные…',{exact:true}).click();
    assert.equal(reads,0);
    await epub.click({button:'right'});
    p.once('dialog',d=>d.accept());
    await p.getByText('Уточнить данные…',{exact:true}).click();
    await p.waitForFunction(()=>window.__polka.L.entries.some(e=>e.offline&&e.cloud==='dropbox'));
    assert.equal(reads,1);
    await p.click('#btn-lib-settings');await p.click('#btn-folder');
    await p.waitForFunction(()=>window.__polka.L.entries.length===4);
    await p.keyboard.press('Escape');
    await p.locator('[data-book-name="42.fb2"]').click();
    await p.waitForFunction(()=>window.__polka.R.book?.title==='Дом у реки');
    assert.equal(reads,2);
    const beforeReload=listCalls;
    blocked=true;action=library(options);await p.reload();
    await p.waitForFunction(()=>window.__polka.L.entries.some(e=>e.offline));
    await p.evaluate(()=>window.__polka.openEntry(window.__polka.L.entries.find(e=>e.offline)));
    assert.equal(await p.evaluate(()=>window.__polka.R.book.title),'Дом у реки');
    assert.equal(reads,2);
    assert.equal(listCalls,beforeReload);
    await assert.rejects(action('refresh','yandex'));
    assert.ok((await action('status'))[0].books[0].offline);
    blocked=false;version='2';await action('refresh','yandex');
    assert.ok(!(await action('status'))[0].books[0].offline);
    await action('disconnect','yandex');assert.equal((await action('status'))[0].books.length,0);
    assert.deepEqual(errors,[]);console.log('Cloud library OK');
  }finally{await b.close();fs.rmSync(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
