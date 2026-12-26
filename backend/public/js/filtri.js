// Grammatica G2 per la ricerca e i filtri personali.
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const f = factory(node ? require('./model.js') : root.RaptorModel, node ? require('./parse.js') : root.RaptorParse);
  if (node) module.exports = f;
  else root.RaptorFiltri = f;
})(typeof self !== 'undefined' ? self : this, function (M, P) {
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const fold = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const escape = (s) => String(s).replace(/[\\\s&|!,()*]/g, '\\$&');
  const unescape = (s) => s.replace(/\\([\s\S])/g, '$1');
  const timed = (at) => at ? M.ymd(new Date(at)) : null;
  const parts = (s) => s.match(/\\.|[^\\]/gs) || [];
  const matches = (pattern) => {
    const chunks = [''];
    for (const c of parts(fold(pattern))) {
      if (c === '*') chunks.push('');
      else chunks[chunks.length - 1] += unescape(c);
    }
    if (chunks.length === 1) return (value) => fold(value) === chunks[0];
    const head = chunks.shift(), tail = chunks.pop();
    return (value) => {
      const term = fold(value), end = term.length - tail.length;
      if (end < head.length || !term.startsWith(head) || !term.endsWith(tail)) return false;
      let offset = head.length;
      for (const chunk of chunks) {
        if (!chunk) continue;
        const found = term.indexOf(chunk, offset);
        if (found < 0 || found + chunk.length > end) return false;
        offset = found + chunk.length;
      }
      return true;
    };
  };
  const words = (s) => fold(unescape(s)).trim().split(/\s+/).filter(Boolean);
  const text = (s) => {
    const terms = words(s);
    return (t) => terms.every((w) => fold(t.title).includes(w) || fold(t.notes).includes(w));
  };
  const invalid = () => { throw new SyntaxError('Sintassi filtro non valida'); };

  function compile(query, context = {}, strict = false) {
    // Il campo ha più righe: un a capo vale come uno spazio.
    const raw = String(query ?? '').replace(/\s+/g, ' ').trim();
    const now = context.now || new Date(), today = M.ymd(now);
    const projects = context.projects || [], sections = context.sections || [];
    const projectById = new Map(projects.map((p) => [p.id, p]));
    const sectionById = new Map(sections.map((s) => [s.id, s]));
    let explicitDone = false;
    const person = (value) => {
      const match = matches(value);
      if (value === 'me') return (id) => id != null && id === context.me;
      if (value === 'altri') return (id) => id != null && id !== context.me;
      return (id, task, name) => id != null && (match(String(id)) || (name && match(name)) ||
        (projectById.get(task.project_id)?.people || []).some((p) => p.id === id && (match(p.name) || match(p.username))));
    };
    const date = (value) => {
      if (value === 'ieri') return M.addDays(today, -1);
      const p = P.parse(unescape(value), { now, deadlineOnly: true, calendarYear: true });
      if (!p.due_date || p.due_time || p.title || p.tokens.length !== 1 || p.tokens[0].kind !== 'date') invalid();
      return p.due_date;
    };
    const keywords = {
      oggi: (t) => t.due_date === today,
      domani: (t) => t.due_date === M.addDays(today, 1),
      ieri: (t) => t.due_date === M.addDays(today, -1),
      scaduta: (t) => M.isLate(t, today, M.nowHm(now)),
      'nessuna data': (t) => !t.due_date,
      'nessun orario': (t) => !t.due_time,
      ricorrente: (t) => M.isRepeat(t.repeat),
      'sotto-attivita': (t) => !!t.parent_id,
      'nessuna scadenza': (t) => !t.deadline,
      'nessuna priorita': (t) => !t.priority,
      'nessuna etichetta': (t) => !t.labels?.length,
      assegnata: (t) => !!t.assignees?.length,
      condivisa: (t) => !!projectById.get(t.project_id)?.members,
      'mostra tutto': () => true,
      fatti: (t) => t.status === 'done',
      'in corso': (t) => t.status === 'doing',
      promemoria: (t) => !!context.reminders?.(t.id).length,
    };
    function atom(source) {
      const q = fold(source.trim()).replace(/(?<!\\)\s+/g, ' ');
      if (has(keywords, q)) {
        if (q === 'fatti' || q === 'mostra tutto') explicitDone = true;
        return keywords[q];
      }
      const days = /^(-?\d+) giorni?$/.exec(q);
      if (days) {
        const n = Number(days[1]);
        if (!Number.isSafeInteger(n) || Math.abs(n) > 365000) invalid();
        const edge = M.addDays(today, n);
        return (t) => !!t.due_date && t.due_date >= (n < 0 ? edge : today) && t.due_date <= (n < 0 ? today : edge);
      }
      if (/^p[1-4]$/.test(q)) return (t) => (t.priority || 0) === (q === 'p4' ? 0 : Number(q[1]));
      const symbol = /^(##|[#%/])(.+)$/.exec(q);
      if (symbol) {
        const pattern = symbol[2];
        if (/(?<!\\)\s/.test(pattern)) invalid();
        const match = matches(pattern);
        if (symbol[1] === '%') return (t) => (t.labels || []).some(match);
        if (symbol[1] === '/') return (t) => !!t.section_id && match(sectionById.get(t.section_id)?.name);
        const ids = new Set(projects.filter((p) => match(p.name)).map((p) => p.id));
        if (symbol[1] === '##') {
          for (const p of projects) {
            let up = p;
            const visited = new Set();
            while (up?.parent_id && !visited.has(up.id)) {
              visited.add(up.id);
              if (ids.has(up.parent_id)) { ids.add(p.id); break; }
              up = projectById.get(up.parent_id);
            }
          }
        }
        return (t) => ids.has(t.project_id);
      }
      const field = /^([\p{L} ]+):\s*(.+)$/u.exec(q);
      if (!field) return null;
      const [, key, value] = field;
      if (key === 'cerca' || key === 'ricerca') return text(value);
      if (['assegnata a', 'assegnata da', 'aggiunta da'].includes(key)) {
        const hit = person(value);
        if (key === 'assegnata a') return (t) => (t.assignees || []).some((id) => hit(id, t));
        if (key === 'assegnata da') return (t) => hit(t.assigned_by, t, t.assigner_name);
        return (t) => hit(t.created_by, t, t.creator_name);
      }
      const getters = {
        data: (t) => t.due_date,
        'data prima': (t) => t.due_date,
        'data dopo': (t) => t.due_date,
        'da fare': (t) => t.due_date || t.deadline,
        'da fare prima di': (t) => t.due_date || t.deadline,
        scadenza: (t) => t.deadline,
        creata: (t) => timed(t.created_at),
        'aggiunta prima di': (t) => timed(t.created_at),
      };
      if (!has(getters, key)) invalid();
      const target = date(value), get = getters[key];
      if (key.includes(' prima')) return (t) => !!get(t) && get(t) < target;
      if (key === 'data dopo') return (t) => !!get(t) && get(t) > target;
      return (t) => get(t) === target;
    }
    const tokens = [];
    let value = '';
    for (const c of parts(raw)) {
      if (c.length === 1 && '&|!(),'.includes(c)) {
        if (value.trim()) tokens.push(value.trim());
        tokens.push(c);
        value = '';
      } else value += c;
    }
    if (value.trim()) tokens.push(value.trim());
    const tokenOps = new Set('&|!(),');
    let i = 0;
    function unary() {
      const item = tokens[i++];
      if (item === '!') { const test = unary(); return (t) => !test(t); }
      if (item === '(') { const test = any(); if (tokens[i++] !== ')') invalid(); return test; }
      if (!item || tokenOps.has(item)) invalid();
      return atom(item) || invalid();
    }
    function and() {
      const tests = [unary()];
      while (tokens[i] === '&') { i++; tests.push(unary()); }
      return (t) => tests.every((test) => test(t));
    }
    function any() {
      const tests = [and()];
      while (tokens[i] === '|') { i++; tests.push(and()); }
      return (t) => tests.some((test) => test(t));
    }
    const literal = () => {
      const expected = fold(raw).split(/\s+/).filter(Boolean);
      const predicate = (t) => expected.every((w) => fold(t.title).includes(w) || fold(t.notes).includes(w));
      const query = 'cerca: ' + escape(raw);
      return { predicate, groups: [predicate], clauses: [query], query, literal: true };
    };
    try {
      if (!raw || tokens.length > 200 || raw.length > 1000) invalid();
      if (tokens.length === 1 && !tokenOps.has(tokens[0])) {
        const test = atom(raw);
        if (!test) {
          if (strict && /^(?:[#/%]|.*:)/.test(raw)) invalid();
          return literal();
        }
      }
      const groups = [], clauses = [];
      do {
        const offset = i;
        explicitDone = false;
        const test = any(), includeDone = explicitDone;
        groups.push((t) => (includeDone || t.status !== 'done') && test(t));
        clauses.push(tokens.slice(offset, i).join(' '));
        if (tokens[i] !== ',') break;
        i++;
      } while (true);
      if (i !== tokens.length) invalid();
      return { predicate: (t) => groups.some((test) => test(t)), groups, clauses, query: raw };
    } catch (e) {
      if (strict || !(e instanceof SyntaxError)) throw e;
      return literal();
    }
  }

  return { compile, escape, fold };
});
