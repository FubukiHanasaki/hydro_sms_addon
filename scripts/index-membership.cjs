#!/usr/bin/env node
// AGPL-3.0-or-later
// One-time, additive migration for Hydro's shared domain.user collection.
// Check: node scripts/index-membership.cjs check /absolute/path/to/hydro/config.json
// Apply: node scripts/index-membership.cjs apply /absolute/path/to/hydro/config.json
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { MongoClient } = require('mongodb');
const name = 'sms_uid_join_domain_v1';
const key = { uid: 1, join: 1, domainId: 1 };
const matches = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function ensureMembershipIndex(db, apply = false) {
  const collection = db.collection('domain.user');
  const before = await collection.indexes();
  if (!before.some(i => i.unique && matches(i.key, { domainId: 1, uid: 1 }))) {
    throw new Error('Expected the existing Hydro domain membership index.');
  }
  const named = before.find(i => i.name === name);
  const current = named || before.find(i => matches(i.key, key));
  if (current) {
    if (!matches(current.key, key) || current.unique || current.hidden || current.sparse
      || current.partialFilterExpression || current.collation) {
      throw new Error('Conflicting membership index. No changes made.');
    }
    return { status: 'present', name: current.name };
  }
  if (!apply) return { status: 'missing', name };
  await collection.createIndex(key, { name, maxTimeMS: 30000 });
  const after = await collection.indexes();
  if (!after.some(i => i.name === name && matches(i.key, key))
    || !before.every(old => after.some(i => matches(i, old)))) {
    throw new Error('Review index catalog after migration.');
  }
  return { status: 'created', name };
}

async function main() {
  const [action, file] = process.argv.slice(2);
  if (!['check', 'apply'].includes(action) || !file || !path.isAbsolute(file)) {
    throw new Error('Expected check|apply and an absolute Hydro configuration path.');
  }
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  const client = new MongoClient(config.uri || config.url, {
    appName: 'sms-membership-index', serverSelectionTimeoutMS: 5000,
  });
  try {
    await client.connect();
    console.log(JSON.stringify(await ensureMembershipIndex(client.db(config.name || undefined), action === 'apply')));
  } finally {
    await client.close();
  }
}

module.exports = { ensureMembershipIndex, key, name };
if (require.main === module) main().catch(error => {
  console.error('Index operation failed', error.codeName || error.name);
  process.exitCode = 1;
});
