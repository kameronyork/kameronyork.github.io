import { parseDraftFile, releaseId } from './imports.js';
import { connection, inviteLink } from './connection.js';

const $ = id => document.getElementById(id);
const endpoint = connection(location.href), apiBase = endpoint.apiBase;
// Keep the original storage key so existing player and host sessions survive the redesign.
const sessionKey = `family-draft:${apiBase || location.origin}`;
const esc = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const number = value => Number(value).toLocaleString();
const uid = () => typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2, '0')).join('');
const placeholder = './assets/draft-placeholder.svg';
let session = null, state = null, connected = false, pending = false, generation = 0, pollController = null;
let clockAnchor = { server: Date.now(), local: performance.now() }, lastSync = 0, toastTimer, settingsSignature = '', view = 'draft', activityLimit = 100, customRoundId = null;
let scoringKey = '';
const serverNow = () => clockAnchor.server + performance.now() - clockAnchor.local;
const storageRead = (kind, key) => { try { return JSON.parse(window[kind].getItem(key)); } catch { return null; } };
const stored = storageRead('localStorage', sessionKey);
const codeFromLink = new URL(location.href).searchParams.get('lobby');
if (codeFromLink) $('join-code').value = codeFromLink.toUpperCase().slice(0, 8);
if (endpoint.available && stored?.token && (!codeFromLink || stored.code === codeFromLink.toUpperCase())) {
  $('resume-banner').hidden = false;
  $('resume-label').textContent = `Welcome back, ${stored.name || 'drafter'}. Lobby ${stored.code} is saved on this browser.`;
}
function toast(message, error = false) {
  clearTimeout(toastTimer); $('toast').textContent = message; $('toast').classList.toggle('error', error); $('toast').hidden = false;
  // A popover can appear above a modal, so validation errors remain readable.
  $('toast').showPopover?.();
  toastTimer = setTimeout(() => { $('toast').hidePopover?.(); $('toast').hidden = true; }, error ? 6500 : 4000);
}
async function request(path, { method = 'GET', body, signal, auth = true, timeout = 10000 } = {}) {
  const abort = new AbortController(), cancel = () => abort.abort();
  if (signal?.aborted) abort.abort();
  signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, timeout);
  try {
    const headers = {};
    if (body) headers['Content-Type'] = 'application/json';
    if (auth && session) headers.Authorization = `Bearer ${session.token}`;
    const response = await fetch(`${apiBase}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: abort.signal, cache: 'no-store', credentials: 'omit' });
    const value = await response.json();
    if (!response.ok) { const error = new Error(value.error || 'The server could not complete that action.'); error.status = response.status; throw error; }
    return value;
  } finally { clearTimeout(timer); signal?.removeEventListener('abort', cancel); }
}
async function syncClock() {
  const started = performance.now();
  const result = await request('/api/time', { auth: false, timeout: 5000 });
  const finished = performance.now();
  clockAnchor = { server: result.serverNow + (finished - started) / 2, local: finished }; lastSync = finished;
}
function setConnected(value) {
  connected = value; $('connection').textContent = value ? 'In sync' : 'Reconnecting';
  $('connection').classList.toggle('offline', !value); $('offline-banner').hidden = value; updateControls();
}
function setView(next, scroll = true) {
  if (!['draft', 'setup', 'recap'].includes(next) || (next === 'setup' && state?.hostId !== session?.memberId)) next = 'draft';
  view = next;
  $('current-view-name').textContent = { draft: 'Live draft', setup: 'Draft settings', recap: 'Draft recap' }[view];
  for (const name of ['draft', 'setup', 'recap']) { $(`view-${name}`).hidden = name !== view; $(`tab-${name}`).setAttribute('aria-current', name === view ? 'page' : 'false'); }
  try { sessionStorage.setItem(`${sessionKey}:view`, JSON.stringify(view)); } catch {}
  if (view === 'recap' && state) renderRecap();
  if (scroll) { $('navigation-dialog').close(); window.scrollTo({ top: 0, behavior: 'instant' }); }
}
function acceptSnapshot(next) {
  if (state && next.version < state.version) return;
  const initial = !state, finishedNow = next.endedAt !== null && state?.endedAt == null;
  state = next;
  if (initial) view = next.endedAt !== null ? 'recap' : (storageRead('sessionStorage', `${sessionKey}:view`) || (next.hostId === session.memberId && !next.rounds.length ? 'setup' : 'draft'));
  if (finishedNow) { view = 'recap'; for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close(); }
  render(); setView(view, false);
}
async function enterSession(next, initialView) {
  generation++; pollController?.abort(); session = next; state = null; settingsSignature = ''; lastSync = 0;
  scoringKey = ''; $('scoring-export').open = false;
  try {
    sessionStorage.setItem(sessionKey, JSON.stringify(next)); localStorage.setItem(sessionKey, JSON.stringify(next));
    if (initialView) sessionStorage.setItem(`${sessionKey}:view`, JSON.stringify(initialView));
  } catch { toast('Browser storage is unavailable. Keep this tab open to preserve your session.', true); }
  $('home').hidden = true; $('lobby').hidden = false; $('entry-dialog').close(); $('main-content').focus({ preventScroll: true }); setConnected(false);
  $('menu-toggle').hidden = false;
  const url = new URL(location.href); url.searchParams.set('lobby', next.code); history.replaceState(null, '', url);
  window.scrollTo(0, 0); poll(generation);
}
async function poll(run) {
  let delay = 500;
  while (run === generation && session) {
    pollController = new AbortController();
    try {
      if (performance.now() - lastSync > 15000 || !state) await syncClock();
      if (run !== generation) return;
      const next = await request(`/api/lobbies/${session.code}?version=${state?.version ?? -1}`, { signal: pollController.signal, timeout: 26000 });
      if (run !== generation) return;
      acceptSnapshot(next); setConnected(true); delay = 500;
    } catch (error) {
      if (run !== generation) return;
      setConnected(false);
      if ([401, 404].includes(error.status)) { toast(error.message, true); goHome(); return; }
      await new Promise(resolve => setTimeout(resolve, delay)); delay = Math.min(delay * 2, 5000);
    }
  }
}
function goHome() {
  generation++; pollController?.abort();
  try { sessionStorage.removeItem(sessionKey); } catch {}
  if (session) { $('resume-banner').hidden = false; $('resume-label').textContent = `Your seat in lobby ${session.code} is saved on this browser.`; }
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  session = null; state = null; connected = false; pending = false;
  $('home').hidden = false; $('lobby').hidden = true;
  $('menu-toggle').hidden = true; $('current-view-name').textContent = 'A room for your next picks';
  const url = new URL(location.href); url.searchParams.delete('lobby'); history.replaceState(null, '', url);
  document.title = 'Movie Draft';
}
async function command(type, fields = {}) {
  if (pending || !connected || !session) return false;
  pending = true; updateControls();
  const payload = { type, ...fields, requestId: uid() }, run = generation, code = session.code;
  try {
    let response;
    try { response = await request(`/api/lobbies/${code}/commands`, { method: 'POST', body: payload }); }
    catch (error) {
      if (error.status || run !== generation) throw error;
      setConnected(false);
      response = await request(`/api/lobbies/${code}/commands`, { method: 'POST', body: payload });
    }
    if (run !== generation) return false;
    acceptSnapshot(response.state); setConnected(true);
    if (type === 'bid') toast(`Bid accepted: ${number(fields.amount)} points.`);
    return true;
  } catch (error) {
    if (run === generation) toast(error.status ? error.message : 'Connection interrupted. Your action may have arrived; wait for the lobby to sync before trying again.', true);
    return false;
  } finally { if (run === generation) { pending = false; updateControls(); } }
}
const memberName = id => state?.members.find(m => m.id === id)?.name || 'Player';
const balance = member => state.settings.budget + (member.pointAdjustment || 0) - member.spent;
const upcoming = () => state.items.filter(item => !state.rounds.some(r => r.itemId === item.id && r.status !== 'cancelled'));
const wins = id => state.rounds.filter(r => r.status === 'ended' && r.leaderId === id).length;
const ranking = () => [...state.members].sort((a, b) => Number(b.canBid) - Number(a.canBid) || wins(b.id) - wins(a.id) || a.name.localeCompare(b.name));
const timeText = at => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const thumb = item => `<img class="item-thumb" src="${esc(item.imageUrl || placeholder)}" alt="" loading="lazy" referrerpolicy="no-referrer">`;
function render() {
  if (!state || !session) return;
  const round = state.rounds.at(-1), me = state.members.find(m => m.id === session.memberId), host = state.hostId === session.memberId;
  $('lobby-title').textContent = state.title; $('lobby-code').textContent = state.code;
  document.title = `${state.title} · Movie Draft`;
  $('tab-setup').hidden = !host; $('host-controls').hidden = !host || state.endedAt !== null; $('export').hidden = !host;
  $('round-number').textContent = round ? `ROUND ${String(round.number).padStart(2, '0')}` : 'WAITING TO START';
  $('round-title').textContent = round?.title || upcoming()[0]?.title || 'Ready for the first pick?';
  $('round-status').textContent = round ? ({ live: 'BIDDING OPEN', paused: 'PAUSED', ended: 'ROUND COMPLETE', cancelled: 'CANCELLED' }[round.status]) : 'WAITING';
  $('round-status').className = `status-pill ${round?.status || ''}`;
  document.querySelector('.draft-stage').dataset.status = round?.status || 'waiting';
  $('round-subtitle').textContent = !round ? 'The host will start the first round.' : round.status === 'ended' ? (round.leaderId ? `${memberName(round.leaderId)} wins for ${number(round.currentBid)} points.` : 'No bids this round.') : round.status === 'cancelled' ? 'Round cancelled. No points were spent.' : round.status === 'paused' ? 'The host has paused the clock and bidding.' : 'Place your bid before the clock runs out.';
  const art = round || upcoming()[0], source = art?.imageUrl || placeholder;
  if ($('round-image').dataset.source !== source) { $('round-image').dataset.source = source; $('round-image').src = source; }
  $('round-image').alt = art?.imageUrl ? `Image for ${art.title}` : ''; $('image-caption').hidden = !!art?.imageUrl;
  $('current-bid').textContent = number(round?.currentBid || 0);
  $('leader-name').textContent = round?.leaderId ? memberName(round.leaderId) : 'No bids yet';
  $('my-budget').textContent = !me.canBid ? 'You are hosting as an observer.' : state.settings.budget ? `${number(balance(me))} points left in your budget` : `${number(me.spent)} points spent · unlimited budget`;
  $('player-count').textContent = state.members.length;
  const ranked = ranking();
  $('players').innerHTML = ranked.map(m => `<li class="${round?.leaderId === m.id ? 'leading' : ''}"><span class="rank">${m.canBid ? 1 + ranked.filter(x => x.canBid && wins(x.id) > wins(m.id)).length : '—'}</span><span class="avatar">${esc(m.name.slice(0, 2).toUpperCase())}</span><span class="player-name">${esc(m.name)}${m.id === session.memberId ? ' (you)' : ''}<small>${m.id === state.hostId ? 'Host · ' : ''}${m.canBid ? `${wins(m.id)} ${wins(m.id) === 1 ? 'pick' : 'picks'} won` : 'Observer'}</small></span><span class="player-points">${m.canBid ? (state.settings.budget ? number(balance(m)) : '∞') : '—'}<small>${m.canBid ? 'points left' : ''}</small></span></li>`).join('');
  $('bid-feed').innerHTML = round?.bids.length ? round.bids.slice(-20).reverse().map(b => `<li><span>${esc(memberName(b.memberId))}<small>${timeText(b.at)}</small></span><strong>${number(b.amount)} pts</strong></li>`).join('') : '<li class="empty">Accepted bids will appear here.</li>';
  $('rules-summary').textContent = `${state.settings.duration}s rounds · ${state.settings.startingBid} point opening · minimum +${state.settings.minIncrement}. ${state.settings.antiSnipe ? `Late bids leave at least ${state.settings.antiSnipe}s.` : 'Fixed deadline; no extra time.'} ${state.locked ? 'Lobby locked to new players.' : 'New players can join.'}`;
  const sig = JSON.stringify(state.settings);
  if (sig !== settingsSignature) {
    for (const [key, value] of Object.entries(state.settings)) {
      const field = $('settings-form').elements.namedItem(key);
      if (!field) continue;
      if (field.type === 'checkbox') field.checked = value;
      else field.value = Array.isArray(value) ? value.join(', ') : value;
    }
    settingsSignature = sig;
  }
  $('lock-lobby').textContent = state.locked ? 'Unlock lobby' : 'Lock lobby';
  $('adjust-points').hidden = !state.settings.allowPointAdjustments || !state.settings.budget;
  renderItems(); renderQuickBids(); if (view === 'recap') renderRecap(); updateControls(); updateTimer();
}
function renderItems() {
  const pendingItems = upcoming(), round = state.rounds.at(-1);
  $('item-count').textContent = state.items.length; $('queue-count').textContent = pendingItems.length;
  $('next-item-bar').hidden = !pendingItems.length;
  $('next-item-name').textContent = pendingItems[0]?.title || '';
  const sequence = state.rounds.map(r => ({ id: r.id, title: r.title, imageUrl: r.imageUrl, phase: r.id === round?.id && ['live', 'paused'].includes(r.status) ? 'current' : 'previous', caption: r.status === 'cancelled' ? 'Cancelled' : r.status === 'ended' ? (r.leaderId ? `${memberName(r.leaderId)} · ${r.currentBid} pts` : 'No bids') : 'Current round' }));
  sequence.push(...pendingItems.map((item, i) => ({ ...item, phase: 'upcoming', caption: i === 0 ? 'Up next' : 'Upcoming' })));
  const orderSignature = JSON.stringify(sequence);
  if ($('draft-order').dataset.signature !== orderSignature) {
    $('draft-order').dataset.signature = orderSignature;
    $('draft-order').innerHTML = sequence.length ? sequence.map(item => `<li class="${item.phase}" ${item.phase === 'current' ? 'aria-current="step"' : ''}>${thumb(item)}<span class="item-copy"><small>${esc(item.caption)}</small><strong>${esc(item.title)}</strong></span></li>`).join('') : '<li class="empty">The host can add draft items in Settings, or start a round manually.</li>';
    const current = $('draft-order').querySelector('.current');
    if (current) $('draft-order').scrollTop = current.offsetTop - $('draft-order').firstElementChild.offsetTop;
  }
  const setupSignature = JSON.stringify([state.items, pendingItems.map(i => i.id)]);
  if ($('setup-items').dataset.signature !== setupSignature) {
    $('setup-items').dataset.signature = setupSignature;
    $('setup-items').innerHTML = state.items.length ? state.items.map(item => {
      const index = pendingItems.findIndex(i => i.id === item.id);
      return `<li>${thumb(item)}<span class="item-copy">${esc(item.title)}<small>${index < 0 ? 'Already drafted / in progress' : `Upcoming · ${index + 1}`}</small></span>${index < 0 ? '' : `<span class="item-tools"><button data-item="${item.id}" data-action="up" aria-label="Move ${esc(item.title)} up" ${index === 0 ? 'data-edge="true" disabled' : ''}>↑</button><button data-item="${item.id}" data-action="down" aria-label="Move ${esc(item.title)} down" ${index === pendingItems.length - 1 ? 'data-edge="true" disabled' : ''}>↓</button><button data-item="${item.id}" data-action="remove" aria-label="Remove ${esc(item.title)}">×</button></span>`}</li>`;
    }).join('') : '<li class="empty">No items yet. Upload your list or add your first movie above. You can also name rounds as you go.</li>';
  }
}
function renderQuickBids() {
  const key = state.settings.increments.join(',');
  if ($('quick-bids').dataset.key !== key) {
    $('quick-bids').dataset.key = key;
    $('quick-bids').innerHTML = state.settings.increments.map(n => `<button type="button" data-increment="${n}">+${n}<small></small></button>`).join('');
  }
}
function updateControls() {
  if (!state || !session) return;
  const round = state.rounds.at(-1), me = state.members.find(m => m.id === session.memberId);
  const live = round?.status === 'live', active = live || round?.status === 'paused', ended = state.endedAt !== null;
  const blocked = !connected || pending || ended;
  const minimum = round?.leaderId ? round.currentBid + state.settings.minIncrement : state.settings.startingBid;
  const available = state.settings.budget ? balance(me) : 1000000;
  const canBid = !blocked && live && serverNow() < round.deadline && me.canBid && round.leaderId !== me.id;
  for (const button of $('quick-bids').querySelectorAll('button')) {
    const amount = round?.leaderId ? round.currentBid + Number(button.dataset.increment) : Math.max(state.settings.startingBid, Number(button.dataset.increment));
    button.dataset.amount = amount; button.querySelector('small').textContent = `${number(amount)} total`;
    button.disabled = !canBid || amount > available || amount > 1000000;
    button.setAttribute('aria-label', `Increase by ${button.dataset.increment}, bid ${amount} points total`);
  }
  $('open-custom').disabled = !canBid || available < minimum;
  $('custom-amount').disabled = !canBid || available < minimum || round?.id !== customRoundId;
  $('custom-amount').min = minimum; $('custom-amount').max = Math.min(available, 1000000);
  $('custom-submit').disabled = $('custom-amount').disabled;
  $('custom-context').textContent = `${round?.title || 'No round'} · Current bid: ${number(round?.currentBid || 0)} · Minimum: ${number(minimum)}`;
  if ($('custom-dialog').open && round?.id !== customRoundId) { $('custom-dialog').close(); toast('The round has changed. Review it before placing another bid.'); }
  $('bid-help').textContent = !connected ? 'Waiting for a live connection…' : ended ? 'The draft is complete. View your results in Recap.' : pending ? 'Sending your action…' : !me.canBid ? 'Use the host controls to manage the draft.' : round?.status === 'paused' ? 'Bidding is paused with the clock.' : !live ? 'Bidding opens when the host starts a round.' : serverNow() >= round.deadline ? 'Time’s up. Waiting for the confirmed result…' : round.leaderId === me.id ? 'You have the highest bid.' : available < minimum ? 'Your remaining points cannot cover the next bid.' : `Minimum bid: ${number(minimum)}. Custom bids are the total amount.`;
  for (const id of ['start-round', 'next-title', 'next-image', 'start-next']) $(id).disabled = blocked || active;
  $('pause-round').disabled = blocked || !active; $('pause-round').textContent = round?.status === 'paused' ? 'Resume clock' : 'Pause clock';
  $('end-round').disabled = blocked || !active; $('cancel-round').disabled = blocked || !active;
  $('settings-fields').disabled = blocked || active;
  $('settings-help').textContent = ended ? 'This draft is complete. Settings are read-only.' : active ? 'Finish or cancel this round before changing settings.' : 'Settings can change between rounds.';
  for (const id of ['lock-lobby', 'adjust-points', 'import-file']) $(id).disabled = blocked;
  $('finish-draft').disabled = blocked || active;
  $('export').disabled = !connected || pending;
  for (const control of $('item-form').querySelectorAll('input, button')) control.disabled = blocked;
  for (const control of $('setup-items').querySelectorAll('button')) control.disabled = blocked || control.dataset.edge === 'true';
  for (const control of $('points-form').querySelectorAll('button, input, select')) control.disabled = blocked || !state.settings.allowPointAdjustments;
}
function updateTimer() {
  if (!state) return;
  const round = state.rounds.at(-1);
  const ms = !round ? null : round.status === 'paused' ? round.remainingMs : round.status === 'live' ? Math.max(0, round.deadline - serverNow()) : 0;
  const seconds = ms === null ? null : Math.ceil(ms / 1000);
  const text = seconds === null ? '—' : seconds >= 60 ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : String(seconds);
  if ($('timer').textContent !== text) $('timer').textContent = text;
  $('timer').classList.toggle('urgent', round?.status === 'live' && seconds <= 5);
  $('timer-caption').textContent = !round ? 'READY WHEN YOU ARE' : round.status === 'paused' ? 'PAUSED' : round.status === 'live' ? (seconds === 0 ? 'CONFIRMING RESULT' : 'SECONDS REMAINING') : 'ROUND COMPLETE';
  $('ring-progress').setAttribute('stroke-dashoffset', String(458.67 * (1 - (ms === null ? 1 : Math.min(1, ms / (state.settings.duration * 1000))))));
  if (round?.status === 'live' && seconds === 0) updateControls();
}
setInterval(updateTimer, 100);

function renderRecap() {
  const completed = state.rounds.filter(r => r.status === 'ended'), awarded = completed.filter(r => r.leaderId);
  renderScoringExport(awarded);
  $('recap-status').textContent = state.endedAt !== null ? 'DRAFT COMPLETE' : 'THE DRAFT SO FAR';
  const stats = [[awarded.length, 'Picks awarded'], [state.members.filter(m => m.canBid).length, 'Drafters'], [state.rounds.reduce((n, r) => n + r.bids.length, 0), 'Accepted bids'], [state.members.reduce((n, m) => n + m.spent, 0), 'Total points spent']];
  $('recap-stats').innerHTML = stats.map(([n, title]) => `<div class="stat-card"><strong>${number(n)}</strong><span>${title}</span></div>`).join('');
  $('recap-leaderboard').innerHTML = ranking().filter(m => m.canBid).map(m => `<div class="recap-person"><div><strong>${esc(m.name)}</strong><span>${wins(m.id)} ${wins(m.id) === 1 ? 'pick' : 'picks'}</span></div><p>${number(m.spent)} spent · ${state.settings.budget ? `${number(balance(m))} remaining` : 'unlimited points'}${m.pointAdjustment ? ` · ${m.pointAdjustment > 0 ? '+' : ''}${m.pointAdjustment} adjusted` : ''}</p></div>`).join('') || '<p class="empty">No drafting players yet.</p>';
  $('history').innerHTML = state.rounds.filter(r => ['ended', 'cancelled'].includes(r.status)).map(r => `<div class="history-row"><strong>${r.number}. ${esc(r.title)}</strong><span>${r.status === 'cancelled' ? 'Cancelled' : r.leaderId ? esc(memberName(r.leaderId)) : 'No bids'}</span><span>${r.status === 'ended' && r.leaderId ? `${number(r.currentBid)} pts` : '—'}</span></div>`).join('') || '<p class="empty">Completed rounds will appear here.</p>';
  const events = [...state.events];
  for (const round of state.rounds) {
    events.push(...round.bids.map(b => ({ type: 'bid', at: b.at, actorId: b.memberId, amount: b.amount, roundId: round.id })));
    // Original-version lobbies have round history but no event log.
    if (!events.some(e => e.type === 'start' && e.roundId === round.id)) events.push({ type: 'start', at: round.startedAt, actorId: state.hostId, roundId: round.id });
    if (round.endedAt && !events.some(e => ['ended', 'cancelled'].includes(e.type) && e.roundId === round.id)) events.push({ type: round.status, at: round.endedAt, roundId: round.id, title: round.title, winnerId: round.leaderId, amount: round.currentBid });
  }
  const order = { created: -3, joined: -2, start: -1, bid: 0, ended: 1, cancelled: 1, finishDraft: 2 };
  events.sort((a, b) => a.at - b.at || (order[a.type] || 0) - (order[b.type] || 0));
  const filter = $('activity-filter').value;
  const filtered = events.filter(e => filter === 'all' || (filter === 'rounds' && ['ended', 'cancelled'].includes(e.type)) || (filter === 'bids' && e.type === 'bid') || (filter === 'points' && e.type === 'points'));
  $('recap-activity').innerHTML = filtered.slice(0, activityLimit).map(e => {
    const actor = memberName(e.actorId), title = state.rounds.find(r => r.id === e.roundId)?.title || '';
    const labels = { created: `${actor} created the lobby`, joined: `${actor} joined`, start: `${actor} started a round`, bid: `${actor} bid ${number(e.amount)} points`, pause: `${actor} paused the round`, resume: `${actor} resumed the round`, ended: e.winnerId ? `${memberName(e.winnerId)} won for ${number(e.amount)} points` : 'Round ended with no bids', cancelled: 'Round cancelled · no points spent', settings: `${actor} updated draft settings`, itemsAdd: `${actor} added ${e.count} draft items`, itemRemove: `${actor} removed an upcoming item`, itemMove: `${actor} reordered an upcoming item`, points: `${actor} adjusted ${memberName(e.memberId)} by ${e.amount > 0 ? '+' : ''}${e.amount} points`, lock: `${actor} ${e.locked ? 'locked' : 'unlocked'} the lobby`, finishDraft: `${actor} finished the draft` };
    const detail = e.type === 'points' ? e.reason : ['start', 'bid', 'pause', 'resume', 'ended', 'cancelled'].includes(e.type) ? title : e.type === 'settings' && e.settings ? `${e.settings.duration}s rounds · ${e.settings.budget || 'unlimited'} starting points` : '';
    return `<li><time datetime="${new Date(e.at).toISOString()}">${timeText(e.at)}</time><div><strong>${esc(labels[e.type] || e.type)}</strong>${detail ? `<small>${esc(detail)}</small>` : ''}</div></li>`;
  }).join('') || '<li class="empty">No matching activity yet.</li>';
  $('more-activity').hidden = filtered.length <= activityLimit;
}

function renderScoringExport(awarded) {
  const host = state.hostId === session.memberId;
  $('scoring-export').hidden = !host;
  const finished = state.endedAt !== null;
  const form = $('scoring-form');
  $('scoring-locked').hidden = finished;
  form.hidden = !finished || !host;
  if (form.hidden) return;

  const key = `${sessionKey}:scoring:${state.code}:${state.hostId}`;
  if (scoringKey === key) return;
  scoringKey = key;
  const saved = storageRead('localStorage', key) || {};
  form.elements.competition.value = saved.competition ?? '';
  form.elements.pull_through.value = saved.pull_through ?? '';
  const itemIds = new Map(state.items.map(item => [item.id, releaseId(item.imdb_id)]));
  const purchases = awarded.map(round => ({ ...round, imdbId: itemIds.get(round.itemId) || '' }));
  const missing = purchases.filter(round => !round.imdbId);
  $('scoring-release-fields').innerHTML = missing.map(round => `<label>${round.number}. ${esc(round.title)}<input name="${esc(round.id)}" pattern="rl[0-9]+" placeholder="rl1234567890" required></label>`).join('');
  $('scoring-releases').hidden = missing.length === 0;
  for (const round of missing) form.elements.namedItem(round.id).value = saved[round.id] ?? '';
  form.oninput = () => {
    const fields = Object.fromEntries(new FormData(form));
    const competition = fields.competition.trim();
    const pull_through = fields.pull_through;
    const ready = Boolean(competition && form.checkValidity());
    $('scoring-help').hidden = ready;
    $('scoring-output').hidden = !ready;
    $('copy-scoring-json').hidden = !ready;
    const rows = ready ? state.members.filter(member => member.canBid).map(member => ({
      name: member.name,
      pull_through,
      competition,
      movies: purchases.filter(round => round.leaderId === member.id).map(round => ({
        title: round.title,
        imdb_id: round.imdbId || releaseId(fields[round.id]),
        points: round.currentBid
      }))
    })) : null;
    $('scoring-json').value = rows ? JSON.stringify(rows, null, 2) : '';
    try { localStorage.setItem(key, JSON.stringify(fields)); } catch {}
  };
  form.oninput();
}

$('scoring-form').addEventListener('submit', event => event.preventDefault());
$('copy-scoring-json').addEventListener('click', async () => {
  const output = $('scoring-json');
  try { await navigator.clipboard.writeText(output.value); toast('Scoring JSON copied.'); }
  catch { output.focus(); output.select(); toast('Scoring JSON selected. Copy it from the preview.'); }
});

function showEntry(kind) {
  $('entry-title').textContent = kind === 'create' ? 'Create a lobby' : 'Join a lobby';
  $('create-form').hidden = kind !== 'create'; $('join-form').hidden = kind !== 'join';
  $('entry-dialog').showModal(); $(`${kind}-form`).querySelector('input').focus();
}
$('open-create').addEventListener('click', () => showEntry('create'));
$('open-join').addEventListener('click', () => showEntry('join'));
$('app-home').addEventListener('click', () => { if (session) goHome(); else window.scrollTo(0, 0); });
$('menu-toggle').addEventListener('click', () => { $('navigation-dialog').showModal(); $('menu-toggle').setAttribute('aria-expanded', 'true'); });
$('navigation-dialog').addEventListener('close', () => $('menu-toggle').setAttribute('aria-expanded', 'false'));
// Supporting panels stay open on laptops and become compact sections on phones.
const compactScreen = matchMedia('(max-width: 760px)');
const shortScreen = matchMedia('(max-height: 700px)');
function sizePanels() {
  for (const panel of document.querySelectorAll('.responsive-panel')) panel.open = !compactScreen.matches && !(panel.id === 'host-controls' && shortScreen.matches);
}
sizePanels(); compactScreen.addEventListener('change', sizePanels);
shortScreen.addEventListener('change', () => {
  // Phone keyboard/viewport changes must preserve sections the user opened.
  if (!compactScreen.matches) $('host-controls').open = !shortScreen.matches;
});
for (const summary of document.querySelectorAll('.responsive-panel > summary')) summary.addEventListener('click', event => { if (!compactScreen.matches && summary.parentElement.id !== 'host-controls') event.preventDefault(); });
for (const button of document.querySelectorAll('[data-close]')) button.addEventListener('click', () => $(button.dataset.close).close());
for (const button of document.querySelectorAll('[data-view]')) button.addEventListener('click', () => setView(button.dataset.view));
$('go-draft').addEventListener('click', () => setView('draft')); $('edit-settings').addEventListener('click', () => setView('setup'));
for (const kind of ['create', 'join']) $(`${kind}-form`).addEventListener('submit', async event => {
  event.preventDefault(); const form = event.currentTarget, button = form.querySelector('button'); button.disabled = true;
  const data = new FormData(form), name = data.get('name').trim();
  try {
    const result = await request(kind === 'create' ? '/api/lobbies' : `/api/lobbies/${data.get('code').trim().toUpperCase()}/join`, { method: 'POST', auth: false, body: kind === 'create' ? { name, title: data.get('title'), hostPlays: data.has('hostPlays') } : { name } });
    await enterSession({ ...result, name }, kind === 'create' ? 'setup' : 'draft');
  } catch (error) { toast(error.status ? error.message : 'Could not reach the draft server. Make sure it is running.', true); }
  finally { button.disabled = false; }
});
$('resume-session').addEventListener('click', () => { const saved = storageRead('localStorage', sessionKey); if (saved) enterSession(saved); });
$('leave').addEventListener('click', goHome);
$('quick-bids').addEventListener('click', event => {
  const button = event.target.closest('button'); if (!button || button.disabled) return;
  const round = state.rounds.at(-1); command('bid', { amount: Number(button.dataset.amount), roundId: round.id, expectedBid: round.currentBid });
});
$('open-custom').addEventListener('click', () => { customRoundId = state.rounds.at(-1).id; $('custom-amount').value = ''; updateControls(); $('custom-dialog').showModal(); $('custom-amount').focus(); });
$('custom-bid-form').addEventListener('submit', async event => {
  event.preventDefault(); const round = state?.rounds.at(-1); if (!round || round.id !== customRoundId) return;
  if (await command('bid', { amount: Number($('custom-amount').value), roundId: customRoundId, expectedBid: round.currentBid })) $('custom-dialog').close();
});
$('round-form').addEventListener('submit', async event => {
  event.preventDefault(); if (await command('start', { title: $('next-title').value.trim(), imageUrl: $('next-image').value.trim() })) { event.target.reset(); setView('draft'); }
});
$('start-next').addEventListener('click', async () => { const item = upcoming()[0]; if (item && await command('start', { itemId: item.id })) setView('draft'); });
$('pause-round').addEventListener('click', () => command(state.rounds.at(-1).status === 'paused' ? 'resume' : 'pause', { roundId: state.rounds.at(-1).id }));
async function confirmAction(title, copy) {
  $('confirm-title').textContent = title; $('confirm-copy').textContent = copy;
  const dialog = $('confirm-dialog'); dialog.returnValue = 'cancel'; dialog.showModal();
  return new Promise(resolve => dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), { once: true }));
}
for (const type of ['end', 'cancel']) $(`${type}-round`).addEventListener('click', async () => {
  const roundId = state.rounds.at(-1).id;
  if (await confirmAction(type === 'end' ? 'End and award this round?' : 'Cancel this round?', type === 'end' ? 'The highest bid when the server receives this action wins. Points will be deducted from the winner’s budget.' : 'No points will be spent. A queued item will return to the upcoming list.')) command(type, { roundId });
});
$('finish-draft').addEventListener('click', async () => {
  if (await confirmAction('Finish this draft?', `${upcoming().length ? `${upcoming().length} queued items are still undrafted. ` : ''}This closes the lobby to new rounds and players. Everyone will see the recap, and existing sessions can return to it.`)) command('finishDraft');
});
$('lock-lobby').addEventListener('click', () => command('lock', { locked: !state.locked }));
$('settings-form').addEventListener('submit', async event => {
  event.preventDefault(); const data = new FormData(event.currentTarget), config = {};
  for (const [key, value] of data) config[key] = key === 'increments' ? value.split(',').map(x => Number(x.trim())) : Number(value);
  config.allowPointAdjustments = data.has('allowPointAdjustments');
  if (await command('settings', { settings: config })) toast('Draft settings saved for everyone.');
});
$('item-form').addEventListener('submit', async event => {
  event.preventDefault(); if (await command('itemsAdd', { items: [{ title: $('item-title').value.trim(), imageUrl: $('item-image').value.trim() }] })) { event.target.reset(); toast('Item added to the draft order.'); }
});
$('setup-items').addEventListener('click', event => {
  const button = event.target.closest('button'); if (!button || button.disabled) return;
  command(button.dataset.action === 'remove' ? 'itemRemove' : 'itemMove', { itemId: button.dataset.item, ...(button.dataset.action !== 'remove' ? { direction: button.dataset.action === 'up' ? -1 : 1 } : {}) });
});
$('import-file').addEventListener('change', async event => {
  const file = event.target.files[0]; if (!file) return;
  const run = generation;
  try {
    if (file.size > 1000000) throw new Error('Choose a file smaller than 1 MB.');
    const items = parseDraftFile(await file.text(), file.name);
    if (run !== generation) return;
    if (await command('itemsAdd', { items })) toast(`Imported ${items.length} draft items.`);
  } catch (error) { toast(error.message, true); }
  finally { event.target.value = ''; }
});
function download(content, name, type) {
  const url = URL.createObjectURL(new Blob([content], { type })), link = document.createElement('a');
  link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
$('download-template').addEventListener('click', () => download('Movie Title,Release,Image URL,Description,Release Date,Rating,Purchased,Spent\r\nThe Princess Bride,,,,,,,\r\nBack to the Future,,,,,,,\r\n', 'movie-draft-template.csv', 'text/csv'));
$('adjust-points').addEventListener('click', () => {
  $('points-player').innerHTML = state.members.filter(m => m.canBid).map(m => `<option value="${m.id}">${esc(m.name)} · ${number(balance(m))} left</option>`).join('');
  $('points-form').reset(); $('points-dialog').showModal();
});
$('points-form').addEventListener('submit', async event => {
  event.preventDefault(); if (await command('points', { memberId: $('points-player').value, amount: Number($('points-amount').value), reason: $('points-reason').value.trim() })) { $('points-dialog').close(); toast('Point adjustment saved in the recap.'); }
});
$('copy-invite').addEventListener('click', async () => {
  const url = inviteLink(location.href, apiBase, state.code);
  try { await navigator.clipboard.writeText(url); toast('Invite link copied.'); }
  catch { toast(`Lobby code: ${state.code}. Share this page’s address and the code.`); }
});
$('export').addEventListener('click', async () => {
  try { const code = session.code, data = await request(`/api/lobbies/${code}/export`); download(JSON.stringify(data, null, 2), `draft-${code}.json`, 'application/json'); }
  catch (error) { toast(error.message, true); }
});
$('activity-filter').addEventListener('change', () => { activityLimit = 100; renderRecap(); });
$('more-activity').addEventListener('click', () => { activityLimit += 100; renderRecap(); });
document.addEventListener('error', event => {
  if (event.target instanceof HTMLImageElement && event.target.getAttribute('src') !== placeholder) event.target.src = placeholder;
}, true);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && session) { lastSync = 0; pollController?.abort(); } });
window.addEventListener('offline', () => { if (session) { setConnected(false); pollController?.abort(); } });
window.addEventListener('online', () => { lastSync = 0; if (session) pollController?.abort(); });
if (!endpoint.available) {
  $('event-notice').textContent = endpoint.message;
  $('event-notice').hidden = false;
  $('open-create').disabled = true; $('open-join').disabled = true;
} else {
  const tabSession = storageRead('sessionStorage', sessionKey);
  if (tabSession?.token && (!codeFromLink || codeFromLink.toUpperCase() === tabSession.code)) enterSession(tabSession);
  else if (codeFromLink) showEntry('join');
}
