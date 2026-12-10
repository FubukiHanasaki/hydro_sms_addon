#!/usr/bin/env node
/* Copyright (C) 2026 FubukiHanasaki. AGPL-3.0-or-later. */
// Add a narrowly scoped, server-only bridge to the installed phone-auth 0.1.0.
// Default is inspection; --apply backs up the exact original before patching.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const args=process.argv.slice(2),apply=args.includes('--apply'),dir=args.find(a=>!a.startsWith('--'));
if(!dir)throw Error('Usage: node scripts/phone-activation-bridge.cjs /path/to/@hydrooj/phone-auth [--apply]');
const pkg=JSON.parse(fs.readFileSync(path.join(dir,'package.json'),'utf8'));
if(pkg.name!=='@hydrooj/phone-auth'||pkg.version!=='0.1.0')throw Error('Unsupported phone-auth package; review the adapter before applying');
const file=path.join(dir,'index.ts'),source=fs.readFileSync(file,'utf8'),marker='// SMS_ACTIVATION_BRIDGE_V1';
if(source.includes(marker)){console.log('Phone activation bridge already installed');process.exit(0);}
const anchor='    activeConfig = config;';
if(source.split(anchor).length!==2||!['sendAliyunSmsCode','verifyAliyunSmsCode','createOrUpdateSmsToken'].every(s=>source.includes('function '+s)))throw Error('Unexpected phone-auth source; no files changed');
const bridge=`
    ${marker}
    // The caller owns HTTP/session/rate limits. This event is never an HTTP API.
    (ctx.on as any)('sms/activation/phone', async (request: any) => {
        const current = getConfig(activeConfig);
        request.available = current.enabled && !!(current.testCode || (current.accessKeyId
            && current.accessKeySecret && current.signName && current.templateCode));
        if (request.action === 'status') return;
        if (!request.available) throw new SystemError('SMS authentication is not enabled');
        const phone = normalizePhone(request.phone);
        if (!/^[a-f0-9-]{36}$/.test(request.nonce || '')) throw new ValidationError('activation');
        const query = { phone, purpose: 'sms-activation', nonce: request.nonce };
        if (request.action === 'send') {
            const tid = await createOrUpdateSmsToken(getConfig(activeConfig).expireSeconds, query);
            try { await sendAliyunSmsCode(activeConfig, phone, tid); }
            catch (e) { await TokenModel.del(tid, TYPE_SMS_VERIFICATION); throw e; }
            request.result = true;
        } else if (request.action === 'verify') {
            const [doc] = await TokenModel.getMulti(TYPE_SMS_VERIFICATION, query).limit(1).toArray();
            request.result = !!doc && +new Date(doc.expireAt) > Date.now()
                && await verifyAliyunSmsCode(activeConfig, phone, request.code, doc._id);
            if (request.result) await TokenModel.del(doc._id, TYPE_SMS_VERIFICATION);
        } else throw new ValidationError('activation');
    });
`;
const next=source.replace(anchor,anchor+'\n'+bridge);
console.log(JSON.stringify({package:pkg.name,version:pkg.version,sourceSha256:crypto.createHash('sha256').update(source).digest('hex'),action:apply?'apply':'check'}));
if(apply){const backup=file+'.before-sms-activation';if(fs.existsSync(backup))throw Error('Backup already exists; inspect it before patching');fs.copyFileSync(file,backup,fs.constants.COPYFILE_EXCL);const temp=file+'.sms-activation-tmp';fs.writeFileSync(temp,next,{mode:fs.statSync(file).mode});fs.renameSync(temp,file);console.log('Installed phone activation bridge; restart Hydro to load it');}
