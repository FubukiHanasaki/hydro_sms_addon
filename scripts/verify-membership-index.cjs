// AGPL-3.0-or-later
// Run only against a fresh, isolated disposable MongoDB. No live credentials or data.
'use strict';
const assert = require('node:assert/strict');
const { MongoClient } = require('mongodb');
require('tsx/cjs');
const { StudentService } = require('../src/service.ts');
const { ensureMembershipIndex } = require('./index-membership.cjs');

async function test() {
  const client = new MongoClient('mongodb://127.0.0.1:37192/sms_membership_synthetic', { monitorCommands: true, serverSelectionTimeoutMS: 2500 });
  try {
    await client.connect();
    const db = client.db();
    assert.equal((await db.listCollections().toArray()).length, 0);
    const users = db.collection('domain.user');
    const people = Array.from({ length: 497 }, (_, i) => ({
      _id: 's' + i, hydroUid: i + 1, basic: { grade: 'G' + i % 9, school: 'S' + i % 20 },
    }));
    const domains = Array.from({ length: 48 }, (_, i) => ({ _id: 'd' + i, name: 'Class' + i }));
    const memberships = Array.from({ length: 2638 }, (_, n) => ({
      uid: 1 + n % 1100, domainId: 'd' + (n % 48), join: n % 13 !== 0,
    }));
    memberships.push({ uid: 5002, domainId: 'd1', join: true }, { uid: 5003, domainId: 'd1', join: true });
    await users.createIndex({ domainId: 1, uid: 1 }, { name: 'uid', unique: true });
    await users.createIndex({ domainId: 1, rp: -1, uid: 1 }, { name: 'rp' });
    await users.insertMany(memberships);
    await db.collection('domain').insertMany(domains);
    await db.collection('sms_students').insertMany(people);
    await db.collection('sms_policy').insertOne({ _id: 'global', admins: [5001], grants: [], revision: 1 });
    await db.collection('sms_classes').insertOne({ domainId: 'd1', teacherUids: [5002,5003] });
    await db.collection('sms_teachers').insertOne({ hydroUid: 5003, basic: { status: '离职' } });
    const service = new StudentService(db);
    await service.init();
    assert.equal(await service.authorization.departed(5003), true);
    const actors = [5001, 5002, 5003, 5004, 2];
    async function snapshot() {
      const views = [];
      for (const id of actors) views.push(await service.filterOptions(id));
      assert.equal(views[0].domains.length, 48);
      assert.ok(views[1].domains.length > 0 && views[1].domains.length < 48);
      assert.equal(views[2].domains.length, 0);
      assert.equal(views[3].domains.length, 0);
      assert.ok(views[4].domains.length > 0 && views[4].domains.length < 48);
      const sets = [];
      for (const uid of [1, 2, 30, 5002, 5003, 5004]) {
        const ids = (await service.authorization.members(uid)).sort();
        assert.deepEqual(ids, memberships.filter(x => x.uid === uid && x.join).map(x => x.domainId).sort());
        sets.push(ids);
      }
      return { views, sets };
    }
    let pipeline;
    client.on('commandStarted', ({ command }) => {
      if (command.aggregate === 'sms_students' && command.pipeline?.some(x => x.$facet)) {
        pipeline = command.pipeline;
      }
    });
    async function measure(stage) {
      const times = [];
      for (let i = 0; i < 5; i++) {
        const start = performance.now();
        await service.filterOptions(5001);
        times.push(Math.round((performance.now() - start) * 10) / 10);
      }
      const exp = await db.command({
        explain: { aggregate: 'sms_students', pipeline, cursor: {} }, verbosity: 'executionStats',
      });
      const facet = exp.stages.find(s => s.$facet).$facet;
      const lookup = facet.domains.find(s => s.$lookup?.from === 'domain.user');
      const members = await db.command({
        explain: { distinct: 'domain.user', key: 'domainId', query: { uid: 2, join: true } },
        verbosity: 'executionStats',
      });
      const metrics = {
        phase: stage,
        medianMs: times.sort((a,b) => a - b)[2],
        membershipScans: members.executionStats.totalDocsExamined,
        membershipKeys: members.executionStats.totalKeysExamined,
        joinedDocs: lookup.totalDocsExamined, joinedKeys: lookup.totalKeysExamined,
        fullScans: lookup.collectionScans, indexes: lookup.indexesUsed,
      };
      console.log(JSON.stringify(metrics));
      return metrics;
    }
    const before = await snapshot();
    const slow = await measure('before');
    assert.equal((await ensureMembershipIndex(db)).status, 'missing');
    assert.equal((await ensureMembershipIndex(db, true)).status, 'created');
    assert.equal((await ensureMembershipIndex(db, true)).status, 'present');
    const after = await snapshot();
    assert.deepEqual(before, after);
    const fast = await measure('after');
    assert.ok(fast.membershipScans < slow.membershipScans);
    assert.equal(fast.fullScans, 0);
    assert.ok(fast.joinedDocs < slow.joinedDocs);
    assert.ok(fast.indexes.includes('sms_uid_join_domain_v1'));
    assert.equal(await users.countDocuments(), 2640);
    console.log('PASS: 5 access scenarios, 6 membership sets, idempotent migration');
  } finally { await client.close(); }
}
test().catch(err => { console.error(err); process.exitCode = 1; });
