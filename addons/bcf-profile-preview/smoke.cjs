'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict');
const mod=require('node:module').createRequire(fs.realpathSync('/usr/local/bin/hydrooj'));
const {MongoClient}=mod('mongodb');
const client=new MongoClient(require('/root/.hydro/config.json').uri,{serverSelectionTimeoutMS:5000,appName:'verify-profile-images'});
async function check(){
const db=client.db(),maxTimeMS=5000;
const https=require('node:https'),path=require('node:path'), crypto=require('node:crypto');
const bundle=JSON.parse(fs.readFileSync(path.join(__dirname,'build/manifest.json')));
const sum=x=>crypto.createHash('sha256').update(x).digest('hex');
const fetchLocal=(uri,headers={})=>new Promise((ok,bad)=>{
 const u=new URL(uri,'https://bigcodeforce.cn');
 assert.ok(u.hostname==='bigcodeforce.cn');
 const req=https.get({host:'127.0.0.1',servername:'bigcodeforce.cn',port:443,path:u.pathname+u.search,headers:{Host:'bigcodeforce.cn',...headers},timeout:8000},res=>{
  const chunks=[];res.on('data',b=>chunks.push(b));res.on('end',()=>{let x=Buffer.concat(chunks);ok({status:res.statusCode,type:res.headers['content-type'],cache:res.headers['cache-control'],vary:res.headers.vary,location:res.headers.location,size:x.length,hash:sum(x)});});res.on('error',bad);
 });
 req.on('timeout',()=>req.destroy(Error('request timeout')));req.on('error',bad);
});
const hdr={accept:'image/avif,image/webp,image/apng,image/*,*/*;q=0.8','sec-fetch-dest':'image'};
const rows=await db.collection('storage').find({_id:{$in:Object.keys(bundle)},autoDelete:null},{projection:{path:1},maxTimeMS}).toArray();
const originUrl=row=>'/file/'+row.path.split('/').slice(1).map(encodeURIComponent).join('/');
const hero=rows.filter(x=>bundle[x._id].usage==='bio').sort((a,b)=>bundle[b._id].bytes-bundle[a._id].bytes)[0];
const av=rows.filter(x=>bundle[x._id].usage==='avatar').sort((a,b)=>bundle[b._id].bytes-bundle[a._id].bytes)[0];

assert.equal(rows.length,Object.keys(bundle).length);
let total=0,before=0,after=0;
for(const x of rows) {
 const item=bundle[x._id],url=originUrl(x);
 const h=total%2 ? {...hdr,'sec-fetch-dest':'empty'}:hdr;
 const origin=await fetchLocal(url,h);
 assert.equal(origin.status,302,'file redirect');
 assert.ok(origin.vary?.includes('Accept')&&origin.vary?.includes('Sec-Fetch-Dest'),'redirect variation');
 assert.ok(origin.cache?.includes('private'),'private redirect');
 const res=await fetchLocal(origin.location,h);
 assert.equal(res.status,200,'preview response');
 assert.ok(res.type==='image/webp'&&res.hash===item.v&&res.size===item.size,'preview bytes');
 assert.ok(res.vary?.includes('Accept')&&res.vary?.includes('Sec-Fetch-Dest')&&res.cache?.includes('private'),'preview caching');
 if(x===hero||x===av){
  const original=await fetchLocal(url,{accept:'text/html,image/webp,*/*','sec-fetch-dest':'document'});
  const direct=await fetchLocal(original.location,{accept:'text/html,image/webp,*/*','sec-fetch-dest':'document'});
  const fallback=await fetchLocal(origin.location,{accept:'image/png,image/jpeg','sec-fetch-dest':'image'});
  assert.ok(direct.hash===item.orig&&fallback.hash===item.orig,'original file');
  const invalid=new URL(origin.location,'https://bigcodeforce.cn');invalid.searchParams.delete('secret');
  const denied=await fetchLocal(invalid.pathname+invalid.search,h);
  assert.ok(denied.status>=400&&denied.status<500&&denied.hash!==item.v&&denied.hash!==item.orig,'unsigned request');
  console.log('CHECK',item.usage,direct.size,res.size,denied.status);
 }
 total++;before+=item.bytes;after+=item.size;
 await new Promise(resolve=>setTimeout(resolve,85));
}
console.log('PASS',total,before,after);
}
check().catch(e=>{console.error('FAIL',e.name,e.message.split('\n')[0].slice(0,100)); process.exitCode=1}).finally(()=>client.close());
