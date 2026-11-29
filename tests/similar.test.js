import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  foldText, nameTokens, normalizeName, normalizePhone, normalizeEmail, normalizeDomain, jaroWinkler, nameSimilarity,
  profileFor, keysOf, scorePair, rankCandidates, candidateQuery, phoneSearch, soslEscape, searchTokens, mergeCandidates,
  scanQuery, blockKeys, findClusters, scoreTone,
} from '../src/lib/similar.js';

const F = (name, type = 'string', extra = {}) => ({ name, type, filterable: true, ...extra });
const REF = (name, rel, to) => F(name, 'reference', { relationshipName: rel, referenceTo: [].concat(to) });
const ACCOUNT = { fields: [F('Id', 'id'), F('Name', 'string', { nameField: true }), F('Website', 'url'), F('Phone', 'phone'), F('Fax', 'phone'),
  F('BillingCity'), REF('OwnerId', 'Owner', 'User'), F('LastModifiedDate', 'datetime'), F('CreatedDate', 'datetime')] };
const CONTACT = { fields: [F('Id', 'id'), F('PhotoUrl', 'url'), F('Name', 'string', { nameField: true }), F('FirstName'), F('LastName'), F('Email', 'email'),
  F('Phone', 'phone'), F('MobilePhone', 'phone'), REF('AccountId', 'Account', 'Account'), F('LastModifiedDate', 'datetime')] };
const LEAD = { fields: [F('Id', 'id'), F('Name', 'string', { nameField: true }), F('FirstName'), F('Email', 'email'), F('Phone', 'phone'),
  F('Company'), F('IsConverted', 'boolean'), F('LastModifiedDate', 'datetime')] };
const CASE = { fields: [F('Id', 'id'), F('CaseNumber', 'string', { nameField: true, autoNumber: true }), F('Subject'), F('SuppliedEmail', 'email')] };

test('foldText removes Turkish diacritics', () => {
  assert.equal(foldText('IŞIK Gıda ÇÖĞÜ İş'), 'isik gida cogu is');
});

test('nameTokens drops legal forms only for companies', () => {
  assert.deepEqual(nameTokens('ABC Gıda San. ve Tic. A.Ş.'), ['abc', 'gida']);
  assert.deepEqual(nameTokens('Acme Ltd. Şti.'), ['acme']);
  assert.deepEqual(nameTokens('Pyramid Construction Inc.'), ['pyramid', 'construction']);
  assert.deepEqual(nameTokens('A. Ş.'), ['as']); // nothing left → keep original tokens
  assert.deepEqual(nameTokens('Ali Ve Veli', { company: false }), ['ali', 've', 'veli']);
  assert.equal(normalizeName('Grand Hotels & Resorts Ltd'), 'grand hotels resorts');
});

test('phone / email / domain normalisation', () => {
  assert.equal(normalizePhone('+90 (532) 111-22-33'), '5321112233');
  assert.equal(normalizePhone('0532 111 22 33'), '5321112233');
  assert.equal(normalizePhone('(336) 222-7000'), '3362227000');
  assert.equal(normalizePhone('asdjasdj'), '');
  assert.equal(normalizePhone('123'), '');
  assert.equal(normalizeEmail('  Ali@Example.COM '), 'ali@example.com');
  assert.equal(normalizeEmail('nope'), '');
  assert.equal(normalizeDomain('https://www.Acme.com.tr/about?x'), 'acme.com.tr');
  assert.equal(normalizeDomain('www.burlington.com'), 'burlington.com');
  assert.equal(normalizeDomain('http://edgecomm.com:8080'), 'edgecomm.com');
  assert.equal(normalizeDomain('ali@acme.com'), 'acme.com');
  assert.equal(normalizeDomain('ali@gmail.com'), '');
  assert.equal(normalizeDomain('www.expressl&t.net'), '');
  assert.equal(normalizeDomain(''), '');
});

test('jaroWinkler known values', () => {
  assert.equal(jaroWinkler('', 'a'), 0);
  assert.equal(jaroWinkler('abc', 'abc'), 1);
  assert.ok(Math.abs(jaroWinkler('martha', 'marhta') - 0.961) < 0.001);
  assert.ok(Math.abs(jaroWinkler('dixon', 'dicksonx') - 0.813) < 0.001);
  assert.equal(jaroWinkler('abc', 'xyz'), 0);
});

test('nameSimilarity handles suffixes, order and typos', () => {
  assert.equal(nameSimilarity('Burlington Textiles Corp of America', 'Burlington Textiles Corp of America'), 1);
  assert.equal(nameSimilarity('ABC Gıda A.Ş.', 'abc gida sanayi ve ticaret ltd şti'), 1);
  assert.ok(nameSimilarity('Edge Communications', 'Communications Edge') >= 0.95);
  assert.ok(nameSimilarity('Pyramid Construction', 'Pyramd Construction') >= 0.9);
  assert.ok(nameSimilarity('GenePoint', 'sForce') < 0.6);
  assert.equal(nameSimilarity('', 'x'), 0);
  assert.ok(nameSimilarity('E2E Test Account 01', 'E2E Test Account 02') < 0.7);
  assert.ok(nameSimilarity('Şube 01', 'Şube 1') >= 0.85);
});

test('profileFor picks fields per object', () => {
  const a = profileFor('Account', ACCOUNT);
  assert.equal(a.nameKind, 'company');
  assert.deepEqual(a.phones, ['Phone', 'Fax']);
  assert.deepEqual(a.urls, ['Website']);
  assert.deepEqual(a.signals.map((s) => s.key), ['name', 'domain', 'phone']);
  assert.ok(a.fields.includes('Owner.Name') && a.fields.includes('BillingCity'));
  const c = profileFor('Contact', CONTACT);
  assert.equal(c.nameKind, 'person');
  assert.deepEqual(c.signals.map((s) => s.key), ['name', 'email', 'domain', 'phone', 'account']);
  assert.ok(c.fields.includes('Account.Name'));
  assert.deepEqual(c.urls, []);
  const l = profileFor('Lead', LEAD);
  assert.equal(l.company, 'Company');
  assert.ok(l.fields.includes('IsConverted'));
  const cs = profileFor('Case', CASE);
  assert.equal(cs.nameField, 'Subject'); // CaseNumber is an auto number
  assert.equal(cs.nameKind, 'text');
});

const acc = (Id, Name, Website, Phone, LastModifiedDate = '2024-01-01') => ({ Id, Name, Website, Phone, LastModifiedDate });

test('scorePair: Account duplicates and non-duplicates', () => {
  const p = profileFor('Account', ACCOUNT);
  const k = (r) => keysOf(r, p);
  const a = k(acc('001A', 'Burlington Textiles Corp of America', 'www.burlington.com', '(336) 222-7000'));
  const same = scorePair(a, k(acc('001B', 'Burlington Textiles Corp of America', null, '(336) 222-7000')), p);
  assert.ok(same.score >= 90, String(same.score));
  assert.equal(same.matches.find((m) => m.key === 'name').level, 'exact');
  assert.equal(same.matches.find((m) => m.key === 'domain').level, 'blank');
  const other = scorePair(a, k(acc('001C', 'GenePoint', 'www.genepoint.com', '(650) 867-3450')), p);
  assert.ok(other.score < 40, String(other.score));
  // Signals the source lacks are not counted.
  const noWeb = scorePair(k(acc('001D', 'Acme', null, null)), k(acc('001E', 'Acme A.Ş.', 'acme.com', '1234567')), p);
  assert.equal(noWeb.score, 100);
  assert.equal(noWeb.matches.find((m) => m.key === 'phone').level, 'missing');
});

test('scorePair: same e-mail is a strong signal for contacts', () => {
  const p = profileFor('Contact', CONTACT);
  const a = keysOf({ Id: '003A', Name: 'Ali Yılmaz', Email: 'ali@acme.com', AccountId: '001A', Account: { Name: 'Acme' } }, p);
  const b = keysOf({ Id: '003B', Name: 'A. Yilmaz', Email: 'ALI@acme.com', AccountId: '001B', Account: { Name: 'Other' } }, p);
  const r = scorePair(a, b, p);
  assert.ok(r.score >= 90);
  const c = keysOf({ Id: '003C', Name: 'Ali Yilmaz', Email: 'x@other.com', AccountId: '001A', Account: { Name: 'Acme' } }, p);
  const r2 = scorePair(a, c, p);
  assert.equal(r2.matches.find((m) => m.key === 'account').level, 'exact');
  assert.equal(r2.matches.find((m) => m.key === 'email').level, 'none');
  assert.ok(r2.score > 40 && r2.score < 90, String(r2.score));
  // A colleague: same account, company phone and domain, different name → capped.
  const colleague = keysOf({ Id: '003D', Name: 'Ayşe Kaya', Email: 'ayse@acme.com', AccountId: '001A', Account: { Name: 'Acme' } }, p);
  assert.ok(scorePair(a, colleague, p).score <= 50);
});

test('rankCandidates sorts by score and skips the source (15/18 ids)', () => {
  const p = profileFor('Account', ACCOUNT);
  const src = acc('001gK00001ZSUrLQAX', 'Edge Communications', 'http://edgecomm.com', '(512) 757-6000');
  const out = rankCandidates(src, [
    acc('001gK00001ZSUrL', 'Edge Communications', null, null),
    acc('001X', 'Edge Comm', null, '512.757.6000', '2023-02-01'),
    acc('001Y', 'Edge Communications', null, '(512) 757-6000'),
    acc('001Z', 'sForce', null, null),
    acc('001Y', 'dup', null, null),
  ], p, { min: 30 });
  assert.deepEqual(out.map((r) => r.record.Id), ['001Y', '001X']);
});

test('candidateQuery ORs name tokens, e-mail, domain', () => {
  const p = profileFor('Account', ACCOUNT);
  const q = candidateQuery(acc('001A', "O'Neil Gıda A.Ş.", 'https://www.oneil.com.tr', null), p);
  assert.ok(q.startsWith('SELECT Id, Name, Phone, Fax, Website'));
  assert.ok(q.includes("WHERE Id != '001A' AND ("));
  assert.ok(q.includes("Name LIKE '%Gıda%'"));
  assert.ok(q.includes("Name LIKE '%neil%'") || q.includes("Name LIKE '%O\\'Neil%'"));
  assert.ok(q.includes("Website LIKE '%oneil.com.tr%'"));
  assert.ok(q.endsWith('ORDER BY LastModifiedDate DESC LIMIT 200'));
  assert.equal(candidateQuery(acc('001A', null, null, null), p), null);
  const c = candidateQuery({ Id: '003A', Name: 'Ali Veli', Email: 'ali_v@acme.com' }, profileFor('Contact', CONTACT));
  assert.ok(c.includes("Email = 'ali_v@acme.com'"));
  assert.ok(c.includes("Email LIKE '%@acme.com'"));
  const l = candidateQuery({ Id: '00Q', Name: 'X Y', Company: 'Mega Holding' }, profileFor('Lead', LEAD));
  assert.ok(l.includes("Company LIKE '%mega%'"));
});

test('phoneSearch builds SOSL; soslEscape', () => {
  const p = profileFor('Account', ACCOUNT);
  assert.equal(phoneSearch(acc('001A', 'X', null, null), p), null);
  const s = phoneSearch(acc('001A', 'X', null, '+90 532 111 22 33'), p);
  assert.ok(s.startsWith('FIND {"5321112233"} IN PHONE FIELDS RETURNING Account(Id, Name'));
  assert.ok(s.endsWith(') LIMIT 200'));
  assert.equal(soslEscape('a-b (c)'), 'a\\-b \\(c\\)');
});

test('searchTokens, mergeCandidates, scanQuery', () => {
  assert.deepEqual(searchTokens('Grand Hotels & Resorts Ltd'), ['resorts', 'hotels', 'grand']);
  assert.deepEqual(searchTokens('AB 123'), ['ab'].filter(() => false));
  assert.deepEqual(mergeCandidates([{ Id: 1 }, { Id: 2 }], null, [{ Id: 2 }, { Id: 3 }]).map((r) => r.Id), [1, 2, 3]);
  assert.equal(scanQuery(profileFor('Case', CASE)), 'SELECT Id, Subject, SuppliedEmail FROM Case LIMIT 2000');
});

test('blockKeys and findClusters group duplicates', () => {
  const p = profileFor('Account', ACCOUNT);
  assert.ok(blockKeys(keysOf(acc('1', 'Dickenson plc', 'dickenson-consulting.com', '(785) 241-6200'), p)).includes('p:7852416200'));
  const recs = [
    acc('001A', 'Dickenson plc', 'dickenson-consulting.com', '(785) 241-6200'),
    acc('001B', 'Dickenson plc', null, '(785) 241-6200'),
    acc('001C', 'Dickenson PLC.', null, null),
    acc('001D', 'GenePoint', 'www.genepoint.com', '(650) 867-3450'),
    acc('001E', 'Grand Hotels & Resorts Ltd', 'www.grandhotels.com', '(312) 596-1000'),
    acc('001F', 'Grand Hotels and Resorts', null, '(312) 596-1000'),
  ];
  const { clusters, compared } = findClusters(recs, p, { threshold: 75 });
  assert.equal(clusters.length, 2);
  assert.deepEqual(clusters.map((c) => c.records.map((r) => r.Id).sort()), [['001A', '001B', '001C'], ['001E', '001F']].sort((a, b) => b.length - a.length));
  assert.ok(compared >= 3 && compared < 15);
  assert.equal(findClusters([], p).clusters.length, 0);
});

test('scoreTone', () => {
  assert.equal(scoreTone(90), 'danger');
  assert.equal(scoreTone(70), 'warn');
  assert.equal(scoreTone(10), '');
});
