'use strict';
// Offline only. The web process never handles image decoding or runs external programs.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const mod = require('node:module').createRequire(fs.realpathSync('/usr/local/bin/hydrooj'));
const {MongoClient} = mod('mongodb');
const client = new MongoClient(require('/root/.hydro/config.json').uri, {appName: 'profile-view-prepare',serverSelectionTimeoutMS:5000});
const root = '/data/file/hydro';
const out = path.join(__dirname, 'build');
const hash = b=>crypto.createHash('sha256').update(b).digest('hex');
function upright(b,start,end){
  if(start+8>end || end>b.length)return false;
  const endian=b.toString('ascii',start,start+2);
  if(!['II','MM'].includes(endian))return false;
  const u16=j=>endian==='II'?b.readUInt16LE(j):b.readUInt16BE(j);
  const u32=j=>endian==='II'?b.readUInt32LE(j):b.readUInt32BE(j);
  if(u16(start+2)!==42)return false;
  const a=start+u32(start+4);
  if(a+2>end)return false;
  const count=u16(a);
  if(a+2+12*count>end)return false;
  for(let j=a+2;j<a+2+12*count;j+=12){
    if(u16(j)===274 && (u16(j+2)!==3||u32(j+4)!==1||u16(j+8)!==1))return false;
  }
  return true;
}
function getShape(b) {
  if (b.subarray(0,8).toString('hex')==='89504e470d0a1a0a') {
    for(let i=8;i+12<=b.length;i+=12+b.readUInt32BE(i)){
      const type=b.toString('ascii',i+4,i+8);
      if(type==='acTL'||(type==='eXIf'&&!upright(b,i+8,i+8+b.readUInt32BE(i))))return null;
      if(type==='IDAT')break;
    }
    return [b.readUInt32BE(16),b.readUInt32BE(20)];
  }
  if(b[0]!==255||b[1]!==216)return null;
  for(let i=2;i+10<b.length;){
    if(b[i]!==255)break;
    const tag=b[i+1], n=b.readUInt16BE(i+2); if(n<2 || i+2+n>b.length)break;
    if(tag===225 && b.toString('ascii',i+4,i+8)==='Exif'){
      if(!upright(b,i+10,i+2+n))return null;
    }
    if([192,193,194].includes(tag))return [b.readUInt16BE(i+7),b.readUInt16BE(i+5)];
    i+=n+2;
  }
  return null;
}
async function main() {
  process.umask(0o077);
  const db=client.db();
  const docs=await db.collection('storage').find({path:/^user\/[0-9]+\/[^/]+\.(?:png|jpe?g)$/i,autoDelete:null,size:{$gte:131072,$lte:16*1024*1024}},{projection:{path:1,size:1,link:1},maxTimeMS:7000}).toArray();
  const people=await db.collection('user').find({_id:{$in:[...new Set(docs.map(x=>+x.path.split('/')[1]))]}},{projection:{avatar:1,bio:1,backgroundImage:1},maxTimeMS:4500}).toArray();
  await client.close();
  const users=new Map(people.map(x=>[x._id,x]));
  const tmp=fs.mkdtempSync('/var/tmp/bcf-viewtools-');
  const bins=['cwebp','dwebp'];
  try {
    for(const bin of bins){
      fs.copyFileSync(path.join(process.env.WEBP_BIN_DIR || '/usr/bin',bin),path.join(tmp,bin));
      fs.chmodSync(path.join(tmp,bin),0o755);
    }
    fs.chmodSync(tmp,0o711);
    function run(bin,args,bytes){
      const r=cp.spawnSync(path.join(tmp,bin),args,{input:bytes,env:{LANG:'C'},cwd:tmp,uid:65534,gid:65534,timeout:20000,maxBuffer:32*1024*1024});
      if(r.status!==0)throw Error(bin+' failed '+r.status+' '+r.stderr?.toString().slice(0,90));
      return {buf:r.stdout,stats:r.stderr.toString()};
    }
    fs.mkdirSync(out);
    const manifest={},stats={};
    for(const d of docs.sort((a,b)=>b.size-a.size)){
      const [,uid,name]=d.path.split('/'),u=users.get(+uid);
      if (!u||d.link||!(/^[a-z0-9]{3}\/[a-z0-9]{21}\.(png|jpe?g)$/i.test(d._id)))continue;
      const forms=[name,encodeURIComponent(name)].map(s=>'/file/'+uid+'/'+s);
      const bio=forms.some(t=>u.bio?.includes(t)), avatar=forms.some(t=>u.avatar==='url:'+t),bg=forms.some(t=>u.backgroundImage?.includes(t));
      if(!bio&&!avatar&&!bg)continue;
      const usage=bio?'bio':bg?'background':'avatar';
      const origin=path.join(root,d._id);
      assert.equal(fs.realpathSync(origin),origin);
      const s=fs.statSync(origin), raw=fs.readFileSync(origin);
      if(s.size!==d.size||raw.length!==d.size)throw Error('source changed');
      const shape=getShape(raw);
      if(!shape||!shape[0]||!shape[1]||shape[0]*shape[1]>30000000){ console.log('SKIP orientation/format',usage,d.size); continue; }
      const [w,h]=shape,scale=Math.min(1,(usage==='avatar'?512:1920)/Math.max(w,h));
      const nw=Math.max(1,Math.round(w*scale)),nh=Math.max(1,Math.round(h*scale));
      const resize=scale<1?['-resize',String(nw),String(nh)]:[];
      const args=['-q',usage==='avatar'?'84':'87','-m','5','-sharp_yuv','-metadata','icc','-print_ssim',...resize,'-o','-','--','-'];
      const {buf,stats:info}=run('cwebp',args,raw);
      if(buf.length>0.88*raw.length||buf.length>1400000){console.log('SKIP small savings',usage,raw.length,buf.length);continue;}
      assert.ok(buf.length>30&&buf.toString('ascii',0,4)==='RIFF'&&buf.toString('ascii',8,12)==='WEBP');
      const dec=run('dwebp',['-o','/dev/null','--','-'],buf).stats;
      if(!dec.includes(nw+' x '+nh))throw Error('round trip '+dec.slice(0,105));
      const v=hash(buf),orig=hash(raw),ssimDb=Number(info.match(/SSIM:.*Total:\s*([\d.]+)/)?.[1]);
      const fn=path.join(out,v+'.webp');
      if(!fs.existsSync(fn))fs.writeFileSync(fn,buf,{flag:'wx'});
      assert.equal(hash(fs.readFileSync(fn)),v);
      manifest[d._id]={usage,orig,v,bytes:raw.length,mtime:s.mtimeMs,size:buf.length,w,h,nw,nh,ssimDb};
      const y=stats[usage]??={n:0,before:0,after:0}; y.n++; y.before+=raw.length;y.after+=buf.length;
      if(raw.length>3000000)console.log('LARGE',usage,w,h,raw.length,nw,nh,buf.length,ssimDb);
    }
    fs.writeFileSync(path.join(out,'manifest.json'),JSON.stringify(manifest,null,2),{flag:'wx'});
    console.log('STAT',JSON.stringify(stats),'entries',Object.keys(manifest).length);
  } finally {
    for(const bin of bins)if(fs.existsSync(path.join(tmp,bin)))fs.unlinkSync(path.join(tmp,bin));
    fs.rmdirSync(tmp);
  }
}
main().catch(e=>{console.error('FAIL',String(e.message).slice(0,190),e.stack?.split('\n').filter(s=>s.includes('prepare.cjs')).slice(-2));process.exitCode=1}).finally(()=>client.close());
