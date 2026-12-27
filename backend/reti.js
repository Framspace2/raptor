// Richieste verso indirizzi scelti dagli utenti (webhook, CalDAV) senza aprire
// la rete interna (SSRF). Loopback, link-local (169.254.x), metadati dei cloud,
// multicast e indirizzi non instradabili sono sempre vietati; le reti private
// (10.x, 192.168.x, …) solo se chi gestisce il server lo permette.
const http = require('http');
const https = require('https');
const dns = require('dns');
const net = require('net');

const bare = (h) => String(h).replace(/^\[|\]$/g, '');

// Metadati dei cloud (credenziali della macchina) fuori da 169.254.x.
const META = new Set(['100.100.100.200', '168.63.129.16', '192.0.0.192']);
const META6 = new Set(['fd00:ec2:0:0:0:0:0:254', 'fd20:ce:0:0:0:0:0:254']);
function v4Kind(a) {
  const p = a.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return 'blocked';
  if (p[0] === 127 || p[0] === 0 || (p[0] === 169 && p[1] === 254) || p[0] >= 224 || META.has(a) || (p[0] === 198 && (p[1] & 254) === 18)) return 'blocked';
  // 100.64/10: reti dei provider e VPN come Tailscale.
  if (p[0] === 10 || (p[0] === 100 && p[1] >= 64 && p[1] <= 127) || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168)) return 'private';
  return 'public';
}
// Gli otto gruppi di un IPv6, qualunque sia la forma in cui è scritto.
function groups(ip) {
  const s = new URL(`http://[${ip.replace(/%.*$/, '')}]/`).hostname.slice(1, -1);
  const [a, b] = s.split('::').map((x) => (x ? x.split(':') : []));
  return (b ? [...a, ...Array(8 - a.length - b.length).fill('0'), ...b] : a).map((x) => parseInt(x, 16));
}
function ipKind(ip) {
  if (!net.isIPv6(ip)) return v4Kind(ip);
  const g = groups(ip);
  const v4 = (hi, lo) => v4Kind([hi >> 8, hi & 255, lo >> 8, lo & 255].join('.'));
  const zero = (n) => g.slice(0, n).every((x) => x === 0);
  // IPv4 dentro un IPv6: conta l'IPv4 (::ffff:a.b.c.d, ::a.b.c.d, NAT64, 6to4).
  if (zero(6) || (zero(5) && g[5] === 0xffff) || (zero(4) && g[4] === 0xffff && g[5] === 0)) return v4(g[6], g[7]);
  if (g[0] === 0x64 && g[1] === 0xff9b) return g.slice(2, 6).every((x) => x === 0) ? v4(g[6], g[7]) : 'blocked';
  if (g[0] === 0x2002) return v4(g[1], g[2]);
  if (g[0] === 0x2001 && g[1] === 0) return 'blocked';                       // Teredo
  if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xff00) === 0xff00) return 'blocked'; // link-local, multicast
  if (META6.has(g.map((x) => x.toString(16)).join(':'))) return 'blocked';
  if ((g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xffc0) === 0xfec0) return 'private'; // ULA, site-local
  return 'public';
}

// check(ip) dà il motivo del rifiuto, o null. Il lookup controlla l'indirizzo
// usato davvero per la connessione: vale anche contro il DNS rebinding.
const guard = (allowPrivate, privateMsg = 'indirizzo non permesso') => {
  const check = (ip) => { const k = ipKind(ip); return k === 'public' || (k === 'private' && allowPrivate()) ? null : k === 'private' ? privateMsg : 'indirizzo non permesso'; };
  const denied = (why) => Object.assign(new Error(why), { denied: true });
  return {
    // Per un IP scritto nell'indirizzo Node non chiama lookup: si guarda prima.
    literal(u) { const h = bare(u.hostname); const why = net.isIP(h) ? check(h) : null; if (why) throw denied(why); },
    lookup(host, opts, cb) {
      dns.lookup(host, { ...opts, all: true }, (err, list) => {
        if (err) return cb(err);
        const ok = list.filter((x) => !check(x.address));
        if (!ok.length) return cb(denied(check(list[0].address)));
        if (opts && opts.all) return cb(null, ok);
        cb(null, ok[0].address, ok[0].family);
      });
    },
  };
};

const MAX_BODY = 100 * 1024 * 1024;
function once(u, { method, headers, body, signal }, g, max) {
  return new Promise((resolve, reject) => {
    const fail = (e) => reject(e.denied || e.name === 'AbortError' || e.name === 'TimeoutError' ? e : Object.assign(new Error(e.tooBig ? 'Risposta troppo grande' : 'Server non raggiungibile'), { cause: e }));
    const data = body == null ? null : Buffer.from(body);
    const req = (u.protocol === 'https:' ? https : http).request(u, { method, signal, lookup: g.lookup, agent: false, headers: { 'User-Agent': 'Raptor/1', 'Accept-Encoding': 'identity', ...headers, ...(data ? { 'Content-Length': data.length } : {}) } }, (res) => {
      const parts = [];
      let size = 0;
      res.on('data', (c) => { size += c.length; if (size > max) res.destroy(Object.assign(new Error('risposta troppo grande'), { tooBig: true })); else parts.push(c); });
      res.on('error', fail);
      res.on('end', () => {
        const ok = res.statusCode >= 200 && res.statusCode < 300, enc = res.headers['content-encoding'];
        if (ok && size && enc && enc.toLowerCase() !== 'identity') return reject(new Error(`Il server risponde in forma compressa (${enc}) anche se non richiesto`));
        resolve({ status: res.statusCode, ok,
        headers: { get: (k) => { const v = res.headers[k.toLowerCase()]; return v == null ? null : Array.isArray(v) ? v.join(', ') : v; } }, text: async () => Buffer.concat(parts).toString('utf8') });
      });
    });
    req.on('error', fail);
    req.end(data);
  });
}
// Come fetch, per quello che serve qui, ma ogni indirizzo si controlla: quello
// dato e quelli a cui rimanda il server. `url(u)` rifiuta i protocolli non voluti;
// oltre `max` byte si smette di scaricare.
function safeFetch(g, url, max = MAX_BODY) {
  return async (address, { method = 'GET', headers = {}, body, signal } = {}) => {
    let u = new URL(address);
    for (let hop = 0; ; hop++) {
      url(u);
      g.literal(u);
      const res = await once(u, { method, headers, body, signal }, g, max);
      const to = [301, 302, 303, 307, 308].includes(res.status) && res.headers.get('location');
      if (!to) return res;
      if (hop >= 5) throw new Error('Troppi rimandi dal server');
      const next = new URL(to, u);
      if (next.origin !== u.origin) headers = Object.fromEntries(Object.entries(headers).filter(([k]) => k.toLowerCase() !== 'authorization'));
      if (res.status === 303) { method = 'GET'; body = undefined; }
      u = next;
    }
  };
}

module.exports = { ipKind, guard, safeFetch };
