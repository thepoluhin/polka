'use strict';
const http = require('node:http');
const { createHash, randomBytes } = require('node:crypto');
const configs = {
  yandex: ['Яндекс Диск', 'https://oauth.yandex.ru/authorize', 'https://oauth.yandex.ru/token', 'cloud_api:disk.read'],
  dropbox: ['Dropbox', 'https://www.dropbox.com/oauth2/authorize', 'https://api.dropboxapi.com/oauth2/token', 'files.metadata.read files.content.read'],
  google: ['Google Drive', 'https://accounts.google.com/o/oauth2/v2/auth', 'https://oauth2.googleapis.com/token', 'https://www.googleapis.com/auth/drive.readonly'],
};
const loopback = 'http://127.0.0.1:43829';
const random = () => randomBytes(32).toString('base64url');
function authorize(provider, id, open, signal) {
  const state = random(), verifier = random();
  const callback = provider === 'yandex' ? 'https://oauth.yandex.ru/verification_code' : loopback + (provider === 'google' ? '/' : '/polka');
  const url = new URL(configs[provider][1]);
  url.search = new URLSearchParams({ response_type: 'code', client_id: id, redirect_uri: callback,
    state, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    scope: configs[provider][3], ...({google:{access_type:'offline',prompt:'consent'},dropbox:{token_access_type:'offline'}}[provider] || {}) });
  if(provider==='yandex') return open(url.href).then(()=>({
    manual:true,code_verifier:verifier,grant_type:'authorization_code'
  }));
  return new Promise((resolve,reject) => {
    const server = http.createServer((req,res) => {
      res.setHeader('Connection','close');
      if (!req.url.startsWith(new URL(callback).pathname+'?')) { res.writeHead(400); res.end(); return; }
      const u = new URL('http://127.0.0.1' + req.url);
      if (req.method !== 'GET' || req.headers.host !== '127.0.0.1:43829' || u.pathname !== new URL(callback).pathname || u.searchParams.get('state') !== state) {
        res.writeHead(400); res.end(); return;
      }
      res.writeHead(200, {'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
      res.end('Вернитесь в «Полку». Эту вкладку можно закрыть.');
      const code = u.searchParams.get('code');
      if (code) resolve({code,code_verifier:verifier,redirect_uri:callback,grant_type:'authorization_code'});
      else reject(new Error('Вход отменён'));
      stop();
    });
    const timer = setTimeout(cancel, 180000);
    function stop() { clearTimeout(timer); signal.removeEventListener('abort',cancel); server.close(); }
    function cancel() { stop(); reject(new Error('Вход прерван. Попробуйте снова.')); }
    signal.addEventListener('abort',cancel,{once:true});
    server.once('error',cancel);
    server.listen(43829,'127.0.0.1',()=>open(url.href).catch(cancel));
  });
}
async function bytes(response, limit, range, size) {
  const expected = range ? range[1]-range[0]+1 : size;
  if (response.status !== (range ? 206 : 200) ||
      (range && response.headers.get('content-range') !== 'bytes '+range.join('-')+'/'+size) ||
      Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    throw new Error(range ? 'Частичное чтение недоступно' : 'Облако не вернуло файл. Обновите список или войдите снова.');
  }
  const chunks = []; let total = 0;
  for await (const block of response.body) {
    total += block.length;
    if (total > limit) throw new Error('Превышен лимит размера');
    chunks.push(block);
  }
  if (expected != null && total !== expected) throw new Error('Размер файла изменился. Обновите список.');
  return Buffer.concat(chunks);
}
function providerApi(provider, client, request = fetch) {
  const google = provider === 'google', drop = provider === 'dropbox';
  const root = google ? 'root' : drop ? '' : 'disk:/';
  const drive = 'https://www.googleapis.com/drive/v3/files';
  const disk = 'https://cloud-api.yandex.net/v1/disk/resources';
  const query = (url,params)=>url+'?'+new URLSearchParams(params);
  const post = obj=>({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(obj)});
  const json = async response=>JSON.parse((await bytes(response,8*1024*1024)).toString());
  async function token(params) {
    const data = await json(await request(configs[provider][2],{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),
      body:new URLSearchParams({client_id:client.id,...(google && client.secret ? {client_secret:client.secret}:{}),...params})}));
    if (!data.access_token) throw new Error('Войдите снова');
    return {access:data.access_token,refresh:data.refresh_token || params.refresh_token,expires:Date.now()+1000*(data.expires_in || 3600)};
  }
  async function api(session,url,opts={}) {
    const auth = session.auth;
    if (auth.expires < Date.now()+60000 && auth.refresh && provider !== 'yandex') {
      Object.assign(auth,await token({grant_type:'refresh_token',refresh_token:auth.refresh}));
      session.save?.();
    }
    return request(url,{...opts,redirect:'error',signal:AbortSignal.timeout(opts.headers?.Range ? 15000 : 90000),
      headers:{...opts.headers,Authorization:(provider==='yandex'?'OAuth ':'Bearer ')+auth.access}});
  }
  async function list(session,folder) {
    const items=[]; let cursor,offset=0;
    do {
      if (google) {
        if (!/^[\w-]+$/.test(folder)) throw new Error('Неизвестная папка');
        const page=await json(await api(session,query(drive,{q:"'"+folder+"' in parents and trashed = false",pageSize:1000,
          fields:'nextPageToken,files(id,name,mimeType,size,modifiedTime,version)',...(cursor?{pageToken:cursor}:{})})));
        for(const x of page.files) if(x.mimeType==='application/vnd.google-apps.folder'||!x.mimeType.startsWith('application/vnd.google-apps.'))
          items.push({key:x.id,name:x.name,dir:x.mimeType==='application/vnd.google-apps.folder',version:x.version,size:Number(x.size)});
        cursor=page.nextPageToken;
      } else if(drop) {
        const page=await json(await api(session,'https://api.dropboxapi.com/2/files/list_folder'+(cursor?'/continue':''),
          post(cursor?{cursor}:{path:folder})));
        for(const x of page.entries) items.push({key:x.id,name:x.name,dir:x['.tag']==='folder',size:x.size,version:x.rev});
        cursor=page.has_more && page.cursor;
      } else {
        const page=(await json(await api(session,query(disk,{path:folder,limit:500,offset}))))._embedded;
        for(const x of page.items) items.push({key:x.path,uid:x.resource_id,name:x.name,dir:x.type==='dir',size:x.size,version:x.sha256||x.modified});
        offset+=page.items.length; cursor=offset<page.total && page.items.length>0;
      }
    } while(cursor);
    return items;
  }
  async function read(session,item,range) {
    const headers=range?{Range:'bytes='+range.join('-')}:{};
    const limit=range?range[1]-range[0]+1:item.size;
    let response;
    if(google) response=await api(session,drive+'/'+encodeURIComponent(item.key)+'?alt=media',{headers});
    else if(drop) response=await api(session,'https://content.dropboxapi.com/2/files/download',{method:'POST',
      headers:{...headers,'Dropbox-API-Arg':JSON.stringify({path:item.version?'rev:'+item.version:item.key})}});
    else {
      const link=await json(await api(session,query(disk+'/download',{path:item.key})));
      const url=new URL(link.href);
      if(url.protocol!=='https:' || !/\.(yandex\.ru|yandex\.net|yandex\.com|yandexcloud\.net)$/.test(url.hostname)) throw new Error('Неизвестный адрес загрузки');
      response=await request(url,{headers,signal:AbortSignal.timeout(90000),redirect:'error'});
    }
    return bytes(response,limit,range,item.size);
  }
  return {root,list,read,token};
}
module.exports={configs,authorize,providerApi,bytes};
