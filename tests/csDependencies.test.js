import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CS_TYPES } from '../src/lib/changeSet.js';
import { ENTITY_TYPES, refsText, dependencyGroups } from '../src/content/changeSetData.js';
import { DEP_TYPE_PREFIX, depPrefix, missingFromDependencies, missingDependencies } from '../src/lib/csDependencies.js';

const dep = (src, srcType, ref, refType, refName, ns = null) => ({
  MetadataComponentId: src, MetadataComponentType: srcType, MetadataComponentName: `${srcType}_${src.slice(-3)}`,
  RefMetadataComponentId: ref, RefMetadataComponentType: refType, RefMetadataComponentName: refName, RefMetadataComponentNamespace: ns,
});

test('every dependency type maps to a change set type the add queue can open', () => {
  for (const [type, prefix] of Object.entries(DEP_TYPE_PREFIX)) {
    assert.ok(CS_TYPES[prefix], `${type} → ${prefix} CS_TYPES'ta yok`);
    assert.ok(ENTITY_TYPES[prefix], `${type} → ${prefix} ENTITY_TYPES'ta yok`);
  }
});

test('depPrefix: id must match the type; standard components and names are not queueable', () => {
  assert.equal(depPrefix('CustomField', '00NgK00004vVlPZUA0'), '00N');
  assert.equal(depPrefix('ApexClass', '01pgK00000I20WDQAZ'), '01p');
  assert.equal(depPrefix('CustomObject', '01IgK000007mgqXUAQ'), '01I');
  assert.equal(depPrefix('Flow', '300gK00001XG7JnQAL'), '300');
  assert.equal(depPrefix('Flow', '301gK00001qUTm6QAG'), '301');
  assert.equal(depPrefix('Queue', '00GgK000001aaaaAAA'), '00G');
  // Standard object / field / user come by name, not id.
  assert.equal(depPrefix('StandardEntity', 'Account'), null);
  assert.equal(depPrefix('CustomField', 'Account.Name'), null);
  assert.equal(depPrefix('User', 'User'), null);
  // A known type with an unexpected id prefix is not trusted.
  assert.equal(depPrefix('CustomField', '01pgK00000I20WDQAZ'), null);
  assert.equal(depPrefix('Profile', '00egK000000AAAAAAA'), null);
  assert.equal(depPrefix('WebLink', '00bgK000000AAAAAAA'), null);
});

test('missingFromDependencies: missing, manual, skipped; in-set and flow versions resolved', () => {
  const cls = '01pgK00000I1r6LQAR';
  const flowV = '301gK00001qUTm6QAG';
  const records = [
    dep(cls, 'ApexClass', '01pgK00000I20WDQAZ', 'ApexClass', 'AccessEvaluator'),
    dep(cls, 'ApexClass', '01IgK000007mgqXUAQ', 'CustomObject', 'Book'),
    dep(flowV, 'Flow', '01IgK000007mgqXUAQ', 'CustomObject', 'Book'), // same object, second user
    dep(cls, 'ApexClass', '00NgK00004vVlPZUA0', 'CustomField', 'Active'), // in the set (18-char vs 15)
    dep(cls, 'ApexClass', 'Account', 'StandardEntity', 'Account'),
    dep(cls, 'ApexClass', 'User', 'User', 'User'),
    dep(cls, 'ApexClass', '01pgK00000I9999QAZ', 'ApexClass', 'Helper', 'acme'),
    dep(cls, 'ApexClass', '00bgK000000wl01AAA', 'WebLink', 'Account.Open_Map'),
    dep(cls, 'ApexClass', '301gK00001SUBFLOWA', 'Flow', 'Sub_Flow'),
    dep(cls, 'ApexClass', '301gK00001UNKNOWNA', 'Flow', 'Lost_Flow'),
    dep(cls, 'ApexClass', '00egK000000AAAAAAA', 'Profile', 'Admin'),
  ];
  const { missing, manual, skipped } = missingFromDependencies(records, {
    inSet: [cls, '00NgK00004vVlPZ', '300gK00001XG7Jn'],
    flowDefinition: new Map([['301gK00001SUBFL', '300gK00001SUBDEFAA']]),
  });
  assert.deepEqual(missing.map((m) => [m.prefix, m.name]), [['01p', 'AccessEvaluator'], ['01I', 'Book'], ['300', 'Sub_Flow']]);
  assert.equal(missing[2].id, '300gK00001SUBDEFAA');
  assert.deepEqual(missing[1].refs.map((r) => r.type), ['ApexClass', 'Flow']);
  assert.equal(missing[1].refs[1].label, 'Flow');
  assert.deepEqual(manual.map((m) => [m.type, m.label, m.name]), [['WebLink', 'Buton / link', 'Account.Open_Map']]);
  assert.deepEqual(skipped, { standard: 2, managed: 1, other: 2 });
});

test('a referenced flow version of a flow already in the set is not missing', () => {
  const { missing } = missingFromDependencies(
    [dep('01pgK00000I1r6LQAR', 'ApexClass', '301gK00001qUTm6QAG', 'Flow', 'F')],
    { inSet: ['300gK00001XG7JnQAL'], flowDefinition: new Map([['301gK00001qUTm6', '300gK00001XG7JnQAL']]) },
  );
  assert.equal(missing.length, 0);
});

test('refsText and dependencyGroups (target-org components last)', () => {
  const refs = [1, 2, 3, 4, 5].map((n) => ({ name: `C${n}`, label: 'Apex sınıfı' }));
  assert.equal(refsText(refs.slice(0, 2)), 'C1 (Apex sınıfı), C2 (Apex sınıfı)');
  assert.equal(refsText(refs), 'C1 (Apex sınıfı), C2 (Apex sınıfı), C3 (Apex sınıfı) +2');
  const items = [
    { id: '00NA00000000001', prefix: '00N', type: 'Alan', name: 'A.Alpha__c' },
    { id: '00NA00000000002', prefix: '00N', type: 'Alan', name: 'A.Beta__c' },
    { id: '00NA00000000003', prefix: '00N', type: 'Alan', name: 'A.Gamma__c' },
    { id: '01pA00000000001', prefix: '01p', type: 'Apex Sınıfı', name: 'X' },
  ];
  const groups = dependencyGroups(items, new Map([['00NA00000000001', 'same'], ['00NA00000000003', 'missing']]));
  assert.deepEqual(groups.map((g) => g.prefix), ['00N', '01p']);
  assert.deepEqual(groups[0].items.map((i) => i.name), ['A.Gamma__c', 'A.Beta__c', 'A.Alpha__c']);
});

test('missingDependencies queries by id in chunks of 150, flows through versions, names via componentInfo', async () => {
  const calls = [];
  const set = Array.from({ length: 160 }, (_, n) => `01pA0000000${String(n).padStart(4, '0')}`);
  set.push('300A00000000001');
  const client = {
    query: async (soql) => { calls.push(soql); return []; },
    toolingQuery: async (soql) => {
      calls.push(soql);
      if (/SELECT Id, ActiveVersionId/.test(soql)) return [{ Id: '300A00000000001', ActiveVersionId: '301A00000000001', LatestVersionId: '301A00000000002' }];
      if (/FROM MetadataComponentDependency/.test(soql)) {
        if (!/'301A00000000001'/.test(soql)) return [dep('01pA00000000000', 'ApexClass', '00NA00000000009', 'CustomField', 'Score')];
        return [
          dep('301A00000000001', 'Flow', '00NA00000000009', 'CustomField', 'Score'),
          dep('301A00000000001', 'Flow', '301B00000000001', 'Flow', 'Child'),
        ];
      }
      if (/FROM Flow WHERE Id IN/.test(soql)) return [{ Id: '301B00000000001', DefinitionId: '300B00000000001' }];
      if (/FROM CustomField/.test(soql)) return [{ Id: '00NA00000000009', DeveloperName: 'Score', NamespacePrefix: null, TableEnumOrId: 'Account', LastModifiedDate: '2026-10-01T00:00:00.000+0000', LastModifiedBy: { Name: 'Ayşe' } }];
      if (/FROM FlowDefinition/.test(soql)) throw new Error('INVALID');
      return [];
    },
  };
  const res = await missingDependencies(client, set);
  const mcd = calls.filter((c) => /MetadataComponentDependency/.test(c));
  assert.equal(mcd.length, 2);
  assert.ok(mcd.every((c) => /WHERE MetadataComponentId IN \(/.test(c)));
  assert.equal(res.queried, 163);
  const score = res.items.find((i) => i.prefix === '00N');
  assert.equal(score.name, 'Account.Score__c');
  assert.equal(score.by, 'Ayşe');
  assert.equal(score.refs.length, 2);
  // Info for the child flow failed: still listed with the dependency API's name.
  const child = res.items.find((i) => i.prefix === '300');
  assert.deepEqual([child.id, child.name, child.noInfo], ['300B00000000001', 'Child', true]);
  assert.equal(res.errors.length, 1);
  assert.equal(res.truncated, false);
});
