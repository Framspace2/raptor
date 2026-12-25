// Inserimento rapido: dal testo scritto a parole ricava titolo, data, ora,
// progetto, ripetizione e promemoria. «domani alle 9 chiama Mario #lavoro
// avvisami 30 min prima» → titolo «Chiama Mario», domani 09:00, progetto
// Lavoro, notifica 30 minuti prima. Il testo tra virgolette resta com'è.
// Condiviso da browser, app Android e test (Node).
(function (root, factory) {
  const m = factory();
  if (typeof module === 'object' && module.exports) module.exports = m;
  else root.RaptorParse = m;
})(typeof self !== 'undefined' ? self : this, function () {
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const hm = (h, m) => `${pad(h)}:${pad(m)}`;
  const at = (now, days) => { const d = new Date(now.getFullYear(), now.getMonth(), now.getDate()); d.setDate(d.getDate() + days); return d; };
  const fold = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

  // Confini di parola che valgono anche per le lettere accentate.
  const W = '\\p{L}\\p{N}';
  const rx = (src) => new RegExp(`(?<![${W}])(?:${src})(?![${W}])`, 'giu');
  const AP = "['’]";

  const GIORNI = ['domenica', 'luned[iì]', 'marted[iì]', 'mercoled[iì]', 'gioved[iì]', 'venerd[iì]', 'sabato'];
  const GIORNI_PL = ['domeniche', 'luned[iì]', 'marted[iì]', 'mercoled[iì]', 'gioved[iì]', 'venerd[iì]', 'sabati'];
  // Abbreviati: «15 mar» resta marzo, perché vince la regola che parte prima.
  // Restano testo in un intervallo o prima di un anno: «gio-ven», «mar 2027». «lun - standup» invece è lunedì.
  const AB = '(?:lun|mar|mer|gio|ven|sab|dom)';
  const GIORNI_AB = `(?<!${AB}\\.?\\s*-\\s*)${AB}\\.?(?!\\s*-\\s*${AB}\\.?(?![\\p{L}\\p{N}])|\\s+\\d{4})`;
  const GIORNO = `(${GIORNI.join('|')}|${GIORNI_AB})`;
  const dayIndex = (w) => { const f = fold(w); return ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab'].findIndex((p) => f.startsWith(p)); };
  const MESI = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
  const MESE = `(${MESI.join('|')}|gen|feb|mar|apr|mag|giu|lug|ago|set|sett|ott|nov|dic)\\.?`;
  const monthIndex = (w) => MESI.findIndex((m) => m.startsWith(fold(w).replace('.', '').slice(0, 3)));
  const ORDINALI = ['primo', 'secondo', 'terzo', 'quarto', 'quinto', 'sesto', 'settimo', 'ottavo', 'nono', 'decimo'];

  const NUMERI = { un: 1, uno: 1, una: 1, due: 2, tre: 3, quattro: 4, cinque: 5, sei: 6, sette: 7, otto: 8, nove: 9, dieci: 10, undici: 11, dodici: 12, tredici: 13, quattordici: 14, quindici: 15, sedici: 16, diciassette: 17, diciotto: 18, diciannove: 19, venti: 20, ventuno: 21, ventidue: 22, ventitre: 23, trenta: 30, quaranta: 40, quarantacinque: 45, novanta: 90 };
  const NUM = `(\\d{1,3}|${Object.keys(NUMERI).sort((a, b) => b.length - a.length).join('|')})`;
  // Ore scritte a parole: «una» e da «due» a «ventitré».
  const ORE_PAROLE = [...Object.keys(NUMERI).filter((k) => NUMERI[k] < 23 && !/^uno?$/.test(k)), 'ventitr[eéè]'].sort((a, b) => b.length - a.length).join('|');
  const num = (s) => (/^\d+$/.test(s) ? Number(s) : NUMERI[fold(s)]);
  const UNITA = '(minuti|minuto|min|m|ore|ora|h|giorni|giorno|gg|settimane|settimana|sett|mesi|mese|anni|anno)';
  const unitMinutes = (u) => {
    const f = fold(u);
    if (/^m(in|inut[oi])?$/.test(f)) return 1;
    if (/^(ore|ora|h)$/.test(f)) return 60;
    if (/^(giorn[oi]|gg)$/.test(f)) return 1440;
    if (/^sett/.test(f)) return 10080;
    if (/^mes/.test(f)) return 'mese';
    return 'anno';
  };
  // «un'ora», «mezz'ora», «2 ore», «tre giorni»
  const QUANTO = `(?:(mezz${AP}|un${AP})\\s*(ora)|${NUM}\\s*${UNITA}|(una|un|uno)\\s+${UNITA})`;
  const quanto = (m, i) => {
    if (m[i]) return { n: fold(m[i]).startsWith('mezz') ? 30 : 60, unit: 1 };
    if (m[i + 2]) return { n: num(m[i + 2]), unit: unitMinutes(m[i + 3]) };
    return { n: 1, unit: unitMinutes(m[i + 5]) };
  };

  // Parti del giorno con le ore di Todoist.
  const PARTI = 'mattina|mattino|mattinata|pomeriggio|pom\\.?|sera|serata|notte|nottata';
  const PARTE_CONN_LIST = 'in|di|la|al|del|nel|nella';
  const PARTE_CONN = `(?:(?:${PARTE_CONN_LIST})\\s+)?`;
  // Un gruppo con lo spazio iniziale: la sua lunghezza serve a lasciarla nel titolo.
  const PARTE = `(\\s+${PARTE_CONN}(?:${PARTI}))`;
  const TITLE_HEAD = new RegExp(`^(?:[,;:\\-–]\\s*|(?:e|ed|di(?!\\s+(?:${PARTI}))|che)\\s+)+`, 'i');
  const PARTE_ORA = { mattina: [9, 0], pomeriggio: [12, 0], sera: [19, 0], notte: [22, 0] };
  const PARTE_CONN_HEAD = new RegExp(`^(?:${PARTE_CONN_LIST})\\s+`);
  const partOf = (s) => { if (!s) return null; const f = fold(s).trim().replace(PARTE_CONN_HEAD, '').replace(/\.$/, ''); return { mattino: 'mattina', mattinata: 'mattina', pom: 'pomeriggio', serata: 'sera', nottata: 'notte' }[f] || f; };
  const CONN = `(?:(?:entro|per|fino\\s+a|da|di|il|lo|la|nel|nella)\\s+|l${AP}\\s*){0,2}`;

  const OFFSET = `(?:${NUM}\\s*(minuti|minuto|min|m|ore|ora|h|giorni|giorno)|(mezz${AP}|un${AP})\\s*ora|(il|un)\\s+giorno)\\s+prima`;
  const offsetMin = (m, i) => {
    if (m[i]) return num(m[i]) * unitMinutes(m[i + 1]);
    if (m[i + 2]) return fold(m[i + 2]).startsWith('mezz') ? 30 : 60;
    return 1440;
  };

  // Ogni regola: espressione, tipo e cosa ricava. Il tipo decide i conflitti:
  // vince la prima data, la prima ora, e così via.
  const RULES = [
    // ── Ripetizioni ──
    { kind: 'repeat', re: rx(`ogni\\s+${NUM}\\s+(giorni|settimane|mesi|anni)`), get: (m) => {
      const n = num(m[1]);
      const unit = { g: 'day', s: 'week', m: 'month', a: 'year' }[fold(m[2])[0]];
      if (!n || n > 999) return null;
      return { repeat: n === 1 ? { day: 'daily', week: 'weekly', month: 'monthly', year: 'yearly' }[unit] : `every:${n}:${unit}` };
    } },
    { kind: 'repeat', re: rx(`(?:ogni|tutti\\s+i|tutte\\s+le)\\s+(${GIORNI_PL.join('|')}|${GIORNI.join('|')}|${GIORNI_AB})${PARTE}?`), get: (m) => ({ repeat: 'weekly', weekday: dayIndex(m[1]), allowToday: true, part: partOf(m[2]), partLen: m[2]?.length }) },
    { kind: 'repeat', re: rx('(?:nei\\s+|tutti\\s+i\\s+)?giorni\\s+feriali|ogni\\s+giorno\\s+feriale|dal\\s+(?:luned[iì]|lun\\.?)\\s+al\\s+(?:venerd[iì]|ven\\.?)|(?:luned[iì]|lun)\\s*-\\s*(?:venerd[iì]|ven)'), get: () => ({ repeat: 'weekdays' }) },
    { kind: 'repeat', re: rx('ogni\\s+giorno|tutti\\s+i\\s+giorni|giornalmente|quotidianamente|ogni\\s+mattina|ogni\\s+sera'), get: (m) => ({ repeat: 'daily', part: /mattina/i.test(m[0]) ? 'mattina' : /sera/i.test(m[0]) ? 'sera' : null }) },
    { kind: 'repeat', re: rx('ogni\\s+settimana|tutte\\s+le\\s+settimane|settimanalmente'), get: () => ({ repeat: 'weekly' }) },
    { kind: 'repeat', re: rx('ogni\\s+mese|tutti\\s+i\\s+mesi|mensilmente'), get: () => ({ repeat: 'monthly' }) },
    { kind: 'repeat', re: rx('ogni\\s+anno|tutti\\s+gli\\s+anni|annualmente'), get: () => ({ repeat: 'yearly' }) },

    // ── Promemoria ──
    { kind: 'remind', re: rx(`(?:ricordami|ricordamelo|ricordatelo|avvisami|notificami)(?:\\s+(?:di|che))?(?:\\s+${OFFSET})?`), get: (m) => ({ remind: 'notify', offset: m[1] || m[3] || m[4] ? offsetMin(m, 1) : null }) },
    { kind: 'remind', re: rx(`svegliami(?:\\s+${OFFSET})?`), get: (m) => ({ remind: 'alarm', offset: m[1] || m[3] || m[4] ? offsetMin(m, 1) : null }) },
    { kind: 'remind', re: rx(`(?:(?:con|metti)\\s+(?:la\\s+|una\\s+)?)?(sveglia|allarme)\\s+${OFFSET}|(?:con|metti)\\s+(?:la\\s+|una\\s+)?(?:sveglia|allarme)`), get: (m) => ({ remind: 'alarm', offset: m[1] ? offsetMin(m, 2) : null }) },
    { kind: 'remind', re: rx(`(?:(?:con|manda(?:mi)?)\\s+(?:la\\s+|una\\s+)?)?(notifica|promemoria|avviso)\\s+${OFFSET}|(?:con|manda(?:mi)?)\\s+(?:la\\s+|una\\s+|un\\s+)?(?:notifica|promemoria|avviso)`), get: (m) => ({ remind: 'notify', offset: m[1] ? offsetMin(m, 2) : null }) },
    { kind: 'remind', re: new RegExp(`(?<![^\\s])(!!?)(?:\\s*${OFFSET})?(?![^\\s])`, 'giu'), get: (m) => ({ remind: m[1] === '!!' ? 'alarm' : 'notify', offset: m[2] || m[4] || m[5] ? offsetMin(m, 2) : null }) },
    { kind: 'offset', re: rx(OFFSET), get: (m) => ({ offset: offsetMin(m, 1) }) },

    // ── Luogo: «quando arrivo a casa», «quando esco dall'ufficio» ──
    { kind: 'place', re: rx(`(?:avvisami\\s+|ricordamelo\\s+)?quando\\s+(arrivo|sono|torno|entro|esco|lascio|parto)\\s+(?:(?:a|al|alla|allo|in|nel|nella|dal|dalla|dallo|da|ad|il|la|lo)\\s+|(?:all|dall|l)${AP}\\s*)?([\\p{L}\\p{N}]+)`), get: (m) => ({ on: /^(esco|lascio|parto)$/i.test(m[1]) ? 'leave' : 'arrive', name: m[2] }) },

    // ── Priorità ──
    { kind: 'priority', re: new RegExp('(?<![^\\s])(?:!([123])|[pP]([123]))(?![^\\s])', 'gu'), get: (m) => ({ priority: Number(m[1] || m[2]) }) },
    { kind: 'priority', re: rx('(?:con\\s+)?priorit[aà]\\s+(alta|media|bassa)|urgente'), get: (m) => ({ priority: m[1] ? { alta: 1, media: 2, bassa: 3 }[fold(m[1])] : 1 }) },

    // ── Assegnato a: «@luca», «@io» (non le email: «mario@ditta.it» resta testo) ──
    { kind: 'assign', re: /(?<![\p{L}\p{N}_.@-])@([\p{L}\p{N}_\-.]*[\p{L}\p{N}])/gu, get: (m) => ({ who: m[1] }) },

    // ── Etichette: «*urgente» (come Vikunja), più d'una ──
    { kind: 'label', re: /(?<![\p{L}\p{N}_*])\*([\p{L}\p{N}][\p{L}\p{N}_\-]{0,39})(?![\p{L}\p{N}_\-*])/gu, get: (m) => ({ label: m[1] }) },

    // ── Sezione: «/Fatture» (dopo inizio testo o spazio: date, URL, «1/2» e «/etc/hosts» non contano) ──
    { kind: 'section', re: /(?<!\S)\/([\p{L}\p{N}_\-.]*[\p{L}\p{N}])(?![\p{L}\p{N}_\-.\/])/gu, get: (m) => ({ section: m[1] }) },

    // ── Progetto ──
    // «#In arrivo» con lo spazio è un alias di In arrivo (i nomi a più parole usano «_»: #In_arrivo, #inarrivo).
    { kind: 'project', re: /(?<![\p{L}\p{N}])#in\s+arrivo(?![\p{L}\p{N}_\-.#])/giu, get: () => ({ project: 'In_arrivo' }) },
    // «#madre#figlio»: sottoprogetto (anche più livelli).
    { kind: 'project', re: /(?<![\p{L}\p{N}])#([\p{L}\p{N}_\-.]*[\p{L}\p{N}](?:#[\p{L}\p{N}_\-.]*[\p{L}\p{N}])*)/gu, get: (m) => ({ project: m[1] }) },

    // ── Date ──
    { kind: 'date', re: rx(`${CONN}(oggi|dopodomani|dopo\\s+domani|domani)(?:${PARTE}|\\s+(\\d{1,2})(?:[:.](\\d{2}))?(?![\\d/.:\\-]|\\s*${UNITA}(?![${W}])))?`), get: (m) => {
      const w = fold(m[1]).replace(/\s+/g, '');
      const days = w === 'dopodomani' ? 2 : /^dom/.test(w) ? 1 : 0;
      const part = partOf(m[2]);
      // «domani 9»: l'ora scritta subito dopo il giorno
      const hour = m[3] !== undefined && Number(m[3]) < 24 && (!m[4] || Number(m[4]) < 60) ? { h: Number(m[3]), min: Number(m[4] || 0) } : null;
      return { days, part, partLen: m[2]?.length, hour };
    } },
    { kind: 'date', re: rx(`${CONN}(?:(prossim[oa]|quest[oa])\\s+)?${GIORNO}(?:\\s+(\\d{1,2})(?![:.]\\d)(?:°|º)?(?:\\s+${MESE}(?:\\s+(\\d{4}))?)?)?(?:\\s+(prossim[oa]))?${PARTE}?`), get: (m) => {
      // cut: dove inizia il numero
      if (m[3]) return { day: Number(m[3]), month: m[4] ? monthIndex(m[4]) : null, year: m[5] ? Number(m[5]) : null, part: partOf(m[7]), partLen: m[7]?.length, wd: dayIndex(m[2]), cut: m.index + m[0].search(/\d/) };
      // abbr: «gio» da solo, che cede a qualsiasi altra data («chiama Gio domani»)
      return { weekday: dayIndex(m[2]), allowToday: /^quest/i.test(m[1] || ''), nextWeek: /^pross/i.test(m[1] || m[6] || ''), part: partOf(m[7]), partLen: m[7]?.length, abbr: !m[1] && !m[6] && !m[7] && m[2].length <= 4 };
    } },
    { kind: 'date', re: rx(`${CONN}(\\d{1,2})(?:°|º)?\\s+(?:di\\s+)?${MESE}(?:\\s+(\\d{4}))?${PARTE}?`), get: (m) => ({ day: Number(m[1]), month: monthIndex(m[2]), year: m[3] ? Number(m[3]) : null, part: partOf(m[4]), partLen: m[4]?.length }) },
    // «il primo dicembre», «il terzo del mese»: solo col mese per esteso, «terzo set» resta testo.
    { kind: 'date', re: rx(`(?<!ogni\\s+)${CONN}(${ORDINALI.join('|')})\\s+(?:di\\s+)?(?:(${MESI.join('|')})(?:\\s+(\\d{4}))?|del\\s+(?:mese(\\s+prossimo)?|(prossimo)\\s+mese))${PARTE}?`), get: (m) => ({ day: ORDINALI.indexOf(fold(m[1])) + 1, month: m[2] ? monthIndex(m[2]) : null, year: m[3] ? Number(m[3]) : null, nextMonth: !!(m[4] || m[5]), part: partOf(m[6]), partLen: m[6]?.length }) },
    { kind: 'date', re: rx(`${CONN}(?<![.\\-])(\\d{4})-(\\d{1,2})-(\\d{1,2})(?![-\\d])`), get: (m) => ({ day: Number(m[3]), month: Number(m[2]) - 1, year: Number(m[1]) }) },
    { kind: 'date', re: rx(`${CONN}(\\d{1,2})[/-](\\d{1,2})(?:[/-](\\d{2,4}))?|${CONN}(\\d{1,2})\\.(\\d{1,2})\\.(\\d{2,4})`), get: (m) => {
      const y = m[3] || m[6];
      return { day: Number(m[1] || m[4]), month: Number(m[2] || m[5]) - 1, year: y ? (y.length === 2 ? 2000 + Number(y) : Number(y)) : null };
    } },
    { kind: 'date', re: rx(`(?:entro\\s+|per\\s+)?(?:il|l${AP})\\s*(\\d{1,2})(?:°|º)?(?!\\s*(?:[:.]\\d|${UNITA}(?![${W}])))`), get: (m) => ({ day: Number(m[1]), month: null, year: null }) },
    { kind: 'date', re: rx(`(?:tra|fra|entro)\\s+${QUANTO}`), get: (m) => ({ rel: quanto(m, 1) }) },
    { kind: 'date', re: rx('(?:(?:la|il|l)\\s*[\'’]?\\s*)?(?:(settimana|mese|anno)\\s+prossim[oa]|prossim[oa]\\s+(settimana|mese|anno))'), get: (m) => ({ next: fold(m[1] || m[2]) }) },
    { kind: 'date', re: rx(`(?:(?:nel|questo|per\\s+il|entro\\s+il|il)\\s+)?(?:weekend|week-end|fine\\s+settimana)`), get: () => ({ weekend: true }) },
    { kind: 'date', re: rx('(?:(?:a|per|entro)\\s+)?fine\\s+mese'), get: () => ({ endOfMonth: true }) },
    { kind: 'date', re: rx(`(?:(?:a|per|entro|il\\s+giorno\\s+di)\\s+)?(?:la\\s+)?(vigilia\\s+di\\s+natale|natale|santo\\s+stefano|capodanno|epifania|befana|ferragosto|san\\s+valentino)`), get: (m) => {
      const f = fold(m[1]).replace(/\s+/g, ' ');
      const [day, month] = { 'vigilia di natale': [24, 11], natale: [25, 11], 'santo stefano': [26, 11], capodanno: [1, 0], epifania: [6, 0], befana: [6, 0], ferragosto: [15, 7], 'san valentino': [14, 1] }[f];
      return { day, month, year: null };
    } },

    // ── Ore ──
    // «alle 18», «alle diciotto e mezza», «dalle 10 alle 12» (conta l'inizio)
    { kind: 'time', re: (() => {
      const ORA = `(?:\\d{1,2}|${ORE_PAROLE})`;
      // Minuti: gruppo «m» per «:30», «me» per «e mezza»; senza nome nella fine dell'intervallo.
      const MIN = (n) => `(?:\\s*[:.]\\s*(${n ? `?<${n}>` : '?:'}\\d{2})|\\s+e\\s+(${n ? `?<${n}e>` : '?:'}mezza|mezzo|un\\s+quarto|tre\\s+quarti|\\d{1,2}))?`;
      // L'intervallo solo dopo «dalle».
      const DAL = `(?<=(?<![${W}])dal(?:le|l${AP})\\s*${ORA}${MIN()})`;
      return rx(`(?<intro>alle|all${AP}|ore|h|dalle|dall${AP})\\s*(?<h>${ORA})(?!\\s*${UNITA}(?![${W}]))${MIN('m')}(?:${DAL}(?:\\s+alle\\s+|\\s*-\\s*)(?<h2>${ORA})${MIN()})?`);
    })(), get: (m) => {
      const g = m.groups;
      // Ore in lettere solo dopo «alle» e «dalle»: «2 ore tre volte» resta testo.
      if (!/^\d+$/.test(g.h) && /^(ore|h)$/i.test(g.intro)) return null;
      if (g.h2 && num(g.h2) > 23) return null; // «dalle 10 alle 25»: resta testo
      let min = 0;
      if (g.m) min = Number(g.m);
      else if (g.me) { const f = fold(g.me); min = /^mezz/.test(f) ? 30 : f === 'un quarto' ? 15 : f === 'tre quarti' ? 45 : Number(f); }
      return { h: num(g.h), min };
    } },
    // «nel pomeriggio», «in serata» (niente «di»: «turno di notte» resta testo): senza giorno vale oggi, o domani se già passata.
    { kind: 'part', re: rx(`(?:nel|nella|in|al)\\s+(${PARTI})`), get: (m) => ({ part: partOf(m[1]) }) },
    { kind: 'time', re: rx('(\\d{1,2}):(\\d{2})'), get: (m) => ({ h: Number(m[1]), min: Number(m[2]) }) },
    { kind: 'time', re: rx('(?:(?:a|verso|per)\\s+)?(mezzogiorno|mezzanotte)'), get: (m) => (fold(m[1]) === 'mezzogiorno' ? { h: 12, min: 0 } : { h: 23, min: 59 }) },
  ];

  // Parti tra virgolette: non si toccano.
  function quoted(text) {
    const out = [];
    const re = /"[^"]*"|«[^»]*»|“[^”]*”/g;
    let m;
    while ((m = re.exec(text))) out.push([m.index, m.index + m[0].length]);
    return out;
  }

  // Persona da «@nome»: nome utente, nome completo senza spazi o solo il nome.
  function findPerson(key, people, me) {
    const k = fold(key).replace(/\s+/g, '');
    if ((k === 'io' || k === 'me') && me) return people.find((p) => p.id === me) || null;
    const full = (p) => fold(p.name).replace(/\s+/g, '');
    const firstName = (p) => fold(p.name).split(/\s+/)[0];
    const hits = (f) => people.filter((p) => f(p));
    for (const f of [(p) => fold(p.username || '') === k, (p) => full(p) === k, (p) => firstName(p) === k, (p) => k.length >= 3 && full(p).startsWith(k)]) {
      const h = hits(f);
      if (h.length === 1) return h[0];
      if (h.length > 1) return null; // ambiguo: resta nel titolo
    }
    return null;
  }
  // Percorso «madre#figlio»: il primo nome fra tutti i progetti (prima quelli
  // senza madre), gli altri fra i figli del precedente. found: il progetto
  // intero, o la parte che esiste (parent) e i nomi che mancano (missing).
  function resolvePath(path, projects) {
    const names = String(path).split('#').filter(Boolean);
    if (names.length === 1) { const p = findProject(names[0], projects); return p ? { found: p, missing: [] } : { found: null, parent: null, missing: names }; }
    let cur = findProject(names[0], projects.filter((p) => !p.parent_id)) || findProject(names[0], projects);
    if (!cur) return { found: null, parent: null, missing: names };
    for (let i = 1; i < names.length; i++) {
      const next = findProject(names[i], projects.filter((p) => p.parent_id === cur.id));
      if (!next) return { found: null, parent: cur, missing: names.slice(i) };
      cur = next;
    }
    return { found: cur, missing: [] };
  }
  // Solo lettere e cifre: «Casa (prova)» e «Casa_prova», «L'orto» e «Lorto» coincidono (è ciò che scrive il menu #).
  // Vale solo se ne combacia uno: con «Casa (prova)» e «Casa-prova» non si sceglie a caso.
  const soloLettere = (s) => fold(s).replace(/[^\p{L}\p{N}]+/gu, '');
  const unicoPerLettere = (name, list, nome) => { const h = list.filter((x) => soloLettere(nome(x)) === soloLettere(name)); return h.length === 1 ? h[0] : null; };
  function findProject(name, projects) {
    const key = fold(name).replace(/[_\-.]+/g, ' ').trim();
    const norm = (p) => fold(p.name).trim();
    return projects.find((p) => norm(p) === key) ||
      projects.find((p) => norm(p).replace(/\s+/g, '') === key.replace(/\s+/g, '')) ||
      unicoPerLettere(name, projects, (p) => p.name) ||
      (key.length >= 3 ? projects.find((p) => norm(p).startsWith(key)) : null) || null;
  }

  const OFFSET_LABEL = (min) => (min === 0 ? "all'ora" : min % 1440 === 0 ? `${min / 1440 === 1 ? '1 giorno' : min / 1440 + ' giorni'} prima` : min % 60 === 0 ? `${min / 60 === 1 ? '1 ora' : min / 60 + ' ore'} prima` : `${min} min prima`);
  const GG = ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab'];
  const MM = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];

  /**
   * text: quello che ha scritto la persona.
   * opts.now: Date di riferimento; opts.projects: [{id, name}];
   * opts.sections: [{id, project_id, name, position, archived, deleted}], per «/sezione»
   *   (non per i sottotask, che non ne hanno): si cerca fra quelle attive del
   *   progetto di «#progetto» o, senza, di opts.project_id. opts.createSections:
   *   nomi di sezioni da creare (scelte dal menu /), che non esistono ancora.
   * opts.ignore: testi riconosciuti che la persona vuole tenere nel titolo;
   *   ogni voce salta un'occorrenza, dalla prima («domani spesa domani»).
   */
  function parse(text, opts = {}) {
    const now = opts.now ? new Date(opts.now) : new Date();
    const projects = opts.projects || [];
    const people = opts.people || [];
    const assigned = [];
    const ignore = new Map();
    for (const s of opts.ignore || []) { const k = fold(s.trim()); ignore.set(k, (ignore.get(k) || 0) + 1); }
    const shield = quoted(text);
    const inShield = (a, b) => shield.some(([s, e]) => a < e && b > s);

    const today = at(now, 0);

    // Sezione: la prima «/nome» che esiste (o che si crea) nel progetto scritto con #, o in quello di contesto.
    const sectionOf = (name, pid) => {
      const key = soloLettere(name), asked = (opts.createSections || []).some((n) => soloLettere(n) === key);
      if (!pid) return { found: null, create: newProject && asked };
      const list = (opts.sections || []).filter((x) => !x.deleted && !x.archived && (x.project_id ?? null) === pid)
        .sort((a, b) => (a.position || 0) - (b.position || 0) || (a.created_at || 0) - (b.created_at || 0) || (a.id < b.id ? -1 : 1));
      const found = findProject(name, list);
      return { found, create: !found && asked };
    };
    // Progetto a cui guardano le sezioni: quello del primo #progetto che esiste, nessuno se è nuovo.
    let sectionProject = opts.project_id || null, newProject = false;
    {
      const firstP = RULES.map((r, order) => ({ r, order })).filter(({ r }) => r.kind === 'project').flatMap(({ r }) => { r.re.lastIndex = 0; return [...text.matchAll(r.re)].map((m) => ({ start: m.index, v: r.get(m) })); })
        .filter((x) => !inShield(x.start, x.start + 1)).sort((a, b) => a.start - b.start)[0];
      if (firstP) { sectionProject = resolvePath(firstP.v.project, projects).found?.id || null; newProject = !sectionProject && !!opts.newProjects; }
    }

    const nextWeekday = (wd, allowToday) => {
      let d = (wd - now.getDay() + 7) % 7;
      if (d === 0 && !allowToday) d = 7;
      return at(now, d);
    };
    // Stesso giorno fra n mesi; il 31 gennaio + 1 mese è l'ultimo di febbraio.
    const addMonths = (n) => { const d = new Date(now.getFullYear(), now.getMonth() + n, 1); d.setDate(Math.min(now.getDate(), new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())); return d; };
    const nextMonday = () => at(now, ((8 - now.getDay()) % 7) || 7);
    const fromDayMonth = (day, month, year) => {
      if (month === null) {
        let d = new Date(now.getFullYear(), now.getMonth(), day);
        if (d < today) d = new Date(now.getFullYear(), now.getMonth() + 1, day);
        return d.getDate() === day ? d : null;
      }
      let y = year ?? now.getFullYear();
      let d = new Date(y, month, day);
      if (year === null && d < today) d = new Date(y + 1, month, day);
      return d.getMonth() === month ? d : null;
    };

    // Tutte le corrispondenze; poi vince la più lunga che parte prima.
    let found = [];
    RULES.forEach((r, order) => {
      r.re.lastIndex = 0;
      let m;
      while ((m = r.re.exec(text))) {
        if (m[0].trim() === '') { r.re.lastIndex++; continue; }
        // Spazi iniziali e finali non fanno parte del pezzo riconosciuto.
        const lead = m[0].length - m[0].trimStart().length;
        const start = m.index + lead;
        const end = m.index + m[0].trimEnd().length;
        if (inShield(start, end)) continue;
        const v = r.get(m);
        if (v) found.push({ kind: r.kind, start, end, v, order });
      }
    });
    // Giorno della settimana che non combacia con la data: resta nel titolo.
    for (const f of found) {
      if (f.v.wd === undefined) continue;
      const d = fromDayMonth(f.v.day, f.v.month, f.v.year);
      if (d && d.getDay() !== f.v.wd) f.start = f.v.cut;
    }
    if (found.some((f) => f.kind === 'repeat' || (f.kind === 'date' && !f.v.abbr))) found = found.filter((f) => !f.v.abbr);
    found.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start) || a.order - b.order);
    const skipped = new Set();
    const taken = [];
    const labels = [];
    const first = {};
    for (const f of found) {
      if (taken.some((t) => f.start < t.end && f.end > t.start)) continue;
      const span = f.start + ':' + f.end;
      if (skipped.has(span)) continue;
      const key = fold(text.slice(f.start, f.end));
      if (ignore.get(key)) { ignore.set(key, ignore.get(key) - 1); skipped.add(span); continue; }
      // Un'«ogni lunedì» conta come ripetizione e data: niente seconda data.
      const k = f.kind;
      if (k === 'assign') {
        const who = findPerson(f.v.who, people, opts.me);
        if (!who || assigned.some((a) => a.p.id === who.id)) continue;
        assigned.push({ f, p: who });
        taken.push(f);
        continue;
      }
      if (k === 'label') {
        // Prima il nome dell'etichetta esistente, poi i doppioni su quel nome (*ab *a-b è una sola).
        const name = (opts.labels || []).find((x) => fold(x) === fold(f.v.label)) || unicoPerLettere(f.v.label, opts.labels || [], (x) => x) || f.v.label;
        if (labels.some((l) => fold(l.name) === fold(name))) continue;
        labels.push({ f, name });
        taken.push(f);
        continue;
      }
      if (first[k]) continue;
      if (k === 'project' && !resolvePath(f.v.project, projects).found && !opts.newProjects) continue;
      if (k === 'section') {
        const r = sectionOf(f.v.section, sectionProject);
        if (!r.found && !r.create) continue;
        f.sec = r;
      }
      first[k] = f;
      taken.push(f);
    }

    const out = { title: '', due_date: null, due_time: null, project_id: null, project_name: null, project_parent_id: null, project_missing: [], repeat: 'none', priority: 0, place: null, remind: 'none', remind_offset: 0, section_id: null, section_name: null, section_missing: null, assignees: assigned.map((a) => a.p.id), labels: labels.map((l) => l.name), tokens: [] };
    let date = null; let time = null; let part = null;
    const D = first.date?.v;
    if (D) {
      if (D.days !== undefined) date = at(now, D.days);
      else if (D.nextWeek) date = at(nextMonday(), (D.weekday + 6) % 7); // «venerdì prossimo»: quello della settimana dopo
      else if (D.weekday !== undefined) date = nextWeekday(D.weekday, D.allowToday);
      else if (D.nextMonth) date = fromDayMonth(D.day, (now.getMonth() + 1) % 12, now.getFullYear() + (now.getMonth() === 11 ? 1 : 0));
      else if (D.day !== undefined) date = fromDayMonth(D.day, D.month, D.year);
      else if (D.rel) {
        if (typeof D.rel.unit === 'number' && D.rel.unit < 1440) {
          const t = new Date(now.getTime() + D.rel.n * D.rel.unit * 60000);
          date = at(t, 0);
          time = [t.getHours(), t.getMinutes()];
        } else if (D.rel.unit === 'mese') date = addMonths(D.rel.n);
        else if (D.rel.unit === 'anno') date = addMonths(12 * D.rel.n);
        else date = at(now, D.rel.n * D.rel.unit / 1440);
      } else if (D.next === 'settimana') date = nextMonday();
      else if (D.next === 'mese') date = addMonths(1);
      else if (D.next === 'anno') date = new Date(now.getFullYear() + 1, 0, 1);
      else if (D.weekend) date = now.getDay() === 6 || now.getDay() === 0 ? today : nextWeekday(6, true);
      else if (D.endOfMonth) date = new Date(now.getFullYear(), now.getMonth() + 1, 0);
      part = D.part || null;
      if (!date) delete first.date; // 31 febbraio e simili: resta nel titolo
    }

    const R = first.repeat?.v;
    if (R) {
      out.repeat = R.repeat;
      if (!date && R.weekday !== undefined) date = nextWeekday(R.weekday, true);
      if (R.part && !part) part = R.part;
    }

    let T = first.time?.v || first.date?.v.hour;
    // «alle 25»: resta testo
    if (T && (T.h > 23 || T.min > 59)) { delete first.time; T = null; }
    // Orologio a 24 ore: con un'ora scritta la parte del giorno non conta e resta nel titolo.
    // Eccezione come Todoist: «ogni sera alle 9» = ogni giorno alle 9 (la parte resta nella ripetizione).
    if (T) {
      for (const k of ['date', 'repeat']) if (first[k]?.v.partLen) first[k].end -= first[k].v.partLen;
      delete first.part;
      part = null;
      if (!time) time = [T.h, T.min];
    } else if (first.part && !part) part = first.part.v.part;
    if (!time && part) time = PARTE_ORA[fold(part)];

    // Un'ora senza giorno: oggi se non è passata, altrimenti domani.
    if (time && !date) {
      const cand = at(now, 0); cand.setHours(time[0], time[1], 0, 0);
      date = cand.getTime() > now.getTime() ? at(now, 0) : at(now, 1);
    }
    if (!date && out.repeat !== 'none') date = today;

    if (first.priority) out.priority = first.priority.v.priority;
    if (first.place) {
      const want = fold(first.place.v.name);
      const known = (opts.places || []).find((p) => fold(p.name) === want) || (opts.places || []).find((p) => want.length >= 3 && fold(p.name).startsWith(want));
      out.place = known ? { name: known.name, lat: known.lat, lng: known.lng, radius: known.radius || 200, on: first.place.v.on }
        : { name: first.place.v.name.charAt(0).toUpperCase() + first.place.v.name.slice(1), on: first.place.v.on };
    }

    const Q = first.remind?.v;
    const O = first.offset?.v;
    if (Q || O) {
      out.remind = Q ? Q.remind : 'notify';
      out.remind_offset = Q?.offset ?? O?.offset ?? 0;
      if (!date) date = today;
    }

    if (first.project) {
      const r = resolvePath(first.project.v.project, projects);
      const cap = (x) => x.charAt(0).toUpperCase() + x.slice(1);
      if (r.found) { out.project_id = r.found.id; out.project_name = r.found.name; }
      else {
        out.project_missing = r.missing.map((x) => cap(x.replace(/[_]+/g, ' ')));
        out.project_parent_id = r.parent ? r.parent.id : null;
        out.project_parent_name = r.parent ? r.parent.name : null;
        out.project_name = r.missing[r.missing.length - 1].replace(/[_]+/g, ' ');
      }
    }

    if (first.section) {
      const f = first.section;
      if (f.sec.found) { out.section_id = f.sec.found.id; out.section_name = f.sec.found.name; }
      else { out.section_missing = (opts.createSections || []).find((n) => soloLettere(n) === soloLettere(f.v.section)); out.section_name = out.section_missing; }
    }

    if (date) out.due_date = ymd(date);
    if (time) out.due_time = hm(time[0], time[1]);

    // Pezzi riconosciuti, per mostrarli e per poterli tenere come testo.
    const relDay = (d) => {
      const diff = Math.round((at(d, 0) - today) / 86400000);
      return diff === 0 ? 'Oggi' : diff === 1 ? 'Domani' : `${GG[d.getDay()]} ${d.getDate()} ${MM[d.getMonth()]}${d.getFullYear() !== now.getFullYear() ? ' ' + d.getFullYear() : ''}`;
    };
    const label = {
      date: () => relDay(date) + ((first.date.v.rel || (first.date.v.hour && !first.time)) && out.due_time ? ' ' + out.due_time : ''),
      time: () => (first.date ? '' : relDay(date) + ' ') + out.due_time,
      repeat: () => ({ daily: 'Ogni giorno', weekdays: 'Giorni feriali', weekly: 'Ogni settimana', monthly: 'Ogni mese', yearly: 'Ogni anno' })[out.repeat] ||
        out.repeat.replace(/^every:(\d+):(\w+)$/, (x, n, u) => `Ogni ${n} ${{ day: 'giorni', week: 'settimane', month: 'mesi', year: 'anni' }[u]}`),
      priority: () => 'Priorità ' + ['', 'alta', 'media', 'bassa'][out.priority],
      place: () => (out.place.on === 'leave' ? 'Uscendo da ' : 'Arrivando a ') + out.place.name + (out.place.lat == null ? ' (da impostare)' : ''),
      remind: () => (out.remind === 'alarm' ? 'Sveglia' : 'Notifica') + ' ' + OFFSET_LABEL(out.remind_offset),
      part: () => label.time(),
      offset: () => (first.remind ? OFFSET_LABEL(out.remind_offset) : 'Notifica ' + OFFSET_LABEL(out.remind_offset)),
      section: () => (out.section_id ? 'Sezione ' : 'Nuova sezione «') + out.section_name + (out.section_id ? '' : '»'),
      project: () => {
        if (out.project_id) { const chain = []; let p = projects.find((x) => x.id === out.project_id); while (p && chain.length < 6) { chain.unshift(p.name); p = projects.find((x) => x.id === p.parent_id); } return chain.join(' › '); }
        const where = out.project_parent_name ? ` in «${out.project_parent_name}»` : '';
        return out.project_missing.length > 1 ? `Nuovi progetti «${out.project_missing.join(' › ')}»${where}` : `Nuovo progetto «${out.project_missing[0]}»${where}`;
      },
    };
    // Già passata: la chip si colora come i task scaduti.
    const due = date && new Date(date.getFullYear(), date.getMonth(), date.getDate(), ...(time || [23, 59]));
    const past = due && due < now;
    for (const k of ['date', 'time', 'part', 'repeat', 'priority', 'place', 'remind', 'offset', 'project', 'section']) {
      const f = first[k];
      if (!f) continue;
      const tok = { kind: k, start: f.start, end: f.end, text: text.slice(f.start, f.end), label: label[k]() };
      if (past && (k === 'date' || k === 'time' || k === 'part')) tok.past = true;
      out.tokens.push(tok);
    }
    for (const a of assigned) out.tokens.push({ kind: 'assign', start: a.f.start, end: a.f.end, text: text.slice(a.f.start, a.f.end), label: 'Assegnato a ' + (a.p.id === opts.me ? 'me' : a.p.name), id: a.p.id });
    for (const l of labels) out.tokens.push({ kind: 'label', start: l.f.start, end: l.f.end, text: text.slice(l.f.start, l.f.end), label: 'Etichetta ' + l.name });
    out.tokens.sort((a, b) => a.start - b.start);

    // Titolo: il testo senza i pezzi riconosciuti, ripulito.
    let t = '';
    let i = 0;
    for (const k of out.tokens) { t += text.slice(i, k.start) + ' '; i = k.end; }
    t += text.slice(i);
    t = t.replace(/\s+/g, ' ').trim();
    if (out.tokens.length) {
      t = t.replace(/\s+([,.;:!?])/g, '$1').replace(/([,;:])(?=[,;:])/g, '');
      t = t.replace(TITLE_HEAD, '').replace(/(?:\s*[,;:\-–]|\s+(?:e|ed|di|da|a|il|la|per|entro|alle|con|che))+$/i, '').trim();
      if (t) t = t.charAt(0).toUpperCase() + t.slice(1);
    }
    // Solo istruzioni: sveglie e promemoria hanno un titolo, il resto resta vuoto (non si crea).
    if (!t) t = out.remind === 'alarm' ? 'Sveglia' : out.remind === 'notify' ? 'Promemoria' : '';
    out.title = t;
    return out;
  }

  return { parse, findPerson, OFFSET_LABEL, PARTE_ORA };
});
