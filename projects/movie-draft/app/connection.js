// Shared by the browser and desktop host. Event links carry the live server;
// the static website never needs to be rebuilt when a tunnel address changes.
export const website = 'https://kameronyork.com/projects/movie-draft/app/';
export const websiteOrigins = ['https://kameronyork.com', 'https://www.kameronyork.com', 'https://kameronyork.github.io'];
const loopback = url => ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);

export function serverOrigin(value, page) {
  const url = new URL(value);
  const local = page && loopback(new URL(page)) && loopback(url) && url.protocol === 'http:';
  const hosted = url.protocol === 'https:' && !url.port &&
    (/^[a-z0-9-]+\.trycloudflare\.com$/.test(url.hostname) || url.hostname === 'draft-api.kameronyork.com');
  if ((!local && !hosted) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('This invite does not contain a supported draft server. Ask your host for a new invite.');
  }
  return url.origin;
}

export function connection(page) {
  const url = new URL(page), value = url.searchParams.get('server');
  if (value !== null) {
    try { return { apiBase: serverOrigin(value, page), available: true }; }
    catch { return { apiBase: '', available: false, message: 'This invite is invalid. Ask your host for a new invite link.' }; }
  }
  if (websiteOrigins.includes(url.origin)) {
    return { apiBase: '', available: false, message: 'Open the invite link from your host to join a live draft. Your host sends it when the draft is ready.' };
  }
  return { apiBase: '', available: true };
}

export function inviteLink(page, apiBase, code) {
  const url = new URL(page);
  url.search = ''; url.hash = '';
  if (apiBase) url.searchParams.set('server', serverOrigin(apiBase, page));
  if (code) url.searchParams.set('lobby', code);
  return url.href;
}
