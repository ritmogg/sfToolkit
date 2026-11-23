import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeValidFor, picklistFields, dependencyMatrix, mergeUsage, usageSummary, countsFromAggregate, multiSampleCounts,
  recordTypeMatrix, recordTypesOf, uiApiValues, metadataValues, valueSetNameOf, standardValueSetCandidates,
  groupByQuery, valueCountQuery, outsideCountQuery, gvsUsage, csvRows, MASTER_RT,
} from '../src/lib/picklists.js';

test('decodeValidFor: real describe bitmaps (devOrg1 BillingStateCode)', () => {
  // Acre (AC) → Brazil, index 30 in BillingCountryCode values.
  assert.deepEqual(decodeValidFor('AAAAAgAA'), [30]);
  // Agrigento (AG) → Italy, index 105.
  assert.deepEqual(decodeValidFor('AAAAAAAAAAAAAAAAAEAA'), [105]);
  assert.deepEqual(decodeValidFor('gA=='), [0]);
  assert.deepEqual(decodeValidFor('wAE='), [0, 1, 15]);
  assert.deepEqual(decodeValidFor(null), []);
  assert.deepEqual(decodeValidFor(''), []);
});

const describe = {
  fields: [
    { name: 'Name', type: 'string' },
    { name: 'Country__c', label: 'Ülke', type: 'picklist', custom: true, groupable: true, filterable: true,
      picklistValues: [{ value: 'TR', label: 'Türkiye', active: true }, { value: 'DE', label: 'Almanya', active: true }, { value: 'FR', label: 'Fransa', active: true }] },
    { name: 'City__c', label: 'Şehir', type: 'picklist', custom: true, dependentPicklist: true, controllerName: 'Country__c', restrictedPicklist: true, groupable: true,
      picklistValues: [
        { value: 'IST', label: 'İstanbul', active: true, validFor: 'gA==' }, // TR
        { value: 'BER', label: 'Berlin', active: true, validFor: 'QA==' }, // DE
        { value: 'X', label: 'Her yer', active: true, validFor: '4A==' }, // TR, DE, FR
        { value: 'NONE', label: 'Hiçbiri', active: true, validFor: 'AA==' },
      ] },
    { name: 'Tags__c', label: 'Etiketler', type: 'multipicklist', custom: true, groupable: false, picklistValues: [{ value: 'a', active: true }] },
    { name: 'Flag__c', type: 'boolean' },
    { name: 'Sub__c', label: 'Alt', type: 'picklist', dependentPicklist: true, controllerName: 'Flag__c', picklistValues: [
      { value: 'Y', label: 'Y', active: true, validFor: 'QA==' }, { value: 'N', label: 'N', active: true, validFor: 'gA==' }] },
  ],
  recordTypeInfos: [
    { recordTypeId: '012A', name: 'Kurumsal', developerName: 'Corp', master: false, active: true, defaultRecordTypeMapping: true },
    { recordTypeId: '012B', name: 'Bireysel', developerName: 'Ind', master: false, active: true },
    { recordTypeId: '012C', name: 'Eski', developerName: 'Old', master: false, active: false },
    { recordTypeId: MASTER_RT, name: 'Master', developerName: 'Master', master: true, active: true },
  ],
};

test('picklistFields: types, controllers and dependents', () => {
  const f = picklistFields(describe);
  assert.deepEqual(f.map((x) => x.name), ['Country__c', 'City__c', 'Tags__c', 'Sub__c']);
  const country = f.find((x) => x.name === 'Country__c');
  assert.deepEqual(country.dependents, ['City__c']);
  const city = f.find((x) => x.name === 'City__c');
  assert.equal(city.controllerName, 'Country__c');
  assert.equal(city.restricted, true);
  assert.equal(f.find((x) => x.name === 'Tags__c').multi, true);
});

test('dependencyMatrix: picklist controller', () => {
  const ctl = describe.fields[1];
  const dep = describe.fields[2];
  const m = dependencyMatrix(ctl, dep);
  assert.deepEqual(m.controllers.map((c) => c.value), ['TR', 'DE', 'FR']);
  assert.deepEqual(m.byController.map((c) => c.values.map((v) => v.value)), [['IST', 'X'], ['BER', 'X'], ['X']]);
  assert.equal(m.rows.find((r) => r.value === 'NONE').allowed.size, 0);
});

test('dependencyMatrix: checkbox controller (index 0 = unchecked)', () => {
  const m = dependencyMatrix(describe.fields[4], describe.fields[5]);
  assert.deepEqual(m.byController.map((c) => [c.value, c.values.map((v) => v.value)]), [['false', ['N']], ['true', ['Y']]]);
});

test('countsFromAggregate + mergeUsage: orphan, inactive and unused values', () => {
  const { counts, nulls } = countsFromAggregate([
    { v: null, c: 4 }, { v: 'Energy', c: 6 }, { v: 'asdjasjd', c: 1 }, { v: 'Old', c: 2 }, { v: 'banking', c: 3 },
  ]);
  assert.equal(nulls, 4);
  const defined = [
    { value: 'Banking', label: 'Bankacılık', active: true },
    { value: 'Energy', label: 'Enerji', active: true, defaultValue: true },
    { value: 'Retail', label: 'Perakende', active: true },
  ];
  const meta = [
    { value: 'Energy', label: 'Enerji', color: '#ff0000', active: true, isDefault: true },
    { value: 'Old', label: 'Eski değer', color: null, active: false, isDefault: false },
  ];
  const rows = mergeUsage(defined, counts, meta);
  const by = Object.fromEntries(rows.map((r) => [r.value, r]));
  assert.equal(by.Banking.count, 3, 'case-insensitive match like SOQL GROUP BY');
  assert.equal(by.Energy.count, 6);
  assert.equal(by.Energy.color, '#ff0000');
  assert.equal(by.Energy.isDefault, true);
  assert.equal(by.Retail.count, 0);
  assert.equal(by.Old.status, 'inactive');
  assert.equal(by.Old.count, 2);
  assert.equal(by.asdjasjd.status, 'missing');
  assert.equal(by.asdjasjd.defined, false);
  const s = usageSummary(rows);
  assert.deepEqual(s, { defined: 4, active: 3, inactive: 1, missing: 1, unused: 1, inactiveUsed: 1, records: 12 });
});

test('mergeUsage without counts keeps count null', () => {
  const rows = mergeUsage([{ value: 'A', active: true }], null);
  assert.equal(rows[0].count, null);
  assert.equal(usageSummary(rows).unused, 0);
});

test('multiSampleCounts splits and dedupes per record', () => {
  const m = multiSampleCounts([{ T: 'a;b' }, { T: 'b;b;zz' }, { T: null }], 'T');
  assert.deepEqual([...m], [['a', 1], ['b', 2], ['zz', 1]]);
});

test('recordTypesOf + recordTypeMatrix', () => {
  const rts = recordTypesOf(describe);
  assert.deepEqual(rts.map((r) => r.id), ['012A', '012B']);
  assert.deepEqual(recordTypesOf({ recordTypeInfos: [describe.recordTypeInfos[3]] }).map((r) => r.id), [MASTER_RT]);
  const perRt = [
    { id: '012A', name: 'Kurumsal', ...uiApiValues({ values: [{ value: 'TR' }, { value: 'DE' }], defaultValue: { value: 'TR' } }) },
    { id: '012B', name: 'Bireysel', ...uiApiValues({ values: [{ value: 'DE' }], defaultValue: null }) },
    { id: '012X', name: 'Hatalı', values: null, defaultValue: null },
  ];
  const rows = recordTypeMatrix([{ value: 'TR', label: 'Türkiye' }, { value: 'DE' }, { value: 'FR' }], perRt);
  assert.deepEqual(rows[0].cells, [true, false, null]);
  assert.deepEqual(rows[0].defaults, [true, false, false]);
  assert.equal(rows[2].anywhere, false);
});

test('metadataValues: CustomField, StandardValueSet, GlobalValueSet shapes', () => {
  const cf = { valueSet: { valueSetName: null, valueSetDefinition: { value: [{ valueName: 'High', label: 'High', color: '#00FF00', default: true, isActive: null }, { valueName: 'Gone', label: 'Gone', isActive: false }] } } };
  assert.deepEqual(metadataValues(cf), [
    { value: 'High', label: 'High', color: '#00FF00', active: true, isDefault: true },
    { value: 'Gone', label: 'Gone', color: null, active: false, isDefault: false },
  ]);
  assert.equal(metadataValues({ standardValue: [{ valueName: 'Prospecting', label: 'Prospecting', default: false }] })[0].value, 'Prospecting');
  assert.equal(metadataValues({ customValue: [{ fullName: 'X', label: 'Ex' }] })[0].value, 'X');
  assert.equal(valueSetNameOf({ valueSet: { valueSetName: 'Regions' } }), 'Regions');
  assert.equal(valueSetNameOf(cf), null);
  assert.deepEqual(metadataValues(null), []);
});

test('standardValueSetCandidates', () => {
  assert.deepEqual(standardValueSetCandidates('Opportunity', 'StageName'), ['OpportunityStage', 'OpportunityStageName', 'StageName']);
  assert.deepEqual(standardValueSetCandidates('Lead', 'Status'), ['LeadStatus', 'Status']);
  assert.deepEqual(standardValueSetCandidates('Account', 'Industry'), ['Industry', 'AccountIndustry']);
});

test('SOQL builders escape values and reject bad names', () => {
  assert.equal(groupByQuery('Account', 'Industry'), 'SELECT Industry v, COUNT(Id) c FROM Account GROUP BY Industry');
  assert.equal(valueCountQuery('Idea', 'Categories', "it's", true), "SELECT COUNT() FROM Idea WHERE Categories INCLUDES ('it\\'s')");
  assert.equal(valueCountQuery('A', 'F', 'x', false), "SELECT COUNT() FROM A WHERE F = ('x')");
  assert.equal(outsideCountQuery('A', 'F', ['x', 'y']), "SELECT COUNT() FROM A WHERE F != null AND F NOT IN ('x', 'y')");
  assert.throws(() => groupByQuery('Account', 'Industry; DROP'));
});

test('gvsUsage groups by 15-char id', () => {
  const m = gvsUsage([
    { RefMetadataComponentId: '0Nt000000000001AAA', MetadataComponentId: '00N1', MetadataComponentName: 'Region', MetadataComponentType: 'CustomField' },
    { RefMetadataComponentId: '0Nt000000000001', MetadataComponentId: '00N2', MetadataComponentName: 'Area', MetadataComponentType: 'CustomField' },
  ]);
  assert.equal(m.get('0Nt000000000001').length, 2);
});

test('csvRows', () => {
  const rows = csvRows([{ label: 'A', value: 'a', status: 'missing', isDefault: false, color: null, count: 1 }], 4);
  assert.deepEqual(rows[0], { Etiket: 'A', 'API değeri': 'a', Durum: 'Tanımda yok', 'Varsayılan': '', Renk: '', 'Kayıt sayısı': 1, 'Yüzde': '25.0' });
});
