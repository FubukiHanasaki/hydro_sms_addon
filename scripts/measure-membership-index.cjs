'use strict';
const { MongoClient } = require('mongodb');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { performance } = require('node:perf_hooks');
require('tsx/cjs');
const { StudentService } = require('../src/service.ts');
const { ensureMembershipIndex, name } = require('./index-membership.cjs');

async function run() {
  const [action, file] = process.argv.slice(2);
  assert.ok(['compare-apply','measure'].includes(action) && require('node:path').isAbsolute(file));
  const config = JSON.parse(readFileSync(file,'utf8'));
  const client = new MongoClient(config.uri || config.url, {
    appName: 'sms-measure-membership', monitorCommands: true, serverSelectionTimeoutMS: 5000,
  });
  try {
    await client.connect();
    const db = client.db(config.name || undefined);
    const service = new StudentService(db);
    const [admin] = (await service.policy()).admins;
    assert.ok(admin && Number.isSafeInteger(admin));
    const members = db.collection('domain.user');
    const sample = await members.findOne({join:true,uid:{$gt:1}}, {projection:{uid:1}, maxTimeMS:1500});
    assert.ok(sample);
    const uid = sample.uid;
    let pipeline;
    client.on('commandStarted', ({command}) => {
      if (command.aggregate === 'sms_students' && command.pipeline?.some(x => x.$facet)) {
        pipeline = command.pipeline;
      }
    });
    const eligible = async () => {
      const queue = await db.collection('task').countDocuments({type:'judge'}, {maxTimeMS:1500});
      return queue === 0;
    };
    async function measure(label, count) {
      const results = [];
      const views = await service.filterOptions(admin);
      assert.ok(pipeline?.length);
      const sets = (await service.authorization.members(uid)).sort();
      const exp = await db.command({
        explain:{aggregate:'sms_students',pipeline,cursor:{},maxTimeMS:6000},verbosity:'executionStats',
      });
      const lookup = exp.stages.find(s=>s.$facet).$facet.domains.find(s=>s.$lookup?.from==='domain.user');
      const membership = await db.command({
        explain:{distinct:'domain.user',key:'domainId',query:{uid,join:true},maxTimeMS:2500},verbosity:'executionStats',
      });
      for (let i = 0; i < count; i++) {
        const start = performance.now();
        const v = await service.filterOptions(admin);
        results.push(Math.round((performance.now()-start)*10)/10);
        assert.ok(JSON.stringify(v) === JSON.stringify(views), 'Source results changed during sample');
      }
      const median = [...results].sort((a,b)=>a-b)[Math.floor(results.length/2)];
      console.log(JSON.stringify({
        label, stamp:new Date(), methodMs:results, median, keysExamined:membership.executionStats.totalKeysExamined,
        docsExamined:membership.executionStats.totalDocsExamined, joinedDocs:lookup.totalDocsExamined,
        joinedKeys:lookup.totalKeysExamined, fullScans:lookup.collectionScans, used:lookup.indexesUsed,
        options:[views.grades.length,views.schools.length,views.domains.length],
      }));
      return {views, sets, lookup};
    }
    if (action === 'measure') return await measure('current',3);
    assert.ok(await eligible(),'Live jobs queued');
    assert.equal((await ensureMembershipIndex(db)).status,'missing');
    const before = await measure('before',3);
    assert.ok(before.lookup.collectionScans>0,'No current scan');
    assert.ok(await eligible(),'Live jobs queued');
    const start = performance.now();
    const result = await ensureMembershipIndex(db,true);
    console.log(JSON.stringify({...result, buildMs:Math.round(performance.now()-start)}));
    const after = await measure('after',3);
    assert.ok(JSON.stringify(before.views)===JSON.stringify(after.views),'Compare filter result sets');
    assert.ok(JSON.stringify(before.sets)===JSON.stringify(after.sets),'Compare user memberships');
    assert.ok(after.lookup.indexesUsed.includes(name) && after.lookup.collectionScans===0);
    console.log('PASS: identical filter options and membership sample, indexed join');
  } finally {
    await client.close();
  }
}
run().catch(err=>{ console.error('Check failed',err.codeName||err.name,err.message?.split('\n')[0].slice(0,90)); process.exitCode=1; });
