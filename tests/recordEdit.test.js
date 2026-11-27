import test from 'node:test';
import assert from 'node:assert/strict';
import {
  notEditableReason, isEditable, toInput, parseNumber, parseInput, buildChanges,
  checkUpdate, updateBody, resultError, recordStamp,
} from '../src/lib/recordEdit.js';

const F = (o) => ({ updateable: true, nillable: true, label: o.name, ...o });
const fields = [
  F({ name: 'Name', type: 'string', length: 10, nillable: false }),
  F({ name: 'Amount__c', type: 'currency', scale: 2 }),
  F({ name: 'Count__c', type: 'int' }),
  F({ name: 'Close__c', type: 'date' }),
  F({ name: 'When__c', type: 'datetime' }),
  F({ name: 'Flag__c', type: 'boolean', nillable: false }),
  F({ name: 'Stage__c', type: 'picklist', restrictedPicklist: true, picklistValues: [{ value: 'A', active: true }, { value: 'B', active: false }] }),
  F({ name: 'Tags__c', type: 'multipicklist', restrictedPicklist: true, picklistValues: [{ value: 'x' }, { value: 'y' }] }),
  F({ name: 'OwnerId', type: 'reference' }),
  F({ name: 'Mail__c', type: 'email' }),
  F({ name: 'Formula__c', type: 'string', calculated: true }),
  F({ name: 'CreatedDate', type: 'datetime', updateable: false }),
  F({ name: 'Addr', type: 'address' }),
  F({ name: 'Secret__c', type: 'encryptedstring' }),
];
const by = Object.fromEntries(fields.map((f) => [f.name, f]));

test('notEditableReason: salt-okunur, formül, şifreli ve desteklenmeyen türler', () => {
  assert.equal(isEditable(by.Name), true);
  assert.match(notEditableReason(by.CreatedDate), /güncellenemez/);
  assert.match(notEditableReason(by.Formula__c), /Formül/);
  assert.match(notEditableReason(by.Secret__c), /Şifreli/);
  assert.match(notEditableReason(by.Addr), /address/);
});

test('parseNumber: Türkçe ve API biçimi', () => {
  assert.equal(parseNumber('1.234,5'), 1234.5);
  assert.equal(parseNumber('1234.5'), 1234.5);
  assert.equal(parseNumber('-3'), -3);
  assert.ok(Number.isNaN(parseNumber('12a')));
});

test('parseInput: türlere göre doğrulama', () => {
  assert.deepEqual(parseInput(by.Amount__c, '10,25'), { value: 10.25 });
  assert.match(parseInput(by.Amount__c, '1,234').error, /ondalık/);
  assert.match(parseInput(by.Count__c, '1,5').error, /Tam sayı/);
  assert.deepEqual(parseInput(by.Close__c, '2026-11-27'), { value: '2026-11-27' });
  assert.match(parseInput(by.Close__c, '27.11.2026').error, /YYYY/);
  assert.match(parseInput(by.Name, '').error, /Zorunlu/);
  assert.match(parseInput(by.Name, '12345678901').error, /En fazla 10/);
  assert.deepEqual(parseInput(by.Amount__c, ''), { value: null });
  assert.deepEqual(parseInput(by.Flag__c, false), { value: false });
  assert.deepEqual(parseInput(by.Stage__c, 'A'), { value: 'A' });
  assert.match(parseInput(by.Stage__c, 'B').error, /Listede/);
  assert.deepEqual(parseInput(by.Tags__c, 'x; y;x'), { value: 'x;y' });
  assert.match(parseInput(by.Tags__c, 'x;z').error, /z/);
  assert.match(parseInput(by.OwnerId, '005abc').error, /ID/);
  assert.match(parseInput(by.Mail__c, 'a@b').error, /e-posta/);
  assert.equal(parseInput(by.When__c, '2026-11-27T10:30').value, new Date('2026-11-27T10:30').toISOString());
});

test('toInput: datetime yerel saat, boolean, boş', () => {
  const iso = new Date(2026, 10, 27, 9, 5).toISOString();
  assert.equal(toInput(by.When__c, iso), '2026-11-27T09:05');
  assert.equal(toInput(by.Flag__c, true), true);
  assert.equal(toInput(by.Amount__c, null), '');
  assert.equal(toInput(by.Amount__c, 12.5), '12.5');
});

test('buildChanges: yalnızca değişen alanlar; dokunulmamış datetime gönderilmez', () => {
  const record = { Name: 'Eski', Amount__c: 5, When__c: '2026-11-27T10:30:45.000+0000', Flag__c: false };
  const edits = {
    Name: 'Yeni',
    Amount__c: '5',
    When__c: toInput(by.When__c, record.When__c),
    Flag__c: true,
    Count__c: 'abc',
    CreatedDate: '2026-01-01T00:00',
    Unknown__c: 'x',
  };
  const { changes, errors, values } = buildChanges(fields, record, edits);
  assert.deepEqual(values, { Name: 'Yeni', Flag__c: true });
  assert.deepEqual(changes.map((c) => [c.name, c.from, c.to]), [['Flag__c', false, true], ['Name', 'Eski', 'Yeni']]);
  assert.deepEqual(errors.map((e) => e.name).sort(), ['Count__c', 'CreatedDate']);
});

test('checkUpdate: geçersiz ad, düzenlenemez alan ve araya giren değişiklik reddedilir', () => {
  const describe = { name: 'Account', fields };
  const current = { SystemModstamp: '2026-11-27T10:00:00.000+0000' };
  const ok = { sobject: 'Account', id: '001000000000001AAA', values: { Name: 'x' }, loadedStamp: recordStamp(current) };
  assert.equal(checkUpdate(ok, describe, current), '');
  assert.match(checkUpdate({ ...ok, id: '001; DROP' }, describe, current), /Geçersiz/);
  assert.match(checkUpdate({ ...ok, sobject: 'Contact' }, describe, current), /Nesne/);
  assert.match(checkUpdate({ ...ok, values: {} }, describe, current), /Değişiklik yok/);
  assert.match(checkUpdate({ ...ok, values: { CreatedDate: 'x' } }, describe, current), /güncellenemez/);
  assert.match(checkUpdate({ ...ok, values: { Nope: 1 } }, describe, current), /yok/);
  assert.match(checkUpdate(ok, describe, { SystemModstamp: '2026-11-27T10:05:00.000+0000' }), /değiştirildi/);
  assert.match(checkUpdate({ ...ok, loadedStamp: null }, describe, current), /değiştirildi/);
});

test('updateBody ve resultError', () => {
  assert.deepEqual(updateBody('Account', '001x', { Name: 'a' }), {
    allOrNone: true, records: [{ attributes: { type: 'Account' }, Id: '001x', Name: 'a' }],
  });
  assert.equal(resultError([{ id: '001', success: true, errors: [] }]), '');
  assert.equal(resultError([{ success: false, errors: [{ statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: 'Hata', fields: ['Name'] }] }]),
    'Name: Hata (FIELD_CUSTOM_VALIDATION_EXCEPTION)');
  assert.match(resultError(null), /anlaşılamadı/);
});

import { picklistOptions, sameValue, invalidChoice } from '../src/lib/recordEdit.js';

const ui = {
  values: [
    { value: 'Gold', label: 'Altın', validFor: [0] },
    { value: 'Silver', label: 'Gümüş', validFor: [0, 1] },
    { value: 'Bronze', label: 'Bronz', validFor: [1] },
  ],
  controllerValues: { Retail: 0, Wholesale: 1 },
};

test('picklistOptions: kayıt tipi değerleri (UI API), yoksa describe', () => {
  const plain = { type: 'picklist', picklistValues: [{ value: 'A', label: 'a' }, { value: 'B', active: false }] };
  assert.deepEqual(picklistOptions(plain, null, null), { options: [{ value: 'A', label: 'a' }], waitingFor: null });
  const rtOnly = { values: [{ value: 'X', label: 'x', validFor: [] }], controllerValues: {} };
  assert.deepEqual(picklistOptions(plain, rtOnly, null).options, [{ value: 'X', label: 'x' }]);
});

test('picklistOptions: bağımlı picklist kontrol alanına göre süzülür', () => {
  const dep = { type: 'picklist', dependentPicklist: true, controllerName: 'Channel__c' };
  assert.deepEqual(picklistOptions(dep, ui, 'Retail').options.map((o) => o.value), ['Gold', 'Silver']);
  assert.deepEqual(picklistOptions(dep, ui, 'Wholesale').options.map((o) => o.value), ['Silver', 'Bronze']);
  assert.deepEqual(picklistOptions(dep, ui, null), { options: [], waitingFor: 'Channel__c' });
  assert.deepEqual(picklistOptions(dep, ui, 'Unknown').options, []);
  const byBool = { values: [{ value: 'Y', validFor: [1] }], controllerValues: { false: 0, true: 1 } };
  assert.deepEqual(picklistOptions(dep, byBool, true).options.map((o) => o.value), ['Y']);
  assert.deepEqual(picklistOptions(dep, byBool, false).options, []);
});

test('sameValue ve invalidChoice', () => {
  assert.equal(sameValue({ type: 'multipicklist' }, 'b;a', 'a;b'), true);
  assert.equal(sameValue({ type: 'currency' }, 5, 5), true);
  assert.equal(sameValue({ type: 'string' }, null, undefined), true);
  assert.equal(sameValue({ type: 'string' }, 'x', null), false);
  assert.equal(invalidChoice({ type: 'picklist' }, 'Bronze', ['Gold', 'Silver']), 'Bu kayıt tipi / kontrol alanı için geçerli değil: Bronze');
  assert.equal(invalidChoice({ type: 'multipicklist' }, 'Gold;Silver', ['Gold', 'Silver']), '');
  assert.equal(invalidChoice({ type: 'picklist' }, 'Bronze', undefined), '');
});

test('buildChanges: izinli değer listesi ve sıra farkı olan çoklu seçim', () => {
  const fs = [
    { name: 'Tier__c', label: 'Tier', type: 'picklist', updateable: true, nillable: true, picklistValues: [] },
    { name: 'Tags__c', label: 'Tags', type: 'multipicklist', updateable: true, nillable: true, picklistValues: [] },
  ];
  const rec = { Tier__c: 'Gold', Tags__c: 'a;b' };
  const r = buildChanges(fs, rec, { Tier__c: 'Bronze', Tags__c: 'b;a' }, { Tier__c: ['Gold', 'Silver'] });
  assert.deepEqual(r.values, {});
  assert.match(r.errors[0].error, /Bronze/);
});

test('buildChanges: kontrol alanı değişince uymayan bağımlı değer hata verir', () => {
  const fs = [
    { name: 'Channel__c', label: 'Channel', type: 'picklist', updateable: true, nillable: true, picklistValues: [] },
    { name: 'Tier__c', label: 'Tier', type: 'picklist', updateable: true, nillable: true, controllerName: 'Channel__c', dependentPicklist: true, picklistValues: [] },
  ];
  const rec = { Channel__c: 'Retail', Tier__c: 'Gold' };
  const bad = buildChanges(fs, rec, { Channel__c: 'Wholesale' }, { Tier__c: ['Silver', 'Bronze'] });
  assert.deepEqual(bad.errors.map((e) => e.name), ['Tier__c']);
  assert.match(bad.errors[0].error, /Channel/);
  const open = buildChanges(fs, rec, { Channel__c: 'Wholesale', Tier__c: 'Gold' }, { Tier__c: ['Silver', 'Bronze'] });
  assert.deepEqual(open.errors.map((e) => e.name), ['Tier__c']);
  const ok = buildChanges(fs, rec, { Channel__c: 'Wholesale', Tier__c: 'Silver' }, { Tier__c: ['Silver', 'Bronze'] });
  assert.deepEqual([ok.errors.length, ok.values], [0, { Channel__c: 'Wholesale', Tier__c: 'Silver' }]);
});
