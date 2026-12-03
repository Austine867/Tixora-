// Builds one small static page per published TIXORA event at /e/<event-id>/
// so WhatsApp / Facebook / X can show the event poster when a link is shared.
// Uses only public data (published events + ticket prices) with the public anon key.
import fs from 'node:fs';
import path from 'node:path';

const SITE = process.env.SITE_URL || 'https://tixora.co.za';
const SUPABASE_URL = process.env.SUPABASE_URL || 'https://vfzcpyccguffgxujwlno.supabase.co';
const KEY = process.env.SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_2PEp2QxIs6xVW6eSZhMDBA_WmIH7GHo';
const OUT = process.env.OUT_DIR || 'e';
const FALLBACK_IMG = SITE + '/icons/icon-512x512.png';

let sharp = null;
try { sharp = (await import('sharp')).default; } catch (_) { console.log('sharp not available: using the original poster URL'); }

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function api(table, query) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${table}?${query}`, {
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Accept-Profile': 'tixora' }
  });
  if (!r.ok) throw new Error(`${table}: HTTP ${r.status} ${await r.text()}`);
  return r.json();
}

function fmtDate(d) {
  try { return new Date(d + 'T12:00:00Z').toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }); }
  catch (_) { return d; }
}

async function makeImage(ev, dir) {
  const marker = `poster:${ev.poster_url || ''}`;
  const htmlPath = path.join(dir, 'index.html');
  const imgPath = path.join(dir, 'og.jpg');
  if (!ev.poster_url || !/^https:\/\//.test(ev.poster_url)) return { url: FALLBACK_IMG, marker };
  if (!sharp) return { url: ev.poster_url, marker };
  try {
    const prev = fs.existsSync(htmlPath) ? fs.readFileSync(htmlPath, 'utf8') : '';
    if (fs.existsSync(imgPath) && prev.includes(`<!--${marker}-->`)) return { url: `${SITE}/e/${ev.id}/og.jpg`, marker };
    const res = await fetch(ev.poster_url);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const buf = Buffer.from(await res.arrayBuffer());
    // 1200x630 card: whole poster visible (never cropped), dark brand background
    const out = await sharp(buf).rotate()
      .resize(1200, 630, { fit: 'contain', background: { r: 10, g: 14, b: 40, alpha: 1 } })
      .flatten({ background: { r: 10, g: 14, b: 40 } })
      .jpeg({ quality: 82, mozjpeg: true }).toBuffer();
    fs.writeFileSync(imgPath, out);
    return { url: `${SITE}/e/${ev.id}/og.jpg`, marker };
  } catch (e) {
    console.log('image fallback for', ev.id, e.message);
    return { url: ev.poster_url, marker };
  }
}

function page(ev, desc, img, marker) {
  const url = `${SITE}/e/${ev.id}/`;
  const target = `${SITE}/#event-${ev.id}`;
  const title = `${ev.title} | TIXORA Digital`;
  return `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${esc(url)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="TIXORA Digital">
<meta property="og:title" content="${esc(ev.title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(url)}">
<meta property="og:image" content="${esc(img)}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(ev.title)}">
<meta name="twitter:description" content="${esc(desc)}">
<meta name="twitter:image" content="${esc(img)}">
<!--${esc(marker)}-->
<script>location.replace(${JSON.stringify(target)});</script>
</head><body style="font-family:system-ui,sans-serif;background:#0a0e28;color:#fff;text-align:center;padding:40px">
<h1>${esc(ev.title)}</h1><p>${esc(desc)}</p>
<p><a style="color:#f472b6" href="${esc(target)}">Open the event and buy tickets on TIXORA Digital</a></p>
</body></html>
`;
}

const events = await api('events', 'select=id,title,city,venue_name,event_date,start_time,poster_url,updated_at&status=eq.published&limit=1000');
const tts = await api('ticket_types', 'select=event_id,price&limit=5000').catch(() => []);
const minPrice = new Map(), maxPrice = new Map();
for (const t of tts) {
  const p = Number(t.price);
  if (!minPrice.has(t.event_id) || p < minPrice.get(t.event_id)) minPrice.set(t.event_id, p);
  if (!maxPrice.has(t.event_id) || p > maxPrice.get(t.event_id)) maxPrice.set(t.event_id, p);
}

fs.mkdirSync(OUT, { recursive: true });
const keep = new Set();
for (const ev of events) {
  if (!UUID.test(ev.id)) continue;
  keep.add(ev.id);
  const dir = path.join(OUT, ev.id);
  fs.mkdirSync(dir, { recursive: true });
  const { url, marker } = await makeImage(ev, dir);
  const mp = minPrice.get(ev.id);
  const xp = maxPrice.get(ev.id);
  const priceTxt = mp === undefined ? '' : (mp === 0 && xp === 0 ? ' Free entry.' : mp === 0 ? ' Free and paid tickets.' : ` Tickets from R${mp.toFixed(2).replace(/\.00$/, '')}.`);
  const desc = `${fmtDate(ev.event_date)}${ev.start_time ? ' at ' + String(ev.start_time).slice(0, 5) : ''} - ${ev.venue_name || ''}${ev.city ? ', ' + ev.city : ''}.${priceTxt} Get your tickets on TIXORA Digital.`;
  fs.writeFileSync(path.join(dir, 'index.html'), page(ev, desc, url, marker));
}
// remove pages for events that are no longer published
for (const d of fs.readdirSync(OUT)) {
  if (UUID.test(d) && !keep.has(d)) fs.rmSync(path.join(OUT, d), { recursive: true, force: true });
}
console.log(`Share pages: ${keep.size} published event(s)`);
