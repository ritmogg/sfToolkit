import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  METADATA_READ_ALLOWLIST, SOAP_PATH, readMetadataEnvelope, parseXml, parseReadResponse, readMetadata,
  normalizeSharingRules, readSharingRules, criteriaText, principalText, sharingRulesCsv,
} from '../src/lib/metadataRead.js';

const RESPONSE = `<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns="http://soap.sforce.com/2006/04/metadata" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<soapenv:Body><readMetadataResponse><result>
<records xsi:type="SharingRules">
  <fullName>Account</fullName>
  <sharingCriteriaRules>
    <fullName>Musteriler</fullName>
    <accessLevel>Read</accessLevel>
    <accountSettings><caseAccessLevel>None</caseAccessLevel><contactAccessLevel>Read</contactAccessLevel><opportunityAccessLevel>Edit</opportunityAccessLevel></accountSettings>
    <description>Ş &amp; Ç &lt;test&gt;</description>
    <label>Müşteriler</label>
    <sharedTo><group>Satis_Ekibi</group></sharedTo>
    <booleanFilter>1 OR 2</booleanFilter>
    <criteriaItems><field>Type</field><operation>equals</operation><value>Customer</value></criteriaItems>
    <criteriaItems><field>Rating</field><operation>notEqual</operation><value></value></criteriaItems>
    <includeRecordsOwnedByAll>true</includeRecordsOwnedByAll>
  </sharingCriteriaRules>
  <sharingOwnerRules>
    <fullName>CEO_to_All</fullName>
    <accessLevel>Edit</accessLevel>
    <accountSettings><caseAccessLevel>None</caseAccessLevel><contactAccessLevel>None</contactAccessLevel><opportunityAccessLevel>None</opportunityAccessLevel></accountSettings>
    <label>CEO → herkes</label>
    <sharedTo><allInternalUsers></allInternalUsers></sharedTo>
    <sharedFrom><roleAndSubordinatesInternal>CEO</roleAndSubordinatesInternal></sharedFrom>
  </sharingOwnerRules>
</records>
<records xsi:type="SharingRules"><fullName>Book__c</fullName></records>
<records xsi:nil="true"/>
</result></readMetadataResponse></soapenv:Body></soapenv:Envelope>`;

const FAULT = `<?xml version="1.0"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"><soapenv:Body><soapenv:Fault>
<faultcode>sf:INVALID_SESSION_ID</faultcode><faultstring>INVALID_SESSION_ID: Invalid Session ID found in SessionHeader</faultstring></soapenv:Fault></soapenv:Body></soapenv:Envelope>`;

test('allowlist holds only SharingRules', () => {
  assert.deepEqual([...METADATA_READ_ALLOWLIST], ['SharingRules']);
  assert.equal(SOAP_PATH, '/services/Soap/m/62.0');
});

test('envelope escapes session and names, calls readMetadata only', () => {
  const xml = readMetadataEnvelope('00D!a<b', 'SharingRules', ['Account', 'A&B']);
  assert.match(xml, /<m:sessionId>00D!a&lt;b<\/m:sessionId>/);
  assert.match(xml, /<m:readMetadata><m:type>SharingRules<\/m:type><m:fullNames>Account<\/m:fullNames><m:fullNames>A&amp;B<\/m:fullNames><\/m:readMetadata>/);
  assert.doesNotMatch(xml, /createMetadata|updateMetadata|deleteMetadata|upsertMetadata/);
});

test('parseXml strips prefixes, decodes entities, handles self-closing and CDATA', () => {
  const doc = parseXml('<?xml version="1.0"?><a:root x:k="1 &amp; 2"><b/><c>x &lt; y &#231;<![CDATA[<raw>]]></c></a:root>');
  assert.equal(doc.name, 'root');
  assert.equal(doc.attrs.k, '1 & 2');
  assert.deepEqual(doc.children.map((c) => c.name), ['b', 'c']);
  assert.equal(doc.children[1].text, 'x < y ç<raw>');
});

test('parseReadResponse returns non-empty records and throws faults', () => {
  const records = parseReadResponse(RESPONSE);
  assert.equal(records.length, 2);
  assert.throws(() => parseReadResponse(FAULT), /INVALID_SESSION_ID/);
  assert.throws(() => parseReadResponse('<x/>'), /okunamadı/);
});

test('normalizeSharingRules: criteria and owner rules', () => {
  const [acc, book] = parseReadResponse(RESPONSE);
  const rules = normalizeSharingRules(acc);
  assert.equal(rules.length, 2);
  const [crit, owner] = rules;
  assert.equal(crit.object, 'Account');
  assert.equal(crit.type, 'criteria');
  assert.equal(crit.label, 'Müşteriler');
  assert.equal(crit.description, 'Ş & Ç <test>');
  assert.equal(crit.accessLevel, 'Read');
  assert.deepEqual(crit.extra, [{ label: 'Contact', value: 'Read' }, { label: 'Opportunity', value: 'Edit' }, { label: 'Case', value: 'None' }]);
  assert.equal(crit.target, 'Grup: Satis_Ekibi');
  assert.equal(crit.source, '1. Type eşittir "Customer" · 2. Rating eşit değil (boş) — Mantık: 1 OR 2');
  assert.equal(crit.includeAll, true);
  assert.equal(owner.type, 'owner');
  assert.equal(owner.source, 'Rol ve dahili astları: CEO');
  assert.equal(owner.target, 'Tüm dahili kullanıcılar');
  assert.deepEqual(normalizeSharingRules(book), []);
});

test('criteriaText without boolean filter joins with VE', () => {
  assert.equal(criteriaText([{ field: 'A', operation: 'greaterThan', value: '5' }, { field: 'B', operation: 'x', value: 'y' }], ''), 'A > "5" VE B x "y"');
  assert.equal(criteriaText([], ''), '');
  assert.equal(principalText([{ kind: 'guestUser', label: 'Misafir kullanıcı', name: 'Site' }]), 'Misafir kullanıcı');
});

test('readMetadata rejects non-allowlisted types without a request', async () => {
  const orig = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => { called = true; };
  try {
    await assert.rejects(readMetadata({ base: 'https://x', sid: 's' }, 'ApexClass', ['A']), /izinli değil/);
    assert.equal(called, false);
  } finally { globalThis.fetch = orig; }
});

test('readSharingRules posts to the SOAP endpoint in chunks of 10', async () => {
  const orig = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200, text: async () => RESPONSE }; };
  try {
    const names = Array.from({ length: 12 }, (_, i) => `O${i}`);
    const rules = await readSharingRules({ base: 'https://org.my.salesforce.com', sid: 'SID' }, names);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, 'https://org.my.salesforce.com/services/Soap/m/62.0');
    assert.equal(calls[0].init.method, 'POST');
    assert.equal((calls[0].init.body.match(/<m:fullNames>/g) ?? []).length, 10);
    assert.equal((calls[1].init.body.match(/<m:fullNames>/g) ?? []).length, 2);
    assert.equal(rules.length, 4);
  } finally { globalThis.fetch = orig; }
});

test('readMetadata surfaces 500 faults and 401', async () => {
  const orig = globalThis.fetch;
  try {
    globalThis.fetch = async () => ({ ok: false, status: 500, text: async () => FAULT });
    await assert.rejects(readMetadata({ base: 'b', sid: 's' }, 'SharingRules', ['A']), /INVALID_SESSION_ID/);
    globalThis.fetch = async () => ({ ok: false, status: 401, text: async () => '' });
    await assert.rejects(readMetadata({ base: 'b', sid: 's' }, 'SharingRules', ['A']), /Oturum/);
  } finally { globalThis.fetch = orig; }
});

test('sharingRulesCsv', () => {
  const rules = normalizeSharingRules(parseReadResponse(RESPONSE)[0]);
  const csv = sharingRulesCsv(rules);
  assert.equal(csv.length, 3);
  assert.equal(csv[1][0], 'Account');
  assert.equal(csv[2][4], 'Rol ve dahili astları: CEO');
});
