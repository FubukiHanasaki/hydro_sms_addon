'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const os=require('node:os');
const fs=require('node:fs');
const { supportsPreview, install, readCache }=require('./index');
const accept='image/avif,image/webp,image/apng,image/*,*/*;q=0.8';

test('image requests and service worker forwarding',()=>{
  for(const dest of ['empty','image',undefined])assert.equal(supportsPreview({accept,'sec-fetch-dest':dest}),true);
});
test('no HTML, range, JSON, wildcard, or WebP opt-out',()=>{
  for(const h of [{accept,'sec-fetch-dest':'document'},{accept,range:'bytes=0-100'},
      {accept:'text/html,image/webp'},{accept:'image/avif,application/json,image/webp'},
      {accept:'image/webp;q=0.00,*/*'}, {accept:'*/*'}, {accept:'image/*'}, {}])assert.equal(supportsPreview(h),false);
});
test('post-auth hook returns a preview only for an approved source and a valid TTL',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'bcf-test-')), id='abc/0123456789abcdefghijk.png';
  const source=path.join(root,id), blob=Buffer.from('image-preview');
  fs.mkdirSync(path.dirname(source));fs.writeFileSync(source,'original-data');
  t.after(()=>{fs.unlinkSync(source);fs.rmdirSync(path.dirname(source));fs.rmdirSync(root);});
  const item={buf:blob,mtime:fs.statSync(source).mtimeMs,bytes:fs.statSync(source).size};
  const hooks={},ctx={on(name,fn){hooks[name]=fn;}};
  install(ctx,new Map([[id,item]]),root);
  async function check(target,expiry,headers,expect){
      const stream=fs.createReadStream(source);
      await new Promise((ok,no)=>stream.on('open',ok).on('error',no));
      const h={context:{vary(){}},request:{headers,query:{target,expire:expiry}},
        response:{body:stream,type:'image/png',addHeader(){}}};
      await hooks['handler/after/Storage#get'](h);
      assert.equal(h.response.type,expect?'image/webp':'image/png');
      assert.equal(h.response.body,expect?blob:stream);
      const closed=new Promise(ok=>stream.closed?ok():stream.once('close',ok));
      stream.destroy();await closed;
  }
  await check(id,Date.now()+600000,{accept},true);
  await check(id,Date.now()-300,{accept},false);
  await check(id,Date.now()+600000,{accept:'*/*'},false);
  await check('other',Date.now()+600000,{accept},false);
  fs.appendFileSync(source,'newer');
  await check(id,Date.now()+600000,{accept},false);
});
test('an incomplete preview set is ignored',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bcf-cache-'));
 const file=path.join(dir,'manifest.json');
 fs.writeFileSync(file,JSON.stringify({'abc/0123456789abcdefghijk.png':{v:'a'.repeat(64)}}));
 t.after(()=>{fs.unlinkSync(file);fs.rmdirSync(dir);});
 assert.equal(readCache(dir).size,0);
});
