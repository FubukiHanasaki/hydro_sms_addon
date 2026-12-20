'use strict';
// Register or remove this exact addon only. No service control and no DB writes.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {readCache} = require('./index');
const mode = process.argv[2];
const backup = process.argv[3];
assert.ok(['enable','disable'].includes(mode) && backup && path.isAbsolute(backup));
const dir = fs.realpathSync(__dirname);
const filename = '/root/.hydro/addon.json';
const old = fs.readFileSync(filename,'utf8');
const list = JSON.parse(old);
assert.ok(Array.isArray(list));
if(mode==='enable') {
    assert.ok(!list.includes(dir));
    const size = readCache(path.join(dir,'build')).size;
    assert.ok(size>0);
    console.log('previews',size);
    list.push(dir);
} else {
    assert.equal(list.filter(item=>item===dir).length,1);
    list.splice(list.indexOf(dir),1);
}
fs.writeFileSync(backup,old,{mode:0o600,flag:'wx'});
const pending = filename+'.preview-'+process.pid;
fs.writeFileSync(pending,JSON.stringify(list,null,2)+'\n',{mode:0o600,flag:'wx'});
assert.ok(fs.readFileSync(filename,'utf8')===old);
fs.renameSync(pending,filename);
console.log('registration',mode);
