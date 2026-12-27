// Google Calendar e Microsoft Graph finti, con più calendari per account e gli inviti.
// Ogni evento sta in un calendario (campo _c). g.log: le richieste fatte.
const res = (status, body, headers = {}) => ({
  ok: status >= 200 && status < 300, status, headers: { get: (k) => headers[k.toLowerCase()] ?? null },
  text: async () => (body == null ? '' : typeof body === 'string' ? body : JSON.stringify(body)),
  json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
});
const strip = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => !k.startsWith('_')));

function fakeGoogle(me = 'marco@gmail.com') {
  const g = { calendars: [{ id: me, summary: me, primary: true, accessRole: 'owner', backgroundColor: '#1122aa' }], events: new Map(), log: [], bodies: [], tick: 0, seq: 0, refuse: null };
  const key = (c, id) => `${c}|${id}`, real = (c) => (c === 'primary' ? me : c);
  g.add = (c, e) => { const o = { status: 'confirmed', etag: `"e${++g.seq}"`, updated: new Date().toISOString(), ...e, _c: real(c), _t: ++g.tick }; g.events.set(key(o._c, o.id), o); return o; };
  g.get = (c, id) => g.events.get(key(real(c), id));
  g.in = (c) => [...g.events.values()].filter((o) => o._c === real(c) && o.status !== 'cancelled');
  g.fetch = async (url, opts = {}) => {
    const u = new URL(url), method = opts.method || 'GET';
    if (u.hostname === 'oauth2.googleapis.com') return res(200, { access_token: 'gat', refresh_token: 'grt', expires_in: 3600, id_token: 'x.' + Buffer.from(JSON.stringify({ email: me })).toString('base64url') + '.y' });
    const p = u.pathname.replace('/calendar/v3', ''), body = opts.body ? JSON.parse(opts.body) : null;
    g.log.push(`${method} ${decodeURIComponent(p)}${u.searchParams.get('sendUpdates') ? ' sendUpdates=' + u.searchParams.get('sendUpdates') : ''}`);
    if (p === '/users/me/calendarList') return res(200, { items: g.calendars });
    if (p.startsWith('/users/me/calendarList/')) return res(200, { id: me, defaultReminders: [] });
    const m = /^\/calendars\/([^/]+)\/events(?:\/([^/]+))?(\/instances|\/move)?$/.exec(p), c = m && real(decodeURIComponent(m[1]));
    if (!m || !g.calendars.some((x) => x.id === c)) return res(404, { error: { message: 'Not Found' } });
    if (g.refuse?.(method, c, body)) return res(403, { error: { message: 'Forbidden' } });
    if (!m[2] && method === 'GET') {
      if (u.searchParams.has('privateExtendedProperty')) { const v = u.searchParams.get('privateExtendedProperty').split('=')[1]; return res(200, { items: g.in(c).filter((o) => o.extendedProperties?.private?.raptor === v).map(strip) }); }
      const since = Number(u.searchParams.get('syncToken') || 0);
      return res(200, { items: [...g.events.values()].filter((o) => o._c === c && o._t > since).map(strip), nextSyncToken: String(g.tick) });
    }
    if (!m[2]) { g.bodies.push(body); return res(200, strip(g.add(c, { id: 'g' + ++g.seq, ...body }))); }
    const o = g.events.get(key(c, decodeURIComponent(m[2])));
    if (!o || (o.status === 'cancelled' && method !== 'GET')) return res(404, { error: { message: 'Not Found' } });
    if (method === 'GET') return res(200, strip(o));
    if (method === 'DELETE') { Object.assign(o, { status: 'cancelled', _t: ++g.tick }); return res(204, null); }
    if (m[3] === '/move') {
      const to = u.searchParams.get('destination');
      if (!g.calendars.some((x) => x.id === to)) return res(404, { error: { message: 'Not Found' } }); // «primary» qui non vale
      g.events.set(key(c, o.id), { ...o, status: 'cancelled', _t: ++g.tick });
      return res(200, strip(g.add(to, { ...o, etag: `"e${++g.seq}"` })));
    }
    g.bodies.push(body);
    Object.assign(o, body, { etag: `"e${++g.seq}"`, _t: ++g.tick, updated: new Date().toISOString() });
    return res(200, strip(o));
  };
  return g;
}

function fakeGraph(me = 'marco@example.com') {
  const g = { calendars: [{ id: 'CAL', name: 'Calendario', isDefaultCalendar: true, canEdit: true, owner: { address: me }, color: 'auto', hexColor: '' }], events: new Map(), log: [], bodies: [], removed: [], tick: 0, seq: 0, noDelta: false };
  g.add = (c, e) => { const o = { type: 'singleInstance', isOrganizer: true, showAs: 'busy', changeKey: 'ck' + ++g.seq, lastModifiedDateTime: new Date().toISOString(), ...e, _c: c, _t: ++g.tick }; g.events.set(o.id, o); return o; };
  g.in = (c) => [...g.events.values()].filter((o) => o._c === c);
  const drop = (o) => { g.events.delete(o.id); g.removed.push({ id: o.id, _c: o._c, _t: ++g.tick }); };
  g.fetch = async (url, opts = {}) => {
    const u = new URL(url), method = opts.method || 'GET';
    if (u.hostname === 'login.microsoftonline.com') return res(200, { access_token: 'at', refresh_token: 'rt', expires_in: 3600 });
    const p = decodeURIComponent(u.pathname.replace('/v1.0', '')), body = opts.body ? JSON.parse(opts.body) : null;
    g.log.push(`${method} ${p}`);
    if (p === '/me') return res(200, { mail: me });
    if (p === '/me/calendars') return res(200, { value: g.calendars });
    const cal = /^\/me(?:\/calendars\/([^/]+))?\/(events|calendarView)(\/delta)?$/.exec(p);
    if (cal) {
      const c = cal[1] || 'CAL';
      if (cal[2] === 'events' && method === 'POST') { g.bodies.push(body); return res(201, strip(g.add(c, { id: 'new' + ++g.seq, ...body, type: body.recurrence ? 'seriesMaster' : 'singleInstance' }))); }
      if (cal[2] === 'events') { const v = / and ep\/value eq '([^']+)'/.exec(u.searchParams.get('$filter'))[1]; return res(200, { value: [...g.events.values()].filter((o) => o.singleValueExtendedProperties?.some((x) => x.value === v)).map(strip) }); }
      if (cal[3] && g.noDelta && cal[1]) return res(400, { error: { message: 'delta non ammesso' } });
      const since = Number(u.searchParams.get('$deltatoken') || 0), value = g.in(c).filter((o) => o._t > since).map(strip);
      if (since) for (const r of g.removed) if (r._c === c && r._t > since) value.push({ id: r.id, '@removed': { reason: 'deleted' } });
      return res(200, { value, ...(cal[3] && { '@odata.deltaLink': `https://graph.microsoft.com/v1.0${p}?$deltatoken=${g.tick}` }) });
    }
    const m = /^\/me\/events\/([^/]+)(?:\/(\w+))?$/.exec(p), o = m && g.events.get(m[1]);
    if (!m) return res(400, { error: { message: 'non gestito ' + p } });
    if (!o) return res(404, { error: { message: 'not found' } });
    if (m[2] === 'calendar') return res(200, { id: o._c, isDefaultCalendar: o._c === 'CAL' });
    if (m[2]) {
      const response = { accept: 'accepted', tentativelyAccept: 'tentativelyAccepted', decline: 'declined' }[m[2]];
      g.bodies.push(body);
      if (response === 'declined') drop(o); else Object.assign(o, { responseStatus: { response }, changeKey: 'ck' + ++g.seq, _t: ++g.tick });
      return res(202, null);
    }
    if (method === 'GET') return res(200, strip(o));
    if (method === 'DELETE') { drop(o); return res(204, null); }
    g.bodies.push(body);
    Object.assign(o, body, { changeKey: 'ck' + ++g.seq, _t: ++g.tick, lastModifiedDateTime: new Date().toISOString() });
    return res(200, strip(o));
  };
  return g;
}
module.exports = { fakeGoogle, fakeGraph, res };
