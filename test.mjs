// SPDX-License-Identifier: MIT
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {indexContacts, pendingRequests, closeRequest, scanPages} from './index.mjs';

const main = 'first.last@example.invalid';
const alt = 'alternate@example.invalid';
const old = 'previous@example.invalid';
const other = 'other@example.invalid';
const contact = {email: main, aliases: [alt, old], blocked: false};
const {draft, status} = indexContacts([contact]);
const input = {email: main, account: 'box-1', drafts: [], complete: true};
const held = {email: main, account: 'box-1', id: 'd1'};
const check = (drafts, options) => draft({...input, drafts, ...options});

test('the index uses snapshots and does not mutate contacts', () => {
  const row = {...contact, aliases: [alt]};
  const first = indexContacts([row]);
  row.aliases.push(old);
  row.blocked = true;
  assert.equal(first.status(old), 'unknown');
  assert.equal(first.status(main), 'known');
  assert.equal(indexContacts([row]).status(main), 'blocked');
});

test('comparison preserves dots and plus tags', () => {
  assert.equal(status(' FIRST.LAST@EXAMPLE.INVALID '), 'known');
  assert.equal(status('firstlast@example.invalid'), 'unknown');
  assert.equal(status('first.last+tag@example.invalid'), 'unknown');
});

test('unsafe or missing input never authorizes a new draft', () => {
  for (const email of ['', null, 'a@b', 'a@@b.invalid', main + '\n', other]) {
    assert.equal(check([], {email}), 'unknown');
  }
  assert.equal(check([], {account: ''}), 'review');
  assert.equal(check([null]), 'review');
  assert.throws(() => indexContacts([{email: main}]), TypeError);
  assert.throws(() => indexContacts([{...contact, aliases: [null]}]), TypeError);
  assert.throws(() => indexContacts([{...contact, blocked: 'false'}]), TypeError);
});

test('shared addresses require review without merging people', () => {
  const second = {email: alt, aliases: [other], blocked: false};
  const index = indexContacts([contact, second]);
  assert.equal(index.draft(input), 'ambiguous');
  assert.equal(index.status(other), 'ambiguous');
  assert.equal(index.status(old), 'ambiguous');
});

const bridge = {email: old, aliases: [other], blocked: false};
const block = {email: other, aliases: [alt], blocked: true};
for (const order of [[contact, bridge, block], [block, bridge, contact], [bridge, block, contact]]) {
  test('blocking wins in a cycle starting at ' + order[0].email, () => {
    const index = indexContacts(order);
    for (const email of [main, alt, old, other]) {
      assert.equal(index.draft({...input, email}), 'blocked');
    }
  });
}

test('transitive blocking also works on long chains', () => {
  const rows = Array.from({length: 10000}, (_, i) => ({
    email: i + '@example.invalid', aliases: [(i + 1) + '@example.invalid'], blocked: i === 9999
  }));
  assert.equal(indexContacts(rows).status('0@example.invalid'), 'blocked');
});

test('the caller must confirm a complete read', () => {
  for (const complete of [false, 1, null, undefined]) {
    assert.equal(check([], {complete}), 'incomplete');
  }
  assert.equal(check(undefined), 'incomplete');
  assert.equal(check([]), 'create');
  assert.equal(check([{...held, email: other}]), 'create');
});

for (const email of [main, alt, old]) {
  test('a pending draft prevents a duplicate at ' + email, () => {
    assert.equal(check([{...held, email, account: 'box-2'}]), 'duplicate');
    assert.equal(check([{...held, email, id: ''}]), 'duplicate');
  });
}

test('updates require the exact account, recipient and draft', () => {
  const edit = {editId: held.id};
  assert.equal(check([held], edit), 'update');
  assert.equal(check([], edit), 'review');
  assert.equal(check([held], {editId: ''}), 'review');
  assert.equal(check([held], {...edit, account: 'box-2'}), 'duplicate');
  assert.equal(check([{...held, email: alt}], edit), 'review');
  assert.equal(check([{...held, email: other}], edit), 'review');
  assert.equal(check([held, held], edit), 'review');
  assert.equal(check([held, {...held, id: 'd2', email: old}], edit), 'duplicate');
});

const requests = [
  {id: 'r1', kind: 'advice', email: main},
  {id: 'r2', kind: 'review', email: main},
  {id: 'r3', kind: 'info', email: main}
];

test('two requests at one address can close independently', () => {
  const changed = closeRequest(requests, 'r1', 1000);
  assert.deepEqual(pendingRequests(changed), [requests[1]]);
  assert.equal(requests[0].closedAt, undefined);
  assert.equal(changed[1], requests[1]);
  assert.equal(closeRequest(changed, 'r1', 2000), changed);
  assert.deepEqual(pendingRequests(closeRequest(changed, 'r2', 2000)), []);
});

test('a historical sale never hides a new request and unknowns stay visible', () => {
  const rows = [{...requests[0], purchased: true}, {id: 'unknown'}];
  assert.deepEqual(pendingRequests(rows), rows);
});

test('ambiguous IDs, missing targets and invalid timestamps fail explicitly', () => {
  assert.throws(() => closeRequest([requests[0], requests[0]], 'r1', 1), /duplicate/);
  assert.throws(() => closeRequest(requests, 'missing', 1), RangeError);
  assert.throws(() => closeRequest(requests, 'r1', 0), TypeError);
  assert.throws(() => pendingRequests([{id: 'r1', closedAt: 'bad'}]), TypeError);
});

test('a bounded pass resumes from the first unread page', async () => {
  const source = Array.from({length: 205}, (_, i) => i);
  const saved = [];
  const read = offset => ({items: source.slice(offset, offset + 25),
    next: offset + 25 < source.length ? offset + 25 : null});
  const commit = items => saved.push(...items);
  const first = await scanPages({read, commit});
  assert.deepEqual(first, {complete: false, cursor: 200, pages: 8});
  const last = await scanPages({read, commit, cursor: first.cursor});
  assert.deepEqual(last, {complete: true, cursor: null, pages: 1});
  assert.deepEqual(saved, source);
});

test('a failed write prevents advancing into the next page', async () => {
  const visited = [];
  const read = token => { visited.push(token); return {items: [1], next: 'next'}; };
  const commit = async () => { throw new Error('write failed'); };
  await assert.rejects(scanPages({read, commit}), /write failed/);
  assert.deepEqual(visited, [0]);
});

test('malformed or cyclic pages cannot claim completion', async () => {
  const commit = () => {};
  for (const page of [{items: []}, {items: [], next: 0}, {next: null}]) {
    await assert.rejects(scanPages({read: () => page, commit}), /Invalid page/);
  }
  await assert.rejects(scanPages({read: () => ({}), commit, limit: 0}), RangeError);
});
