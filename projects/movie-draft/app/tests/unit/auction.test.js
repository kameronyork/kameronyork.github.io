import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Auction, pendingItems } from '../../host/auction.js';
import { parseCSV, parseDraftFile } from '../../imports.js';

function setup(overrides = {}) {
  let time = 100000;
  const auction = new Auction({ now: () => time, ...overrides });
  const host = auction.create({ name: 'Host', settings: { duration: 10, antiSnipe: 0, budget: 20 } });
  const alice = auction.join(host.code, { name: 'Alice' });
  const bob = auction.join(host.code, { name: 'Bob' });
  const snapshot = () => auction.snapshot(host.code);
  const round = () => snapshot().rounds.at(-1);
  const command = (user, type, fields = {}) => auction.command(host.code, user.token, { requestId: randomUUID(), type, ...fields });
  const start = () => command(host, 'start', { title: 'Best movie' });
  const bid = (user, amount, fields = {}) => command(user, 'bid', { amount, expectedBid: round().currentBid, roundId: round().id, ...fields });
  return { auction, host, alice, bob, command, start, bid, snapshot, round, advance: ms => { time += ms; } };
}

test('host authorization, duplicate names, observer bidding, and private snapshots', () => {
  const f = setup();
  assert.throws(() => f.command(f.alice, 'start', { title: 'Nope' }), /Only the host/);
  assert.throws(() => f.auction.join(f.host.code, { name: 'alice' }), /already in the lobby/);
  assert.throws(() => f.auction.authenticate(f.host.code, 'bad-token'), /does not have a session/);
  const serialized = JSON.stringify(f.snapshot());
  assert.ok(!serialized.includes('tokenHash')); assert.ok(!serialized.includes('requests'));
  assert.ok(!serialized.includes(f.host.token));
  const observer = f.auction.create({ name: 'Observer', hostPlays: false });
  f.auction.command(observer.code, observer.token, { requestId: 'start', type: 'start', title: 'Round' });
  const r = f.auction.snapshot(observer.code).rounds[0];
  assert.throws(() => f.auction.command(observer.code, observer.token, { requestId: 'bid', type: 'bid', roundId: r.id, expectedBid: 0, amount: 1 }), /observer/);
});

test('first bid, minimum increment, safe whole numbers, stale and self bids', () => {
  const f = setup(); f.start();
  for (const amount of [0, -1, 1.5, NaN, Infinity, '2', 1000001]) assert.throws(() => f.bid(f.alice, amount), /whole number/);
  f.bid(f.alice, 2);
  assert.throws(() => f.bid(f.alice, 3), /highest bid/);
  assert.throws(() => f.bid(f.bob, 3, { expectedBid: 0 }), /arrived first/);
  assert.throws(() => f.bid(f.bob, 3, { roundId: 'old-round' }), /round has changed/);
  f.bid(f.bob, 3);
  assert.equal(f.round().currentBid, 3); assert.equal(f.round().bids.length, 2);
});

test('deadline is authoritative, rejects a bid at zero, and awards exactly once', () => {
  const f = setup(); f.start(); f.bid(f.alice, 7); f.advance(10000);
  assert.throws(() => f.bid(f.bob, 8), /not open/);
  f.auction.tick(); f.auction.tick();
  assert.equal(f.round().status, 'ended');
  assert.equal(f.snapshot().members.find(m => m.id === f.alice.memberId).spent, 7);
});

test('late bids extend the shared deadline and pause/resume preserves remaining time', () => {
  const f = setup(); f.command(f.host, 'settings', { settings: { ...f.snapshot().settings, antiSnipe: 5 } });
  f.start(); f.advance(8000); f.bid(f.alice, 2);
  assert.equal(f.round().deadline, 113000);
  f.command(f.host, 'pause', { roundId: f.round().id });
  assert.equal(f.round().remainingMs, 5000);
  assert.throws(() => f.bid(f.bob, 3), /not open/);
  f.advance(60000); f.auction.tick(); assert.equal(f.round().status, 'paused');
  f.command(f.host, 'resume', { roundId: f.round().id });
  assert.equal(f.round().deadline, 173000);
  assert.throws(() => f.command(f.host, 'pause', { roundId: 'old' }), /round has changed/);
});

test('budgets carry across rounds; cancelled rounds do not charge points', () => {
  const f = setup(); f.start(); f.bid(f.alice, 15); f.command(f.host, 'end', { roundId: f.round().id });
  f.start(); assert.throws(() => f.bid(f.alice, 6), /remaining budget/);
  f.bid(f.alice, 5); f.command(f.host, 'cancel', { roundId: f.round().id });
  assert.equal(f.snapshot().members.find(m => m.id === f.alice.memberId).spent, 15);
  f.command(f.host, 'settings', { settings: { ...f.snapshot().settings, budget: 0 } });
  f.start(); f.bid(f.alice, 10000); assert.equal(f.round().currentBid, 10000);
});

test('settings, membership limits, locking, and live-round guards', () => {
  const f = setup();
  assert.throws(() => f.command(f.host, 'settings', { settings: { ...f.snapshot().settings, increments: [0] } }), /Quick increment/);
  assert.throws(() => f.command(f.host, 'settings', { settings: { ...f.snapshot().settings, maxPlayers: 2 } }), /Capacity/);
  f.command(f.host, 'lock', { locked: true });
  assert.throws(() => f.auction.join(f.host.code, { name: 'New' }), /locked/);
  f.command(f.host, 'lock', { locked: false });
  f.command(f.host, 'settings', { settings: { ...f.snapshot().settings, maxPlayers: 3 } });
  assert.throws(() => f.auction.join(f.host.code, { name: 'New' }), /full/);
  f.start(); assert.throws(() => f.start(), /already a round/);
  assert.throws(() => f.command(f.host, 'settings', { settings: {} }), /Finish or cancel/);
});

test('a retried request cannot bid or award twice, even after the deadline', () => {
  const f = setup(); f.start();
  const input = { requestId: 'stable-retry', type: 'bid', amount: 4, roundId: f.round().id, expectedBid: 0 };
  f.auction.command(f.host.code, f.alice.token, input);
  assert.equal(f.auction.command(f.host.code, f.alice.token, input).duplicate, true);
  assert.equal(f.round().bids.length, 1);
  assert.throws(() => f.auction.command(f.host.code, f.alice.token, { ...input, amount: 8 }), /already used/);
  f.advance(10000); f.auction.command(f.host.code, f.alice.token, input);
  assert.equal(f.snapshot().members.find(m => m.id === f.alice.memberId).spent, 4);
});

test('failed persistence rolls back a bid and allows a clean retry', () => {
  let fail = false;
  const f = setup({ persist: () => { if (fail) throw new Error('disk full'); } });
  f.start(); fail = true;
  assert.throws(() => f.bid(f.alice, 5), /disk full/);
  assert.equal(f.round().currentBid, 0); assert.equal(f.round().bids.length, 0);
  fail = false; f.bid(f.alice, 5); assert.equal(f.round().currentBid, 5);
});

test('server restart restores sessions and settles an elapsed round once', () => {
  const f = setup(); f.start(); f.bid(f.alice, 5);
  const auction = new Auction({ state: JSON.parse(JSON.stringify(f.auction.state)), now: () => 999999 });
  auction.tick(); auction.tick();
  const s = auction.snapshot(f.host.code);
  assert.equal(s.rounds[0].status, 'ended');
  assert.equal(auction.authenticate(f.host.code, f.alice.token).spent, 5);
});

test('an unbid round ends without a winner or deduction', () => {
  const f = setup(); f.start(); f.advance(10000); f.auction.tick();
  assert.equal(f.round().leaderId, null); assert.ok(f.snapshot().members.every(m => m.spent === 0));
});

// Item imports, queues, point adjustments, and recap.
function workflowSetup() {
  let now = 100000;
  const auction = new Auction({ now: () => now });
  const host = auction.create({ name: 'Host', settings: { budget: 20, duration: 5, antiSnipe: 0 } });
  const player = auction.join(host.code, { name: 'Player' });
  const command = (type, fields = {}, user = host) => auction.command(host.code, user.token, { requestId: randomUUID(), type, ...fields });
  const snapshot = () => auction.snapshot(host.code);
  return { auction, host, player, command, snapshot, advance: n => { now += n; } };
}
test('CSV imports preserve commas, quotes, CRLF, BOM, and optional images', () => {
  const text = '\uFEFFtitle,imageUrl\r\n"Movie, Part II",https://example.com/poster.png\r\n"The ""Best"" Movie",\r\n';
  assert.deepEqual(parseDraftFile(text, 'draft.csv'), [{ title: 'Movie, Part II', imageUrl: 'https://example.com/poster.png' }, { title: 'The "Best" Movie', imageUrl: '' }]);
  assert.deepEqual(parseCSV('title\n"Two\nlines"\n'), [['title'], ['Two\nlines']]);
  assert.throws(() => parseCSV('title\n"Unclosed'), /unclosed/);
  assert.throws(() => parseDraftFile('name\nMovie', 'draft.csv'), /title column/);
  assert.throws(() => parseDraftFile('title,imageUrl\nMovie', 'draft.csv'), /fields/);
});
test('JSON import supports arrays and item objects, rejecting invalid and unsafe entries', () => {
  assert.deepEqual(parseDraftFile('["First",{"title":"Second"}]', 'draft.json'), [{ title: 'First', imageUrl: '' }, { title: 'Second', imageUrl: '' }]);
  assert.equal(parseDraftFile('{"items":[{"title":"First"}]}', 'draft.json')[0].title, 'First');
  for (const value of ['[]', '{', '[null]', '[{"title":""}]', '[{"title":"x","imageUrl":"javascript:alert(1)"}]', '[{"title":"x","imageUrl":"https://user:pass@example.com/x"}]']) assert.throws(() => parseDraftFile(value, 'draft.json'));
  assert.throws(() => parseDraftFile(JSON.stringify(Array(501).fill('Movie')), 'draft.json'), /500/);
});

test('spreadsheet imports keep release IDs and ignore past awards', () => {
  const movie = { 'Movie Title': 'Movie, Part II', Release: 'rl123', 'Image URL': 'https://example.com/poster,one.jpg', Description: 'A story, with a twist.', 'Release Date': 46269, Rating: 'PG', Purchased: 'Previous winner', Spent: 6 };
  const expected = [{ title: movie['Movie Title'], imageUrl: movie['Image URL'], imdb_id: 'rl123' }];
  const csv = 'Movie Title,Release,Image URL,Description,Release Date,Rating,Purchased,Spent\r\n"Movie, Part II",rl123,"https://example.com/poster,one.jpg","A story, with a twist.",46269,PG,Previous winner,6\r\n';
  assert.deepEqual(parseDraftFile(csv, 'draft-csv.csv'), expected);
  assert.deepEqual(parseDraftFile(JSON.stringify([movie]), 'draft-json.json'), expected);
  assert.deepEqual(parseDraftFile(' movie title , IMAGE URL \nMovie,\n', 'draft.csv'), [{ title: 'Movie', imageUrl: '' }]);
  assert.throws(() => parseDraftFile(JSON.stringify([{ 'Movie Title': 'Movie', 'Image URL': 'javascript:alert(1)' }]), 'draft.json'), /HTTPS/);
});
test('item imports are atomic, authorized, and reject unsafe images', () => {
  const f = workflowSetup();
  assert.throws(() => f.command('itemsAdd', { items: [{ title: 'No' }] }, f.player), /Only the host/);
  assert.throws(() => f.command('itemsAdd', { items: [{ title: 'Good' }, { title: '' }] }), /Item title/);
  assert.equal(f.snapshot().items.length, 0);
  assert.throws(() => f.command('itemsAdd', { items: [{ title: 'Bad', imageUrl: 'data:text/html,bad' }] }), /HTTPS/);
  f.command('itemsAdd', { items: [{ title: 'First', imageUrl: 'https://example.com/one.jpg', imdb_id: 'rl123' }, { title: 'Second' }] });
  assert.equal(f.snapshot().items.length, 2);
  assert.equal(f.snapshot().items[0].imdb_id, 'rl123');
});
test('queue order, cancellation, advancement, and replay guards survive restart', () => {
  const f = workflowSetup(); f.command('itemsAdd', { items: [{ title: 'First' }, { title: 'Second' }] });
  const [first, second] = f.snapshot().items;
  f.command('itemMove', { itemId: second.id, direction: -1 });
  assert.equal(pendingItems(f.snapshot())[0].id, second.id);
  f.command('start', { itemId: second.id });
  assert.throws(() => f.command('itemRemove', { itemId: second.id }), /Only upcoming/);
  f.command('cancel', { roundId: f.snapshot().rounds.at(-1).id });
  assert.equal(pendingItems(f.snapshot())[0].id, second.id);
  f.command('start', { itemId: second.id }); f.advance(5000);
  assert.equal(f.snapshot().rounds.at(-1).status, 'ended');
  assert.equal(pendingItems(f.snapshot())[0].id, first.id);
  assert.throws(() => f.command('start', { itemId: second.id }), /no longer available/);
  const restored = new Auction({ state: JSON.parse(JSON.stringify(f.auction.state)) });
  assert.equal(pendingItems(restored.snapshot(f.host.code))[0].id, first.id);
});
test('point adjustments require opt-in and protect spent and committed funds', () => {
  const f = workflowSetup(), fields = { memberId: f.player.memberId, amount: 5, reason: 'Bonus' };
  assert.throws(() => f.command('points', fields), /Enable/);
  f.command('settings', { settings: { ...f.snapshot().settings, allowPointAdjustments: true } });
  assert.throws(() => f.command('points', fields, f.player), /Only the host/);
  f.command('points', fields);
  f.command('start', { title: 'Movie' });
  const roundId = f.snapshot().rounds.at(-1).id;
  f.command('bid', { amount: 24, roundId, expectedBid: 0 }, f.player);
  assert.throws(() => f.command('points', { ...fields, amount: -2 }), /leading bid/);
  f.command('end', { roundId });
  assert.throws(() => f.command('points', { ...fields, amount: -2 }), /spent points/);
  f.command('points', { ...fields, amount: -1 });
  assert.equal(f.snapshot().members.find(m => m.id === f.player.memberId).pointAdjustment, 4);
  assert.equal(f.snapshot().events.filter(e => e.type === 'points').length, 2);
  assert.throws(() => f.command('settings', { settings: { ...f.snapshot().settings, budget: 19 } }), /already spent/);
});
test('point adjustment retry cannot apply twice and failed writes roll back audit and budget', () => {
  const f = workflowSetup(); f.command('settings', { settings: { ...f.snapshot().settings, allowPointAdjustments: true } });
  const payload = { type: 'points', requestId: 'same', memberId: f.player.memberId, amount: 10, reason: 'Bonus' };
  f.auction.command(f.host.code, f.host.token, payload); f.auction.command(f.host.code, f.host.token, payload);
  const before = f.snapshot();
  assert.equal(before.members.find(m => m.id === f.player.memberId).pointAdjustment, 10);
  f.auction.persist = () => { throw new Error('disk full'); };
  assert.throws(() => f.command('points', { ...payload, requestId: 'new' }), /disk full/);
  assert.deepEqual(f.snapshot(), before);
});
test('finishing the draft is host-only, preserves recap, and blocks further writes and joins', () => {
  const f = workflowSetup();
  assert.throws(() => f.command('finishDraft', {}, f.player), /Only the host/);
  f.command('start', { title: 'Movie' });
  assert.throws(() => f.command('finishDraft'), /current round/);
  f.command('end', { roundId: f.snapshot().rounds.at(-1).id });
  const payload = { type: 'finishDraft', requestId: 'finish' };
  f.auction.command(f.host.code, f.host.token, payload);
  assert.equal(f.auction.command(f.host.code, f.host.token, payload).duplicate, true);
  assert.ok(f.snapshot().endedAt);
  assert.throws(() => f.command('start', { title: 'Late' }), /finished/);
  assert.throws(() => f.auction.join(f.host.code, { name: 'Late player' }), /finished/);
  assert.equal(f.auction.authenticate(f.host.code, f.player.token).name, 'Player');
  assert.equal(f.snapshot().events.filter(e => e.type === 'finishDraft').length, 1);
});
test('old persisted lobbies migrate without changing existing sessions or balances', () => {
  const f = workflowSetup(), old = structuredClone(f.auction.state), room = old.rooms[f.host.code];
  delete room.items; delete room.events; delete room.endedAt; delete room.settings.allowPointAdjustments;
  for (const m of room.members) delete m.pointAdjustment;
  const restored = new Auction({ state: old });
  assert.equal(restored.authenticate(f.host.code, f.host.token).id, f.host.memberId);
  const state = restored.snapshot(f.host.code);
  assert.deepEqual(state.items, []); assert.deepEqual(state.events, []); assert.equal(state.endedAt, null);
  assert.equal(state.members[0].pointAdjustment, 0);
});
