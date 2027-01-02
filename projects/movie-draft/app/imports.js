// CSV with quoted commas, newlines, escaped quotes, and optional BOMs.
export function parseCSV(text) {
  const rows = []; let row = [], field = '', quoted = false, closed = false;
  text = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') { quoted = false; closed = true; }
      else field += c;
    } else if (c === '"') {
      if (field || closed) throw new Error('Unexpected quote in CSV. Put the entire field inside quotes.');
      quoted = true;
    } else if (c === ',' || c === '\n' || c === '\r') {
      row.push(field); field = ''; closed = false;
      if (c !== ',') { rows.push(row); row = []; if (c === '\r' && text[i + 1] === '\n') i++; }
    } else {
      if (closed) { if (c === ' ' || c === '\t') continue; throw new Error('Unexpected characters after a quoted CSV field.'); }
      field += c;
    }
  }
  if (quoted) throw new Error('The CSV has an unclosed quoted field.');
  if (field || row.length || closed) { row.push(field); rows.push(row); }
  return rows.filter(row => row.some(cell => cell.trim()));
}

export function releaseId(value) {
  const id = typeof value === 'string' ? value.trim() : '';
  return /^rl[0-9]+$/.test(id) ? id : '';
}

export function parseDraftFile(text, filename) {
  let items;
  if (/\.json$/i.test(filename)) {
    let json;
    try { json = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { throw new Error('This file is not valid JSON.'); }
    items = Array.isArray(json) ? json : json?.items;
    if (!Array.isArray(items)) throw new Error('JSON must be an array of items, or an object with an items array.');
  } else if (/\.csv$/i.test(filename)) {
    const rows = parseCSV(text);
    const header = rows.shift()?.map(s => s.trim().toLowerCase());
    const title = header?.findIndex(name => ['movie title', 'title'].includes(name));
    const image = header?.findIndex(name => ['image url', 'imageurl'].includes(name));
    const release = header?.findIndex(name => ['release', 'imdb_id'].includes(name));
    if (title === undefined || title < 0) throw new Error('CSV needs a Movie Title or title column. Add an optional Image URL column for images.');
    items = rows.map((row, i) => {
      if (row.length !== header.length) throw new Error(`CSV row ${i + 2} has ${row.length} fields; expected ${header.length}.`);
      return { title: row[title], imageUrl: image >= 0 ? row[image] : '', imdb_id: release >= 0 ? row[release] : '' };
    });
  } else throw new Error('Choose a .csv or .json file.');
  if (!items.length || items.length > 500) throw new Error('Import between 1 and 500 items at a time.');
  return items.map((value, i) => {
    const item = typeof value === 'string' ? { title: value } : value;
    const title = item?.['Movie Title'] ?? item?.title;
    if (typeof title !== 'string' || !title.trim() || title.trim().length > 100) throw new Error(`Item ${i + 1} needs a title of 1–100 characters.`);
    const imageUrl = item['Image URL'] ?? item.imageUrl ?? '';
    if (typeof imageUrl !== 'string' || imageUrl.length > 2048) throw new Error(`Item ${i + 1} has an invalid image URL.`);
    if (imageUrl) {
      try { const url = new URL(imageUrl); if (url.protocol !== 'https:' || url.username || url.password) throw 0; }
      catch { throw new Error(`Item ${i + 1} needs an HTTPS image URL without credentials.`); }
    }
    const id = releaseId(item.imdb_id ?? item.Release);
    return { title: title.trim(), imageUrl, ...(id ? { imdb_id: id } : {}) };
  });
}
