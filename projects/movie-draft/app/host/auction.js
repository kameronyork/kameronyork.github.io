import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { releaseId } from '../imports.js';

export class DraftError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
const fail = (message, status) => { throw new DraftError(message, status); };
const hash = value => createHash('sha256').update(value).digest('hex');
const integer = (value, min, max, label) => {
  if (!Number.isSafeInteger(value) || value < min || value > max) fail(`${label} must be a whole number from ${min} to ${max}.`);
  return value;
};
const label = (value, max, field) => {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) fail(`${field} is required (up to ${max} characters).`);
  return value.trim();
};
export const defaults = { duration: 30, startingBid: 1, minIncrement: 1, budget: 200, antiSnipe: 5, maxPlayers: 24, increments: [1, 2, 5], allowPointAdjustments: false };
export function imageUrl(value = '') {
  if (value === '') return '';
  if (typeof value !== 'string' || value.length > 2048) fail('Image URL must be an HTTPS address up to 2048 characters.');
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) throw 0;
    return url.href;
  } catch { fail('Image URL must be an HTTPS address without a username or password.'); }
}
export const remainingBudget = (room, member) => room.settings.budget + (member.pointAdjustment || 0) - member.spent;
export const pendingItems = room => room.items.filter(item => !room.rounds.some(r => r.itemId === item.id && r.status !== 'cancelled'));
export function settings(input = {}) {
  const s = { ...defaults, ...input };
  integer(s.duration, 5, 3600, 'Round length');
  integer(s.startingBid, 1, 1000000, 'Starting bid');
  integer(s.minIncrement, 1, 1000000, 'Minimum increment');
  integer(s.budget, 0, 1000000, 'Budget');
  integer(s.antiSnipe, 0, 60, 'Extra-time window');
  integer(s.maxPlayers, 2, 50, 'Lobby capacity');
  if (typeof s.allowPointAdjustments !== 'boolean') fail('Choose whether host point adjustments are allowed.');
  if (!Array.isArray(s.increments) || s.increments.length < 1 || s.increments.length > 5) fail('Choose between one and five quick bid increments.');
  s.increments.forEach(n => integer(n, s.minIncrement, 1000000, 'Quick increment'));
  s.increments = [...new Set(s.increments)].sort((a, b) => a - b);
  if (s.budget && s.budget < s.startingBid) fail('The budget must cover the starting bid, or be 0 for unlimited.');
  return Object.fromEntries(Object.keys(defaults).map(key => [key, s[key]]));
}

export class Auction {
  constructor({ state = { format: 1, rooms: {} }, now = Date.now, persist = () => {}, changed = () => {} } = {}) {
    if (state.format !== 1 || !state.rooms || typeof state.rooms !== 'object') throw new Error('Unsupported draft data format.');
    this.state = state; this.now = now; this.persist = persist; this.changed = changed;
    // Additive migration: preserve original lobbies, sessions, balances, and rounds.
    for (const room of Object.values(state.rooms)) {
      room.items ??= []; room.events ??= []; room.endedAt ??= null;
      room.settings.allowPointAdjustments ??= false;
      for (const member of room.members) member.pointAdjustment ??= 0;
    }
  }
  transaction(code, action) {
    const previous = structuredClone(this.state.rooms[code]);
    try {
      const result = action();
      this.state.rooms[code].version++;
      this.persist(this.state);
      this.changed(code);
      return result;
    } catch (error) {
      if (previous) this.state.rooms[code] = previous;
      else delete this.state.rooms[code];
      throw error;
    }
  }
  room(code) {
    const room = this.state.rooms[String(code).toUpperCase()];
    if (!room) fail('Lobby not found. Check the code and server address.', 404);
    return room;
  }
  authenticate(code, token) {
    const room = this.room(code);
    if (typeof token !== 'string' || token.length > 200) fail('Rejoin this lobby to continue.', 401);
    const member = room.members.find(m => m.tokenHash === hash(token));
    if (!member) fail('This device does not have a session for that lobby.', 401);
    return member;
  }
  create(input) {
    if (Object.keys(this.state.rooms).length >= 200) fail('This server has reached its lobby limit.', 503);
    const name = label(input.name, 32, 'Your name');
    const title = label(input.title || 'Family movie draft', 80, 'Lobby title');
    const config = settings(input.settings);
    let code;
    do { code = randomBytes(5).toString('hex').slice(0, 8).toUpperCase(); } while (this.state.rooms[code]);
    const token = randomBytes(32).toString('base64url');
    const member = { id: randomUUID(), name, tokenHash: hash(token), canBid: input.hostPlays !== false, spent: 0, pointAdjustment: 0, requests: [] };
    this.transaction(code, () => {
      this.state.rooms[code] = { code, title, version: 0, createdAt: this.now(), hostId: member.id, locked: false, settings: config, members: [member], rounds: [], items: [], events: [], endedAt: null };
      this.record(this.state.rooms[code], 'created', member.id, { title });
    });
    return { code, token, memberId: member.id };
  }
  join(code, input) {
    const room = this.room(code);
    if (room.endedAt !== null) fail('This draft has finished. Existing players can still view the recap.', 403);
    if (room.locked) fail('The host has locked this lobby. Ask them to unlock it.', 403);
    if (room.members.length >= room.settings.maxPlayers) fail('This lobby is full.');
    const name = label(input.name, 32, 'Your name');
    if (room.members.some(m => m.name.toLowerCase() === name.toLowerCase())) fail('That name is already in the lobby. Use your original browser to reconnect, or choose another name.');
    const token = randomBytes(32).toString('base64url');
    const member = { id: randomUUID(), name, tokenHash: hash(token), canBid: true, spent: 0, pointAdjustment: 0, requests: [] };
    this.transaction(room.code, () => { room.members.push(member); this.record(room, 'joined', member.id); });
    return { code: room.code, token, memberId: member.id };
  }
  finish(room, round, status = 'ended') {
    round.status = status; round.endedAt = this.now(); round.deadline = null; round.remainingMs = 0;
    if (status === 'ended' && round.leaderId) room.members.find(m => m.id === round.leaderId).spent += round.currentBid;
    this.record(room, status, null, { roundId: round.id, title: round.title, winnerId: status === 'ended' ? round.leaderId : null, amount: status === 'ended' ? round.currentBid : 0 });
  }
  record(room, type, actorId, details = {}) {
    room.events.push({ id: randomUUID(), at: this.now(), type, actorId, ...details });
  }
  expire(code) {
    const room = this.room(code), round = room.rounds.at(-1);
    if (round?.status === 'live' && round.deadline <= this.now()) this.transaction(room.code, () => this.finish(room, round));
  }
  tick() { for (const code of Object.keys(this.state.rooms)) this.expire(code); }
  snapshot(code) {
    this.expire(code);
    const room = this.room(code);
    return { ...structuredClone(room), members: room.members.map(({ tokenHash, requests, ...member }) => ({ ...member })), serverNow: this.now() };
  }
  command(code, token, input) {
    this.authenticate(code, token);
    this.expire(code);
    const room = this.room(code), member = this.authenticate(code, token);
    const requestId = label(input.requestId, 80, 'Request ID');
    const signature = JSON.stringify({ ...input, requestId: undefined });
    const prior = member.requests.find(r => r.id === requestId);
    if (prior) {
      if (prior.signature !== signature) fail('Request ID already used for another action.', 409);
      return { ok: true, duplicate: true };
    }
    return this.transaction(room.code, () => {
      if (room.endedAt !== null) fail('This draft has finished. Create a new lobby for another draft.', 409);
      const round = room.rounds.at(-1);
      const active = round && ['live', 'paused'].includes(round.status);
      if (input.type === 'bid') {
        if (!member.canBid) fail('You are hosting as an observer.', 403);
        if (!round || round.status !== 'live') fail('Bidding is not open.', 409);
        if (input.roundId !== round.id) fail('The round has changed. Check the title before bidding.', 409);
        if (input.expectedBid !== round.currentBid) fail('Another bid arrived first. Review the current bid and try again.', 409);
        if (round.leaderId === member.id) fail('You already have the highest bid.', 409);
        const minimum = round.leaderId ? round.currentBid + room.settings.minIncrement : room.settings.startingBid;
        integer(input.amount, minimum, 1000000, 'Your bid');
        if (room.settings.budget && input.amount > remainingBudget(room, member)) fail('That bid exceeds your remaining budget.');
        if (round.bids.length >= 10000) fail('This round has reached its bid limit. The host can end the round.');
        round.currentBid = input.amount; round.leaderId = member.id;
        round.bids.push({ memberId: member.id, amount: input.amount, at: this.now() });
        const windowMs = room.settings.antiSnipe * 1000;
        if (windowMs && round.deadline - this.now() < windowMs) round.deadline = this.now() + windowMs;
      } else {
        if (member.id !== room.hostId) fail('Only the host can do that.', 403);
        switch (input.type) {
          case 'settings': {
            if (active) fail('Finish or cancel the round before changing settings.', 409);
            const next = settings(input.settings);
            if (next.maxPlayers < room.members.length) fail('Capacity cannot be less than the current player count.');
            if (next.budget && room.members.some(m => m.spent > next.budget + m.pointAdjustment)) fail('The new budget cannot be below points already spent, including adjustments.');
            room.settings = next; break;
          }
          case 'start': {
            if (active) fail('There is already a round in progress.', 409);
            if (room.rounds.length >= 500) fail('This lobby has reached 500 rounds. Export results and create a new lobby.');
            const item = input.itemId ? pendingItems(room).find(i => i.id === input.itemId) : null;
            if (input.itemId && !item) fail('That draft item is no longer available.', 409);
            room.rounds.push({ id: randomUUID(), number: room.rounds.length + 1, title: item?.title || label(input.title, 100, 'Round title'), imageUrl: item?.imageUrl || imageUrl(input.imageUrl), itemId: item?.id || null, status: 'live', startedAt: this.now(), deadline: this.now() + room.settings.duration * 1000, remainingMs: 0, currentBid: 0, leaderId: null, bids: [] });
            break;
          }
          case 'itemsAdd': {
            if (!Array.isArray(input.items) || input.items.length < 1 || room.items.length + input.items.length > 500) fail('Add between 1 and 500 items, with at most 500 in the lobby.');
            const items = input.items.map(item => {
              const imdbId = releaseId(item?.imdb_id);
              return { id: randomUUID(), title: label(item?.title, 100, 'Item title'), imageUrl: imageUrl(item?.imageUrl), ...(imdbId ? { imdb_id: imdbId } : {}) };
            });
            room.items.push(...items); break;
          }
          case 'itemRemove':
          case 'itemMove': {
            const item = pendingItems(room).find(i => i.id === input.itemId);
            if (!item) fail('Only upcoming items can be changed.', 409);
            const index = room.items.findIndex(i => i.id === item.id);
            if (input.type === 'itemRemove') room.items.splice(index, 1);
            else {
              if (![1, -1].includes(input.direction)) fail('Choose up or down.');
              const pending = pendingItems(room), other = pending[pending.findIndex(i => i.id === item.id) + input.direction];
              if (!other) fail('This item is already at the end of the queue.');
              const otherIndex = room.items.findIndex(i => i.id === other.id);
              [room.items[index], room.items[otherIndex]] = [room.items[otherIndex], room.items[index]];
            }
            break;
          }
          case 'points': {
            if (!room.settings.allowPointAdjustments) fail('Enable host point adjustments in settings first.', 403);
            if (!room.settings.budget) fail('Point adjustments require a finite starting budget.');
            const target = room.members.find(m => m.id === input.memberId && m.canBid);
            if (!target) fail('Choose a drafting player.');
            integer(input.amount, -1000000, 1000000, 'Point adjustment');
            if (input.amount === 0) fail('Point adjustment cannot be zero.');
            label(input.reason, 120, 'Adjustment reason');
            const balance = room.settings.budget + target.pointAdjustment + input.amount;
            const committed = target.spent + (active && round.leaderId === target.id ? round.currentBid : 0);
            if (balance < committed || balance > 1000000) fail('The adjusted budget must cover spent points and the current leading bid, and be at most 1,000,000.');
            target.pointAdjustment += input.amount; break;
          }
          case 'finishDraft':
            if (active) fail('Finish or cancel the current round before finishing the draft.', 409);
            room.endedAt = this.now(); room.locked = true; break;
          case 'pause':
            if (input.roundId !== round?.id) fail('The round has changed. Please try again.', 409);
            if (round?.status !== 'live') fail('There is no live round to pause.', 409);
            round.remainingMs = Math.max(0, round.deadline - this.now()); round.deadline = null; round.status = 'paused'; break;
          case 'resume':
            if (input.roundId !== round?.id) fail('The round has changed. Please try again.', 409);
            if (round?.status !== 'paused') fail('There is no paused round to resume.', 409);
            round.deadline = this.now() + round.remainingMs; round.status = 'live'; break;
          case 'end':
          case 'cancel':
            if (!active) fail('There is no active round.', 409);
            if (input.roundId !== round.id) fail('The round has changed. Please try again.', 409);
            this.finish(room, round, input.type === 'cancel' ? 'cancelled' : 'ended'); break;
          case 'lock':
            if (typeof input.locked !== 'boolean') fail('Choose a lock state.');
            room.locked = input.locked; break;
          default: fail('Unknown action.');
        }
      }
      // Bid events already live in each round; avoid storing that history twice.
      if (input.type !== 'bid' && !['end', 'cancel'].includes(input.type)) {
        const details = { roundId: room.rounds.at(-1)?.id || null };
        if (input.type === 'points') Object.assign(details, { memberId: input.memberId, amount: input.amount, reason: input.reason.trim() });
        if (input.type === 'settings') details.settings = structuredClone(room.settings);
        if (input.type === 'itemsAdd') details.count = input.items.length;
        if (['itemMove', 'itemRemove'].includes(input.type)) details.itemId = input.itemId;
        if (input.type === 'lock') details.locked = input.locked;
        this.record(room, input.type, member.id, details);
      }
      member.requests.push({ id: requestId, signature });
      member.requests = member.requests.slice(-100);
      return { ok: true };
    });
  }
}
