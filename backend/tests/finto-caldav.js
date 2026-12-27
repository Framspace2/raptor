// Un server CalDAV finto in memoria, per i test dei calendari. d.collections: i
// calendari oltre a «lavoro» (nome del percorso → XML in più); d.me: gli indirizzi
// della persona; d.schedule: il server spedisce gli inviti da sé.
const M = require('../public/js/model.js');
const res = (status, body, headers = {}) => ({
  ok: status >= 200 && status < 300, status, headers: { get: (k) => headers[k.toLowerCase()] ?? null },
  text: async () => (body == null ? '' : typeof body === 'string' ? body : JSON.stringify(body)),
  json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
});

function fakeDav() {
  const d = { objs: new Map(), log: [], seq: 0, ctag: 1, collections: {}, me: [], schedule: false };
  const coll = '/cal/marco/lavoro/';
  const put = (href, ics) => { d.objs.set(href, { ics, etag: `"${++d.seq}"` }); d.ctag++; return d.objs.get(href).etag; };
  d.put = put;
  const ms = (body) => `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/">${body}</d:multistatus>`;
  const r = (href, props) => `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${props}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  d.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    const method = opts.method || 'GET';
    const h = opts.headers || {};
    d.log.push(`${method} ${u.pathname}`);
    if (h.Authorization !== 'Basic ' + Buffer.from('marco:app-pass').toString('base64')) return res(401, '');
    const isColl = u.pathname === coll || Object.keys(d.collections).some((k) => u.pathname === `/cal/marco/${k}/`);
    if (method === 'OPTIONS') return res(200, '', { dav: '1, 2, access-control, calendar-access' + (d.schedule ? ', calendar-auto-schedule' : '') });
    if (method === 'PROPFIND' && d.me.length && opts.body.includes('calendar-user-address-set')) return res(207, ms(r(u.pathname, `<cal:calendar-user-address-set>${d.me.map((m) => `<d:href>mailto:${m}</d:href>`).join('')}<d:href>/principals/marco/</d:href></cal:calendar-user-address-set>`)));
    if (method === 'PROPFIND' && isColl && opts.body.includes('current-user-principal')) return res(207, ms(r(u.pathname, '<d:resourcetype><d:collection/><cal:calendar/></d:resourcetype><d:current-user-principal><d:href>/principals/marco/</d:href></d:current-user-principal>')));
    if (method === 'PROPFIND') {
      if (u.pathname === '/' || u.pathname === '/.well-known/caldav') return res(207, ms(r('/', '<d:resourcetype><d:collection/></d:resourcetype><d:current-user-principal><d:href>/principals/marco/</d:href></d:current-user-principal>')));
      if (u.pathname === '/principals/marco/') return res(207, ms(r('/principals/marco/', '<cal:calendar-home-set><d:href>/cal/marco/</d:href></cal:calendar-home-set>')));
      if (u.pathname === '/cal/marco/') return res(207, ms(r('/cal/marco/', '<d:resourcetype><d:collection/></d:resourcetype>') + r('/cal/marco/compleanni/', '<d:resourcetype><d:collection/><cal:calendar/></d:resourcetype><d:displayname>Compleanni</d:displayname><cal:supported-calendar-component-set><cal:comp name="VTODO"/></cal:supported-calendar-component-set>') + r(coll, '<d:resourcetype><d:collection/><cal:calendar/></d:resourcetype><d:displayname>Lavoro</d:displayname>') + Object.entries(d.collections).map(([k, x]) => r(`/cal/marco/${k}/`, `<d:resourcetype><d:collection/><cal:calendar/></d:resourcetype><d:displayname>${k}</d:displayname>${x}`)).join('')));
      if (isColl && h.Depth === '0') return res(207, ms(r(u.pathname, `<cs:getctag>c${d.ctag}</cs:getctag>`)));
      if (isColl) return res(207, ms(r(u.pathname, '<d:resourcetype><d:collection/><cal:calendar/></d:resourcetype>') + [...d.objs].filter(([href]) => href.startsWith(u.pathname)).map(([href, o]) => r(href, `<d:getetag>${o.etag}</d:getetag><d:resourcetype/>`)).join('')));
    }
    if (method === 'REPORT') {
      const hrefs = [...opts.body.matchAll(/<d:href>([^<]+)<\/d:href>/g)].map((m) => m[1]);
      return res(207, ms(hrefs.filter((x) => d.objs.has(x)).map((x) => r(x, `<d:getetag>${d.objs.get(x).etag}</d:getetag><cal:calendar-data>${esc(d.objs.get(x).ics)}</cal:calendar-data>`)).join('')));
    }
    const o = d.objs.get(u.pathname);
    if (method === 'GET') return o ? res(200, o.ics, { etag: o.etag }) : res(404, '');
    if (method === 'PUT') {
      if (h['If-None-Match'] === '*' && o) return res(412, '');
      if (h['If-Match'] && (!o || h['If-Match'] !== o.etag)) return res(412, '');
      d.lastPut = opts.body;
      return res(o ? 204 : 201, '', { etag: put(u.pathname, opts.body) });
    }
    if (method === 'MOVE') {
      const to = new URL(h.Destination).pathname;
      if (!o) return res(404, '');
      if (d.objs.has(to)) return res(412, '');
      d.objs.delete(u.pathname); put(to, o.ics);
      return res(201, '');
    }
    if (method === 'DELETE') { if (!o) return res(404, ''); d.objs.delete(u.pathname); d.ctag++; return res(204, ''); }
    return res(400, '');
  };
  return d;
}
module.exports = { fakeDav };
