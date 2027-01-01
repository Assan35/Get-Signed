// Opens a job link someone pasted and returns the advert as plain text.
// It reads one page per press, follows each site's robots.txt rules, and never
// tries to get round a site that says no.
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const AGENT = 'GetSignedBot/1.0 (+https://get-signed-theta.vercel.app/faq.html)';
const PASTE = ' Copy the advert text from the page and paste that in instead.';

class Problem extends Error {}

function isPrivate(ip) {
  if (ip.includes(':')) return !/^[23]/.test(ip); // only ordinary public IPv6
  const [a, b] = ip.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || b === 0)) ||
    (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19));
}

async function checkAddress(text) {
  let url;
  try { url = new URL(text); } catch (e) { throw new Problem('That doesn\'t look like a full link.' + PASTE); }
  if (url.protocol === 'http:') url.protocol = 'https:';
  const host = url.hostname;
  if (url.protocol !== 'https:' || url.port || url.username || url.password ||
      isIP(host.replace(/[[\]]/g, '')) || !host.includes('.')) {
    throw new Problem('We can\'t open that kind of link.' + PASTE);
  }
  let found;
  try { found = await lookup(host, { all: true }); } catch (e) { throw new Problem('We couldn\'t find that website. Check the link.'); }
  if (!found.length || found.some(x => isPrivate(x.address))) throw new Problem('We can\'t open that kind of link.' + PASTE);
  return url;
}

// Follows up to four redirects, checking every address on the way
async function open(start, limit, onHop) {
  let url = await checkAddress(start);
  for (let hop = 0; hop < 5; hop++) {
    if (onHop) await onHop(url);
    const res = await fetch(url, {
      redirect: 'manual',
      headers: { 'user-agent': AGENT, accept: 'text/html,text/plain' },
      signal: AbortSignal.timeout(9000)
    });
    const next = res.status >= 300 && res.status < 400 && res.headers.get('location');
    if (next) { url = await checkAddress(new URL(next, url).href); continue; }
    if (!res.ok || !res.body) return { ok: false, status: res.status, text: '' };
    const reader = res.body.getReader(), parts = [];
    let size = 0;
    while (size < limit) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value); size += value.length;
    }
    reader.cancel().catch(() => {});
    return { ok: true, status: res.status, text: Buffer.concat(parts).toString('utf8') };
  }
  throw new Problem('That link keeps sending us somewhere else.' + PASTE);
}

// Does the site's robots.txt let us read this page?
export function allowed(robots, path) {
  const groups = [];
  let group = null, naming = false;
  for (const raw of robots.split(/\r?\n/)) {
    const m = raw.replace(/#.*/, '').match(/^\s*([\w-]+)\s*:\s*(.*?)\s*$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    if (key === 'user-agent') {
      if (!naming) { group = { names: [], rules: [] }; groups.push(group); }
      group.names.push(m[2].toLowerCase()); naming = true;
    } else {
      naming = false;
      if (group && (key === 'allow' || key === 'disallow') && m[2]) group.rules.push([key === 'allow', m[2]]);
    }
  }
  const mine = groups.filter(g => g.names.includes('getsignedbot'));
  const rules = (mine.length ? mine : groups.filter(g => g.names.includes('*'))).flatMap(g => g.rules);
  let best = [true, ''];
  for (const [ok, rule] of rules) {
    const pattern = '^' + rule.replace(/[.+?^{}()|[\]\\]/g, '\\$&').replace(/\*+/g, '.*').replace(/\$(?!$)/g, '\\$');
    if (new RegExp(pattern).test(path) && (rule.length > best[1].length || (rule.length === best[1].length && ok))) best = [ok, rule];
  }
  return best[0];
}

const SIGNS = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', pound: '£', rsquo: '’', lsquo: '‘', ndash: '-', mdash: '-', bull: '-', hellip: '...' };
function decode(s) {
  return s.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (all, n) => {
    if (n[0] !== '#') return SIGNS[n.toLowerCase()] || all;
    const code = /^#x/i.test(n) ? parseInt(n.slice(2), 16) : Number(n.slice(1));
    return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
  });
}
function plain(html) {
  return decode(String(html || '')
    .replace(/<(script|style|noscript|svg|head|nav|footer|header)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h\d|\/tr)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, ' '))
    .replace(/[^\S\n]+/g, ' ').replace(/ ?\n[\s]*/g, '\n').trim();
}

export function readAdvert(html) {
  const items = [];
  const gather = x => {
    if (Array.isArray(x)) x.forEach(gather);
    else if (x && typeof x === 'object') { items.push(x); gather(x['@graph']); }
  };
  for (const m of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try { gather(JSON.parse(m[1])); } catch (e) {}
  }
  const is = (x, type) => [].concat(x['@type'] || []).includes(type);
  const job = items.find(x => is(x, 'JobPosting'));
  if (job) {
    const org = job.hiringOrganization, spot = [].concat(job.jobLocation || [])[0];
    const where = spot && spot.address;
    const text = [
      plain(job.title),
      plain(typeof org === 'string' ? org : org && org.name),
      plain(typeof where === 'string' ? where : where && [where.addressLocality, where.addressRegion].filter(x => typeof x === 'string').join(', ')),
      plain(decode(String(job.description || '')))
    ].filter(Boolean).join('\n');
    if (text.length > 150) return text.slice(0, 15000);
  }
  if (items.some(x => is(x, 'ItemList') || is(x, 'SearchResultsPage'))) {
    throw new Problem('That link is a list of jobs. Open the one you like, then copy the link from that page.');
  }
  const body = plain((html.match(/<main\b[\s\S]*?<\/main>/i) || [html])[0]);
  if (body.length < 500) throw new Problem('We couldn\'t find the advert on that page.' + PASTE);
  return body.slice(0, 15000);
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  const link = String((req.body && req.body.link) || '').trim();
  if (!link || link.length > 2000) return res.status(400).json({ error: 'Paste a job link first.' });
  try {
    const seen = {};
    const page = await open(link, 3000000, async url => {
      if (!(url.origin in seen)) {
        const r = await open(url.origin + '/robots.txt', 500000).catch(() => null);
        // No robots.txt means there are no rules. If the site blocks or fails us, take it as a no.
        seen[url.origin] = !r || r.status === 401 || r.status === 403 || r.status === 429 || r.status >= 500 ? null : r.text;
      }
      if (seen[url.origin] === null || !allowed(seen[url.origin], url.pathname + url.search)) {
        throw new Problem('That site doesn\'t let other websites read its adverts.' + PASTE);
      }
    });
    if (page.status === 404 || page.status === 410) throw new Problem('That advert isn\'t there any more. Try another one.');
    if (!page.ok) throw new Problem('That site wouldn\'t let us open the advert.' + PASTE);
    return res.status(200).json({ advert: readAdvert(page.text) });
  } catch (err) {
    return res.status(err instanceof Problem ? 422 : 500).json({ error: err instanceof Problem ? err.message : 'We couldn\'t open that link.' + PASTE });
  }
}
