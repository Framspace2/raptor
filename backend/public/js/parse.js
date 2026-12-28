// Parser di inserimento rapido, Scrivi in blocco, API v1 e posta.
// «domani alle 9 chiama Mario #lavoro %telefono p1 !30m prima».
// Il testo tra virgolette resta com'è.
// Condiviso da browser, app Android e test (Node).
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const m = factory(node ? require('./model.js') : root.RaptorModel, node ? require('./ricorrenza.js') : root.RaptorRicorrenza);
  if (node) module.exports = m;
  else root.RaptorParse = m;
})(typeof self !== 'undefined' ? self : this, function (M, Ricorrenza) {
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
  // «mar» resta marzo. Per martedì si scrive «mart» (D5).
  const AB = '(?:lun|mart|mer|giov?|ven|sab|dom)';
  const GIORNI_AB = `(?<!${AB}\\.?\\s*-\\s*)${AB}\\.?(?!\\s*-\\s*${AB}\\.?(?![\\p{L}\\p{N}])|\\s+\\d{4})`;
  const GIORNO = `(${GIORNI.join('|')}|${GIORNI_AB})`;
  const dayIndex = (w) => { const f = fold(w); return ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab'].findIndex((p) => f.startsWith(p)); };
  const MESI = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
  const MESE = `(${MESI.join('|')}|gen|feb|mar|apr|mag|giu|lug|ago|set|sett|ott|nov|dic)\\.?`;
  const monthIndex = (w) => MESI.findIndex((m) => m.startsWith(fold(w).replace('.', '').slice(0, 3)));
  const ORDINALI = ['primo', 'secondo', 'terzo', 'quarto', 'quinto', 'sesto', 'settimo', 'ottavo', 'nono', 'decimo'];

  const NUMERI = { un: 1, uno: 1, una: 1, due: 2, tre: 3, quattro: 4, cinque: 5, sei: 6, sette: 7, otto: 8, nove: 9, dieci: 10, undici: 11, dodici: 12, tredici: 13, quattordici: 14, quindici: 15, sedici: 16, diciassette: 17, diciotto: 18, diciannove: 19, venti: 20, ventuno: 21, ventidue: 22, ventitre: 23, trenta: 30, quaranta: 40, quarantacinque: 45, novanta: 90 };
  const NUM_WORDS = Object.keys(NUMERI).sort((a, b) => b.length - a.length).join('|');
  const NUM = `(\\d{1,3}|${NUM_WORDS})`;
  const REMIND_NUM = `(\\d{1,5}|${NUM_WORDS})`;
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
  const PARTI = 'mattina|mattino|mattinata|pomeriggio|sera|serata|notte|nottata';
  const PARTE_CONN_LIST = 'in|di|la|al|del|nel|nella';
  const PARTE_CONN = `(?:(?:${PARTE_CONN_LIST})\\s+)?`;
  // Un gruppo con lo spazio iniziale: la sua lunghezza serve a lasciarla nel titolo.
  const PARTE = `(\\s+${PARTE_CONN}(?:${PARTI}))`;
  const TITLE_HEAD = new RegExp(`^(?:[,;:\\-–]\\s*|(?:e|ed|di(?!\\s+(?:${PARTI}))|che)\\s+)+`, 'i');
  const TITLE_TAIL = /(?:\s*[,;:\-–]|\s+(?:e|ed|di|da|a|il|la|per|entro|alle|con|che))+$/i;
  const PARTE_ORA = { mattina: [9, 0], pomeriggio: [12, 0], sera: [19, 0], notte: [22, 0] };
  const PARTE_CONN_HEAD = new RegExp(`^(?:${PARTE_CONN_LIST})\\s+`);
  const partOf = (s) => { if (!s) return null; const f = fold(s).trim().replace(PARTE_CONN_HEAD, '').replace(/\.$/, ''); return { mattino: 'mattina', mattinata: 'mattina', pom: 'pomeriggio', serata: 'sera', nottata: 'notte' }[f] || f; };
  const CONN = `(?:(?:entro|per|fino\\s+a|da|di|il|lo|la|nel|nella)\\s+|l${AP}\\s*){0,2}`;

  const OFFSET = `(?:${REMIND_NUM}\\s*(minuti|minuto|min|m|ore|ora|h|giorni|giorno)|(mezz${AP}|un${AP})\\s*ora|(il|un)\\s+giorno)\\s+prima`;
  const offsetMin = (m, i) => {
    if (m[i]) return num(m[i]) * unitMinutes(m[i + 1]);
    if (m[i + 2]) return fold(m[i + 2]).startsWith('mezz') ? 30 : 60;
    return 1440;
  };

  const DURATION = 'per\\s+(?:(\\d+)\\s*h\\s*(\\d+)\\s*m|(\\d+|' + NUM_WORDS +
    ')\\s*(minuti|minuto|min|m|ore|ora|h)|(mezz' + AP + '|un' + AP + ')\\s*ora)';
  const durationMinutes = (m) => {
    const n = m[1] ? Number(m[1]) * 60 + Number(m[2])
      : m[3] ? num(m[3]) * unitMinutes(m[4]) : fold(m[5]).startsWith('mezz') ? 30 : 60;
    return n >= 1 && n <= M.MAX_QUICK_DURATION ? n : null;
  };
  const timeMinute = (digits, words) => {
    if (!words) return Number(digits || 0);
    const f = fold(words).replace(/\s+/g, ' ');
    return /^mezz/.test(f) ? 30 : f === 'un quarto' ? 15 : f === 'tre quarti' ? 45 : Number(f);
  };
  const interval = (h, min, h2, min2) => {
    if (![h, h2].every((n) => n >= 0 && n <= 23) || ![min, min2].every((n) => n >= 0 && n <= 59)) return { invalid: true };
    const duration = M.minutesBetween(h * 60 + min, h2 * 60 + min2);
    return duration ? { h, min, duration } : { invalid: true };
  };

  // Ogni regola: espressione, tipo e cosa ricava. Il tipo decide i conflitti:
  // vince la prima data, la prima ora, e così via.
  // «1/2 kg», «2-3 mele» e «capitoli 3-4» non sono date. Senza l'anno il
  // trattino vale solo dopo «il»; la barra vale sempre, tranne prima di una
  // misura e per le frazioni comuni (1/2, 3/4…) in mezzo a una frase, dove
  // serve un segno: un giorno o un'ora accanto, un simbolo, «con», «da».
  const MISURA = new RegExp(`^\\s*(?:di|del|dell[oaie]|dei|degli|kg|hg|gr?|mg|[mcd]?l|[mck]?m|litr[oi]|ett[oi]|tazz[ae]|cucchiai\\w*|bicchier[ei]|or[ae]|minut[oi]|giornat[ae]|d${AP}ora)(?![\\p{L}\\p{N}])`, 'iu');
  const PRIMA = new RegExp(`(?:^|[,;:(]|(?<![${W}])(?:dal|al|del|${GIORNO}|scade|scadenza|(?:alle|ore|h)\\s*\\d{1,2}|\\d{1,2}[:.]\\d{2}))\\s*$`, 'iu');
  const DOPO = new RegExp(`^\\s*(?:$|[,;:.!?)#%+{/@*&]|[-–]\\s|(?:[-–]|e|o)\\s*\\d{1,2}/\\d|h\\s*\\d|\\d+\\s*(?:h|min|ore|or[ae])(?![${W}])|p[1-4](?!\\S)|\\d{1,2}[:.]\\d{2}|(?:alle|dalle|all${AP}|dall${AP}|ore\\s+\\d+|al|ogni|con|da|per|${PARTE_CONN}(?:${PARTI}))(?![${W}]))`, 'iu');
  function isDayMonth(m) {
    const after = m.input.slice(m.index + m[0].length);
    if (!m[0].includes('/')) return new RegExp(`(?:^|\\s)(?:il|l${AP})\\s*\\d`, 'iu').test(m[0]);
    if (/^\s*per\s/i.test(m[0])) return !MISURA.test(after);
    if (!/^\s*\d/.test(m[0])) return true;
    const [a, b] = [Number(m[1]), Number(m[2])];
    const sempre = a === 24 && b === 7; // «assistenza 24/7»
    if ((a > b && !sempre) || DOPO.test(after)) return true;
    if (MISURA.test(after)) return false;
    return !(sempre || (a < b && b <= 4)) || PRIMA.test(m.input.slice(0, m.index));
  }

  const RULES = [
    { kind: 'duration', re: rx(DURATION), get: (m) => ({ duration: durationMinutes(m) }) },
    { kind: 'time', re: rx('(\\d{1,2}):(\\d{2})\\s*[-–]\\s*(\\d{1,2}):(\\d{2})'), get: (m) => interval(...m.slice(1).map(Number)) },
    // «Ogni sera» e «ogni mattina» fissano anche un'ora. Le altre frasi
    // devono essere riconosciute interamente dalla grammatica condivisa.
    { kind: 'repeat', re: rx('ogni\\s+(mattina|sera)'), get: (m) => ({ repeat: 'FREQ=DAILY', part: partOf(m[1]), repeat_text: m[0] }) },

    // ── Promemoria: !ora, !30m prima, !30m; con ! finale è una sveglia ──
    { kind: 'remind', re: /(?<!\S)!(\d{1,2}):(\d{2})(!?)(?!\S)/gu, get: (m) => {
      const h = Number(m[1]), min = Number(m[2]);
      return h < 24 && min < 60 ? { remind: m[3] ? 'alarm' : 'notify', hour: { h, min } } : null;
    } },
    { kind: 'remind', re: /(?<!\S)!(ogni [^!\n]+?)\s+(?:alle\s+)?(\d{1,2})(?::(\d{2}))?!(?!\S)/giu, get: (m) => {
      if (Number(m[2]) > 23 || Number(m[3] || 0) > 59 || !Ricorrenza.read(m[1])) return null;
      return { remind: 'alarm', hour: { h: Number(m[2]), min: Number(m[3] || 0) }, phrase: m[1] };
    } },
    { kind: 'remind', re: new RegExp(`(?<![^\\s])!(?:\\s*${OFFSET}|\\s*${NUM}\\s*(minuti|minuto|min|m|ore|ora|h))(!?)(?![^\\s])`, 'giu'), get: (m) => {
      const delay = m[5] == null ? null : num(m[5]) * unitMinutes(m[6]);
      const offset = delay == null ? offsetMin(m, 1) : 0;
      return offset <= 43200 ? { remind: m[7] ? 'alarm' : 'notify', offset, delay } : null;
    } },

    { kind: 'priority', re: /(?<!\S)p([1-4])(?!\S)/giu, get: (m) => ({ priority: Number(m[1]) % 4 }) },
    { kind: 'assign', re: /(?<!\S)\+([\p{L}\p{N}_\-.]*[\p{L}\p{N}])/gu, get: (m) => ({ who: m[1] }) },
    { kind: 'label', re: /(?<![\p{L}\p{N}_%])%([\p{L}\p{N}][\p{L}\p{N}_\-]{0,39})(?![\p{L}\p{N}_\-%])/gu, get: (m) => ({ label: m[1] }) },

    // ── Sezione: «/Fatture» (dopo inizio testo o spazio: date, URL, «1/2» e «/etc/hosts» non contano) ──
    { kind: 'section', re: /(?<!\S)\/([\p{L}\p{N}_\-.]*[\p{L}\p{N}])(?![\p{L}\p{N}_\-.\/])/gu, get: (m) => ({ section: m[1] }) },

    // ── Progetto ──
    // «#In arrivo» con lo spazio è un alias di In arrivo (i nomi a più parole usano «_»: #In_arrivo, #inarrivo).
    { kind: 'project', re: /(?<![\p{L}\p{N}\/?=&])#in\s+arrivo(?![\p{L}\p{N}_\-.#])/giu, get: () => ({ project: 'In_arrivo' }) },
    { kind: 'project', re: /(?<![\p{L}\p{N}#\/?=&])#([\p{L}\p{N}_\-.]*[\p{L}\p{N}])(?![\p{L}\p{N}_\-#])/gu, get: (m) => ({ project: m[1] }) },

    // ── Date ──
    { kind: 'date', re: rx(`${CONN}(oggi|dopodomani|dopo\\s+domani|domani)(?:${PARTE}|\\s+(\\d{1,2})(?:[:.](\\d{2}))?(?![\\d/.:\\-]|\\s*${UNITA}(?![${W}])))?`), get: (m) => {
      const w = fold(m[1]).replace(/\s+/g, '');
      const days = w === 'dopodomani' ? 2 : /^dom/.test(w) ? 1 : 0;
      const part = partOf(m[2]);
      // «domani 9»: l'ora scritta subito dopo il giorno
      const hour = m[3] !== undefined && Number(m[3]) < 24 && (!m[4] || Number(m[4]) < 60) ? { h: Number(m[3]), min: Number(m[4] || 0) } : null;
      return { days, part, partLen: m[2]?.length, hour };
    } },
    { kind: 'date', re: rx(`${CONN}(?:(prossim[oa]|quest[oa])\\s+)?${GIORNO}(?:\\s+(prossim[oa]))?${PARTE}?`), get: (m) => ({
      weekday: dayIndex(m[2]), nextWeek: /^pross/i.test(m[1] || m[3] || ''),
      part: partOf(m[4]), partLen: m[4]?.length, abbr: !m[1] && !m[3] && !m[4] && m[2].length <= 5,
    }) },
    { kind: 'date', re: rx(`${CONN}(${GIORNI.join('|')})\\s+(\\d{1,2})(?![:.]\\d)(?:°|º)?(?:\\s+${MESE}(?:\\s+(\\d{4}))?)?${PARTE}?`), get: (m) => ({
      day: Number(m[2]), month: m[3] ? monthIndex(m[3]) : null, year: m[4] ? Number(m[4]) : null,
      part: partOf(m[5]), partLen: m[5]?.length, wd: dayIndex(m[1]), cut: m.index + m[0].search(/\d/),
    }) },
    { kind: 'date', re: rx(`${CONN}(\\d{1,2})(?:°|º)?\\s+(?:di\\s+)?${MESE}(?:\\s+(\\d{4}))?${PARTE}?`), get: (m) => ({ day: Number(m[1]), month: monthIndex(m[2]), year: m[3] ? Number(m[3]) : null, part: partOf(m[4]), partLen: m[4]?.length }) },
    // «il primo dicembre», «il terzo del mese»: solo col mese per esteso, «terzo set» resta testo.
    { kind: 'date', re: rx(`(?<!ogni\\s+)${CONN}(${ORDINALI.join('|')})\\s+(?:di\\s+)?(?:(${MESI.join('|')})(?:\\s+(\\d{4}))?|del\\s+(?:mese(\\s+prossimo)?|(prossimo)\\s+mese))${PARTE}?`), get: (m) => ({ day: ORDINALI.indexOf(fold(m[1])) + 1, month: m[2] ? monthIndex(m[2]) : null, year: m[3] ? Number(m[3]) : null, nextMonth: !!(m[4] || m[5]), part: partOf(m[6]), partLen: m[6]?.length }) },
    { kind: 'date', re: rx(`${CONN}(?<![.\\-])(\\d{4})-(\\d{1,2})-(\\d{1,2})(?![-\\d])`), get: (m) => ({ day: Number(m[3]), month: Number(m[2]) - 1, year: Number(m[1]) }) },
    { kind: 'date', re: rx(`${CONN}(\\d{1,2})[/-](\\d{1,2})(?:[/-](\\d{2,4}))?|${CONN}(\\d{1,2})\\.(\\d{1,2})\\.(\\d{2,4})`), get: (m) => {
      const y = m[3] || m[6];
      if (!y && !isDayMonth(m)) return null;
      return { day: Number(m[1] || m[4]), month: Number(m[2] || m[5]) - 1, year: y ? (y.length === 2 ? 2000 + Number(y) : Number(y)) : null };
    } },
    { kind: 'date', re: rx(`(?:entro\\s+|per\\s+)?(?:il|l${AP})\\s*(\\d{1,2})(?:°|º)?(?!\\s*(?:[:.]\\d|${UNITA}(?![${W}])))`), get: (m) => ({ day: Number(m[1]), month: null, year: null }) },
    { kind: 'date', re: rx(`(?:tra|fra|entro)\\s+${QUANTO}`), get: (m) => ({ rel: quanto(m, 1) }) },
    { kind: 'date', re: rx(`met[aà]\\s+(?:di\\s+)?${MESE}`), get: (m) => ({ day: 15, month: monthIndex(m[1]), year: null }) },
    { kind: 'date', re: rx(`(?<!(?<![${W}])di\\s+)(?:un giorno|${NUM}\\s+mesi)`), get: (m) => ({ rel: { n: m[1] ? num(m[1]) : 2, unit: 'mese' } }) },
    { kind: 'date', re: rx('pi[uù] tardi in settimana'), get: () => ({ days: 2 }) },
    { kind: 'date', re: rx('(?:(?:la|il|l)\\s*[\'’]?\\s*)?(?:(settimana|mese|anno)\\s+prossim[oa]|prossim[oa]\\s+(settimana|mese|anno))'), get: (m) => ({ next: fold(m[1] || m[2]) }) },
    { kind: 'date', re: rx(`(?:(nel|questo|prossimo|per\\s+il|entro\\s+il|il)\\s+)?(?:weekend|week-end|fine\\s+settimana)`), get: (m) => ({ weekend: true, nextWeekend: /^pross/i.test(m[1] || '') }) },
    { kind: 'date', re: rx('(?:(?:a|per|entro)\\s+)?fine\\s+mese'), get: () => ({ endOfMonth: true }) },
    { kind: 'date', re: rx(`(?:(?:a|per|entro|il\\s+giorno\\s+di)\\s+)?(?:la\\s+)?(capodanno|ferragosto|san\\s+valentino)`), get: (m) => {
      const f = fold(m[1]).replace(/\s+/g, ' ');
      const [day, month] = { capodanno: [1, 0], ferragosto: [15, 7], 'san valentino': [14, 1] }[f];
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
      return rx(`(?<intro>alle|all${AP}|ore|h|dalle|dall${AP})\\s*(?<h>${ORA})(?!\\s*${UNITA}(?![${W}]))${MIN('m')}(?:${DAL}(?:\\s+alle\\s+|\\s*-\\s*)(?<h2>${ORA})${MIN('n')})?`);
    })(), get: (m) => {
      const g = m.groups;
      // Ore in lettere solo dopo «alle» e «dalle»: «2 ore tre volte» resta testo.
      if (!/^\d+$/.test(g.h) && /^(ore|h)$/i.test(g.intro)) return null;
      const h = num(g.h), min = timeMinute(g.m, g.me);
      return g.h2 ? interval(h, min, num(g.h2), timeMinute(g.n, g.ne)) : { h, min };
    } },
    // «nel pomeriggio», «in serata» (niente «di»: «turno di notte» resta testo): senza giorno vale oggi, o domani se già passata.
    { kind: 'part', re: rx(`(?:nel|nella|in|al)\\s+(${PARTI})`), get: (m) => ({ part: partOf(m[1]) }) },
    { kind: 'part', re: rx('di (mattina|pomeriggio|sera)'), get: (m) => ({ part: partOf(m[1]) }) },
    { kind: 'time', re: rx('(?<!!)(\\d{1,2}):(\\d{2})(?!!)'), get: (m) => ({ h: Number(m[1]), min: Number(m[2]) }) },
    { kind: 'time', re: rx('(?:(?:a|verso|per)\\s+)?(mezzogiorno|mezzanotte)'), get: (m) => (fold(m[1]) === 'mezzogiorno' ? { h: 12, min: 0 } : { h: 23, min: 59 }) },
  ];

  // Fra virgolette vale solo una data o una ripetizione che le riempie, se fuori
  // non ce n'è un'altra: allora non sono un titolo citato e diventano spazi.
  const DATED = ['date', 'time', 'part', 'repeat'];
  const QUOTED = /"([^"]+)"|«([^»]+)»|“([^”]+)”/g;
  function unquote(text, opts, ignore) {
    const outside = text.replace(QUOTED, ' ');
    if (outside === text || parse(outside, { now: opts.now }).tokens.some((t) => t.kind === 'date' || t.kind === 'repeat')) return text;
    let used = false;
    return text.replace(QUOTED, (all, a, b, c) => {
      const inner = a || b || c, r = used || (opts.titolo || '').includes(all) ? null : parse(inner, { now: opts.now });
      if (!r || r.title || !r.tokens.length || !r.tokens.every((t) => DATED.includes(t.kind) && !ignore.has(fold(t.text)))) return all;
      used = true;
      return ` ${inner} `;
    });
  }
  // Parti che non si toccano.
  function untouched(text) {
    const out = [];
    // Un indirizzo resta intero: #ancora, date e % al suo interno non contano.
    const re = /(?<!\S)[a-z][a-z\d+.\-]*:\/\/\S+|"[^"]*"|«[^»]*»|“[^”]*”|(?<!\S)(?:[@*][\p{L}\p{N}_\-.]+|#[\p{L}\p{N}_\-.]+#[\p{L}\p{N}_\-.#]+)/gu;
    let m;
    while ((m = re.exec(text))) out.push([m.index, m.index + m[0].length]);
    return out;
  }

  // Persona da «+nome»: nome utente, nome completo senza spazi o solo il nome.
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

  const OFFSET_LABEL = (min) => (min === 0 ? "all'orario del task" : min % 1440 === 0 ? `${min / 1440 === 1 ? '1 giorno' : min / 1440 + ' giorni'} prima` : min % 60 === 0 ? `${min / 60 === 1 ? '1 ora' : min / 60 + ' ore'} prima` : min > 60 ? `${Math.floor(min / 60)} h ${min % 60} min prima` : `${min} min prima`);
  const GG = ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab'];
  const MM = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];

  // «Il 31 di ogni mese» parte dal giorno, non da «ogni»: così il giorno resta nella regola.
  // Prima si cerca «di ogni mese», poi il giorno nei 120 caratteri prima: così un testo
  // ostile non blocca il parser (l'oggetto delle mail non ha un limite).
  const DI_OGNI_MESE = rx(`di\\s+ogni\\s+(?:${NUM}\\s+)?mes[ei]`);
  // I primi cinque anche al femminile, per i giorni della settimana («la prima domenica»).
  const ORDINALE = '(?:prim|second|terz|quart|quint|ultim)[oa]';
  // Ogni parola combacia in un modo solo: con due, un elenco lungo bloccherebbe il parser.
  const NEL_MESE = `(?:(?:giorn[oi]\\s+)?\\d{1,2}[°ºª]?(?:\\s+${GIORNO})?|${ORDINALE}(?:\\s+(?:giorno|${GIORNO}))?|${ORDINALI.slice(5).join('|')})`;
  const ARTICOLO = `(?:(?:il|la|(?:tutti\\s+)?i)\\s+|l${AP}\\s*)`;
  // «Palazzina 3, il 15 di ogni mese»: dopo la virgola l'articolo continua solo un elenco che ne ha già uno.
  const elenco = (dopoVirgola) => `${NEL_MESE}(?:(?:\\s*[,\\-]\\s*${dopoVirgola}|\\s+(?:e|o|al?)\\s+(?:${ARTICOLO}|del\\s+|dell${AP}\\s*)?)${NEL_MESE})*`;
  const GIORNO_PRIMA = new RegExp(`(?<![${W}])(?:(?<articolo>${ARTICOLO})${elenco(`${ARTICOLO}?`)}|${elenco('')}|(?<fine>(?:(?:alla|a|la)\\s+)?fine))\\s+$`, 'giu');
  // Un numero senza articolo può essere altro: «verso le 15», «alle 9 e 15», «venerdì 15», «i primi 15», «n. 15».
  const ALTRO_NUMERO = new RegExp(`(?<![${W}])(?:(?:(?:d?al)?le|ore|h|d?all${AP})\\s*(?:[${W}]+\\s+e\\s+)?|(?:(?:prim|ultim)[ie]|nr?\\.?|num\\.?|numero|euro|oggi|domani|${GIORNI.join('|')}|${AB}\\.?)\\s*)$`, 'iu');
  // Il giorno scritto prima di text[i], dove comincia «di ogni mese», o null. testo: una
  // regola non c'è («dal 15», «prima del 15», «della fine») e la frase resta nel titolo.
  function giornoPrima(text, i) {
    const from = Math.max(0, i - 120), before = text.slice(from, i);
    let scartato = false;
    GIORNO_PRIMA.lastIndex = 0;
    for (let m; (m = GIORNO_PRIMA.exec(before)); GIORNO_PRIMA.lastIndex = m.index + 1) {
      const prima = before.slice(0, m.index), { articolo, fine } = m.groups;
      const di = /(?<![\p{L}\p{N}])(?:(?:dal|al|del|dalla|della)\s+|dell['’]\s*)$/iu.exec(prima)?.[0] || '';
      if (!articolo && !di) {
        // «€ 15» e «50» non sono giorni. Dopo uno scarto, il resto dell'elenco vale solo con l'articolo.
        const numero = !fine && /^\d+/.exec(m[0])?.[0];
        const attaccato = !/(?:^|[\s(]|[^\d][,;:])$/.test(prima); // «1/15», «9:15»
        const altro = numero && (numero < 1 || numero > 31 || /[^\p{L}\p{N}\s.,;:!?()]\s*$/u.test(prima) || ALTRO_NUMERO.test(prima));
        if (scartato || attaccato || altro) {
          scartato = true;
          continue;
        }
      }
      const limite = /(?<![\p{L}\p{N}])(?:prima(?:\s+di)?|dopo|(?<!non\s+)oltre|fino)\s+$/iu.test(prima.slice(0, prima.length - di.length));
      const testo = /^(?:d?al|d[ae]lla)\s/i.test(di) || limite;
      // «Entro», «per» e «del» escono dal titolo con la ripetizione, come «entro» e «per» con una data.
      const lead = testo ? '' : di || /(?<![\p{L}\p{N}])(?:entro(?:\s+e\s+non\s+oltre)?|non\s+oltre|per)\s+$/iu.exec(prima)?.[0] || '';
      return { index: from + m.index - (testo ? di.length : 0), length: m[0].length, giorno: true, testo, lead: lead.length };
    }
    return null;
  }

  const REPEAT_START = rx(`per\\s+${NUM}\\s+(?:giorn[oi]|settiman[ae]|mes[ei]|ann[oi])|ogni!?|(?:nei\\s+)?giorni\\s+feriali|tutt[ie]\\s+(?:i|le|gli)|giornalmente|quotidianamente|settimanalmente|mensilmente|annualmente|(?:il|la)\\s+${GIORNO}|(?:dal|da)\\s+${GIORNO}\\s+al?\\s+${GIORNO}|(?:lun\\.?|luned[iì])\\s*-\\s*(?:ven\\.?|venerd[iì])`);
  const REPEAT_PART = new RegExp('^' + PARTE, 'iu');
  const REPEAT_MORE = new RegExp(`^\\s*(?:per\\s+${QUANTO}|fino\\s|(?:a partire )?(?:dal|dalla|da)\\s|,\\s*\\d|e\\s+(?:\\d|${GIORNO}))`, 'iu');
  // «ogni lunedì da Mario»: «da» con un nome di una, due o tre parole non è l'inizio della
  // serie, se poi ci sono solo simboli e ore. Con qualunque altra cosa la frase resta nel
  // titolo: un limite scritto in un modo non previsto non va perso.
  const PAROLA = `\\p{L}+(?:['’\\-]\\p{L}+)*`;
  const DA_NOME = new RegExp(`[^\\S\\n]*da[^\\S\\n]+(${PAROLA}(?:[^\\S\\n]+(?!alle(?!\\p{L}))${PAROLA}){0,2})(?![${W}'’\\-])`, 'iuy');
  // Parole che non fanno un nome: mesi, giorni, stagioni, feste con una data, preposizioni e parole di tempo.
  const NON_NOME = new Set([...MESI, ...GIORNI.map((g) => fold(g.replace('[iì]', 'i'))),
    ...('gen feb mar apr mag giu lug ago set sett ott nov dic lun mart mer gio giov ven sab dom ' +
      'di a da in con su per tra fra del dello della dell dei degli delle al allo alla all ai agli alle dal dallo dalla dall dai dagli dalle nel nello nella nell nei negli nelle sul sulla ' +
      'oggi domani dopodomani ieri stasera stamattina stamani stanotte domattina ora adesso subito sempre mai poi dopo prima fino sino finche sinche fintantoche entro oltre non quando ogni questo questa quest salvo tranne eccetto escluso esclusi feriali ' +
      'massimo minimo circa volta volte lezione lezioni po giorno giorni gg settimana settimane sett mese mesi anno anni ore minuto minuti mattina mattino pomeriggio sera serata notte mezzogiorno mezzanotte weekend capodanno epifania carnevale pasqua ferragosto natale ' +
      'primavera estate autunno inverno prossimo prossima prossimi prossime altro altra altri altre ultimo ultima fine meta inizio').split(' ')]);
  const SIMBOLI = ['remind', 'priority', 'label', 'assign', 'section', 'project'];
  const ALLE = /alle[^\S\n]+(?:[01]?\d|2[0-3])(?::[0-5]\d)?(?![\p{L}\p{N}:.])/iuy;
  function daNome(text, i) {
    DA_NOME.lastIndex = i;
    const m = DA_NOME.exec(text);
    if (!m || m[1].split(/[\s'’\-]+/).some((w) => NON_NOME.has(fold(w)))) return false;
    for (i = DA_NOME.lastIndex; ;) {
      i = spaces(text, i);
      if (i === text.length || text[i] === '\n') return true;
      ALLE.lastIndex = i;
      i = ALLE.test(text) ? ALLE.lastIndex : pieceEnd(text, i, SIMBOLI);
      if (i < 0) return false;
    }
  }

  // Fine del pezzo che una regola riconosce proprio in text[i], o -1.
  const BETWEEN = ['time', 'part', 'duration', 'remind', 'priority', 'label', 'assign', 'section', 'project'];
  function pieceEnd(text, i, kinds = BETWEEN) {
    for (const r of RULES) {
      if (!kinds.includes(r.kind)) continue;
      r.re.lastIndex = i;
      const m = r.re.exec(text);
      if (m?.index === i && r.get(m)) return i + m[0].length;
    }
    return -1;
  }
  const spaces = (text, i) => i + /^[^\S\n]*/.exec(text.slice(i))[0].length;
  // «ogni 31» è un giorno del mese solo in fondo o prima di un'ora o di un simbolo:
  // «ogni 20 pagine», «ogni 8 ore» e «ogni 2 weekend» contano altro.
  function dayAlone(text, i) {
    if (REPEAT_PART.test(text.slice(i))) return true; // «ogni 27 mattina»
    i = spaces(text, i);
    return /^(?:$|[\n,;{])/.test(text.slice(i)) || (!/^(?:ore|h)(?!\p{L})/iu.test(text.slice(i)) && pieceEnd(text, i) >= 0);
  }

  function repeatTokens(text, inShield, today) {
    const tokens = [], literals = [];
    const starts = [...[...text.matchAll(DI_OGNI_MESE)].map((m) => giornoPrima(text, m.index)).filter(Boolean),
      ...[...text.matchAll(REPEAT_START)].map((m) => ({ index: m.index, length: m[0].length, lead: 0 }))].sort((a, b) => a.index - b.index);
    for (const { index: start, length, giorno, testo, lead } of starts) {
      if (inShield(start, start + length) || /^!/.test(text[start - 1] || '') || tokens.some((t) => start < t.end) || literals.some(([a, b]) => start >= a && start < b)) continue;
      const source = text.slice(start, start + 200).split(/\s+(?=[#%+/!{])|\n/)[0];
      const ends = [...source.matchAll(/[^\s,;]+/g)].map((word) => word.index + word[0].length).reverse();
      const read = !testo && ends.map((end) => source.slice(0, end).replace(/[,;]+$/, '')).find((phrase) => Ricorrenza.read(phrase, today));
      if (!read || (/^ogni\s+\d+$/i.test(read) && !dayAlone(text, start + read.length)) || (REPEAT_MORE.test(source.slice(read.length)) && !daNome(text, start + read.length) &&
          !new RegExp('^\\s*' + DURATION + '(?![\\p{L}\\p{N}])', 'iu').test(source.slice(read.length)))) {
        // Anche una frase fuori grammatica resta insieme nel titolo. Non
        // interpretarvi date singole o una serie più corta (C3).
        if (giorno || /^ogni(?:!|\s)/i.test(source) && !/^ogni\s+(mattina|sera)\b/i.test(source)) literals.push([start, start + source.length]);
        continue;
      }
      const part = REPEAT_PART.exec(source.slice(read.length));
      const end = start + read.length + (part?.[1].length || 0);
      if (!inShield(start, end)) tokens.push({ kind: 'repeat', start: start - lead, end, order: -1, v: {
        phrase: read, part: partOf(part?.[1]), partLen: part?.[1].length,
      } });
    }
    return { tokens, literals };
  }

  // «ogni giorno alle 18 fino al 31 gennaio»: inizio e fine valgono per la serie
  // anche dopo l'ora, la durata o un simbolo. Senza, «31 gennaio» sarebbe la prima volta.
  const BOUND_START = new RegExp(`(?:per\\s+${NUM}(?=\\s+(?:giorn|settiman|mes|ann))|fino|(?:a\\s+partire\\s+)?(?:dal|dalla|da))\\s|(?:a\\s+partire\\s+)?dall${AP}`, 'iuy');
  function repeatBound(text, f, inShield, today) {
    let i = spaces(text, f.end);
    for (let end; (end = pieceEnd(text, i)) >= 0;) i = spaces(text, end);
    BOUND_START.lastIndex = i;
    if (!BOUND_START.test(text)) return null;
    const source = text.slice(i, i + 100).split(/\s+(?=[#%+/!{])|\n/)[0];
    const ends = [...source.matchAll(/[^\s,;]+/g)].map((word) => word.index + word[0].length).reverse();
    const phrase = ends.map((end) => source.slice(0, end)).find((x) => Ricorrenza.read(`${f.v.phrase || 'ogni giorno'} ${x}`, today));
    return phrase && !inShield(i, i + phrase.length) ? { kind: 'repeat', start: i, end: i + phrase.length, order: -1, v: { of: f, phrase } } : null;
  }

  // Minuti fra un'ora d'avviso e quella del task, nello stesso giorno.
  const clockOffset = (day, time, hour) => (new Date(day + 'T' + time) - new Date(day + 'T' + hm(hour.h, hour.min))) / 60000;

  /**
   * text: quello che ha scritto la persona.
   * opts.now: Date di riferimento; opts.projects: [{id, name}];
   * opts.sections: [{id, project_id, name, position, archived, deleted}], per «/sezione»
   *   (non per i sottotask, che non ne hanno): si cerca fra quelle attive del
   *   progetto di «#progetto» o, senza, di opts.project_id. opts.createSections:
   *   nomi di sezioni da creare (scelte dal menu /), che non esistono ancora.
   * opts.due_date, opts.due_time, opts.repeat: quelli che il task ha già, per «!30m».
   *   opts.chip: data e ora vengono dal chip Data e valgono se il testo non scrive un giorno.
   *   opts.chipTime: l'ora è stata scelta apposta, e vale anche con un giorno scritto.
   *   opts.task: sono quelle di un task che c'è già: come dal chip, e l'ora vale finché
   *   il testo non scrive un giorno o una ripetizione.
   *   opts.decided: { due_date, due_time } che prevalgono su quelli scritti.
   * opts.singleReminder: c'è posto per un promemoria solo e non per un istante preciso (gli eventi).
   * opts.dayRemind: «prima» vale anche senza un'ora.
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
    text = unquote(text, opts, ignore);
    const shield = untouched(text);
    const deadlines = [];
    if (!opts.deadlineOnly) {
      let depth = 0, start = 0;
      for (let i = 0; i < text.length; i++) {
        if (shield.some(([a, b]) => i >= a && i < b)) continue;
        if (text[i] === '{') { if (depth++ === 0) start = i; }
        if (text[i] !== '}' || !depth || --depth) continue;
        const end = i + 1;
        shield.push([start, end]);
        const inner = text.slice(start + 1, i).trim();
        if (/[{}]/.test(inner)) continue;
        const parsed = parse(inner, { now, deadlineOnly: true });
        if (parsed.due_date && !parsed.due_time && !parsed.title &&
            parsed.tokens.length === 1 && parsed.tokens[0].kind === 'date') {
          deadlines.push({ kind: 'deadline', start, end, v: { date: parsed.due_date }, order: -1 });
        }
      }
      if (depth) shield.push([start, text.length]);
    }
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
      if (firstP) { sectionProject = findProject(firstP.v.project, projects)?.id || null; newProject = !sectionProject && !!opts.newProjects; }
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
      if (year === null && d < today && !opts.calendarYear) d = new Date(y + 1, month, day);
      return d.getMonth() === month ? d : null;
    };

    // Tutte le corrispondenze; poi vince la più lunga che parte prima.
    const { tokens: repeats, literals } = repeatTokens(text, inShield, ymd(today));
    let found = [...repeats, ...deadlines];
    RULES.forEach((r, order) => {
      r.re.lastIndex = 0;
      let m;
      while ((m = r.re.exec(text))) {
        if (m[0].trim() === '') { r.re.lastIndex++; continue; }
        // Spazi iniziali e finali non fanno parte del pezzo riconosciuto.
        const lead = m[0].length - m[0].trimStart().length;
        const start = m.index + lead;
        const end = m.index + m[0].trimEnd().length;
        if (inShield(start, end) || literals.some(([a, b]) => start < b && end > a)) continue;
        const v = r.get(m);
        if (v) found.push({ kind: r.kind, start, end, v, order });
      }
    });
    found.push(...found.filter((f) => f.kind === 'repeat').map((f) => repeatBound(text, f, inShield, ymd(today))).filter(Boolean));
    // Un giorno completo che non combacia con la data resta nel titolo.
    const datedWeekdays = new Set(found.filter((f) => f.v.wd !== undefined).map((f) => f.start));
    found = found.filter((f) => f.v.weekday === undefined || !datedWeekdays.has(f.start));
    for (const f of found) {
      if (f.v.wd === undefined) continue;
      const d = fromDayMonth(f.v.day, f.v.month, f.v.year);
      if (d && d.getDay() !== f.v.wd) f.start = f.v.cut;
    }
    if (found.some((f) => f.kind === 'repeat' || (f.kind === 'date' && !f.v.abbr))) found = found.filter((f) => !f.v.abbr);
    // «per 2 settimane» con una data o una ripetizione già scritta non è una serie.
    const spanOnly = (f) => f.kind === 'repeat' && !f.v.of && /^per\s/i.test(f.v.phrase || '');
    // Né lo è la data «3 mesi» che sta dentro «per 3 mesi».
    const spans = found.filter(spanOnly), inSpan = (f) => f.kind === 'date' && spans.some((x) => f.start >= x.start && f.end <= x.end);
    if (found.some((f) => (f.kind === 'date' && !inSpan(f)) || (f.kind === 'repeat' && !f.v.of && !spanOnly(f)))) found = found.filter((f) => !spanOnly(f) && !inSpan(f) && !(f.v.of && spanOnly(f.v.of)));
    found.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start) || a.order - b.order);
    const skipped = new Set();
    const taken = [], spare = [];
    const labels = [];
    const first = {};
    let bound = null;
    const written = [];
    for (const f of found) {
      if (taken.some((t) => f.start < t.end && f.end > t.start)) continue;
      const span = f.start + ':' + f.end;
      if (skipped.has(span)) continue;
      const key = fold(text.slice(f.start, f.end));
      if (ignore.get(key)) { ignore.set(key, ignore.get(key) - 1); skipped.add(span); if (f.v.of || f.kind === 'remind') taken.push(f); continue; }
      if (f.v.of) { if (first.repeat === f.v.of) taken.push(bound = f); continue; }
      // Un'«ogni lunedì» conta come ripetizione e data: niente seconda data.
      const k = f.kind;
      if (k === 'assign') {
        const who = findPerson(f.v.who, opts.peopleForProject ? opts.peopleForProject(sectionProject) : people, opts.me);
        if (!who || assigned.some((a) => a.p.id === who.id)) continue;
        assigned.push({ f, p: who });
        taken.push(f);
        continue;
      }
      if (k === 'label') {
        // Prima il nome dell'etichetta esistente, poi i doppioni su quel nome (%ab %a-b è una sola).
        const name = (opts.labels || []).find((x) => fold(x) === fold(f.v.label)) || unicoPerLettere(f.v.label, opts.labels || [], (x) => x) || f.v.label;
        if (labels.some((l) => fold(l.name) === fold(name))) continue;
        labels.push({ f, name });
        taken.push(f);
        continue;
      }
      if (f.v.invalid || (k === 'duration' && !f.v.duration)) { taken.push(f); continue; }
      // La data dentro una seconda ripetizione («… e il 20 di ogni mese») resta con lei nel titolo.
      if (k === 'remind') {
        if ((opts.singleReminder && written.length) || (f.v.phrase && written.some((x) => x.v.phrase))) {
          taken.push(f);
          continue;
        }
        written.push(f);
        taken.push(f);
        continue;
      }
      if (first[k]) { if (k === 'repeat') spare.push(f); continue; }
      if (k === 'date' && spare.some((x) => f.start >= x.start && f.end <= x.end)) continue;
      if (k === 'project' && !findProject(f.v.project, projects) && !opts.newProjects) continue;
      if (k === 'section') {
        const r = sectionOf(f.v.section, sectionProject);
        if (!r.found && !r.create) continue;
        f.sec = r;
      }
      first[k] = f;
      taken.push(f);
    }

    const out = { title: '', due_date: null, due_time: null, project_id: null, project_name: null, project_missing: [], repeat: 'none', repeat_from: null, repeat_step: null, repeat_text: null,
      priority: 0, place: null, remind: 'none', remind_offset: 0, remind_abs: null, reminders: [], section_id: null, section_name: null, section_missing: null, assignees: assigned.map((a) => a.p.id), labels: labels.map((l) => l.name), tokens: [] };
    let date = null; let time = null; let part = null; let passed = false;
    let D = first.date?.v;
    if (D) {
      if (D.days !== undefined) date = at(now, D.days);
      else if (D.nextWeek) date = at(nextMonday(), (D.weekday + 6) % 7); // «venerdì prossimo»: quello della settimana dopo
      else if (D.weekday !== undefined) date = nextWeekday(D.weekday, true);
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
      else if (D.nextWeekend) date = at(nextMonday(), 5);
      else if (D.weekend) date = nextWeekday(6, true);
      else if (D.endOfMonth) date = new Date(now.getFullYear(), now.getMonth() + 1, 0);
      part = D.part || null;
      if (!date) { delete first.date; D = null; } // 31 febbraio e simili: resta nel titolo
    }

    const R = first.repeat?.v;
    if (R?.part && !part) part = R.part;

    const alarmRepeat = written.find((f) => f.v.phrase);
    const clock = written.find((f) => f.v.hour);
    // Con un'ora scelta apposta, «!14:00» è solo l'avviso, come in «alle 15 !14:00».
    const own = opts.decided || {};
    const chip = opts.chip || opts.task, chipTime = opts.chipTime || (opts.task && !first.date && !first.repeat);
    const chosen = 'due_time' in own ? own.due_time : chipTime ? opts.due_time : null;
    const senzaOra = 'due_time' in own && !own.due_time;
    let T = first.time?.v || first.date?.v.hour || (chosen || senzaOra ? null : clock?.v.hour);
    const fromClock = !time && T && T === clock?.v.hour ? clock : null;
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

    // L'ora già scelta cade se il testo scrive un giorno, salvo una scelta esplicita.
    const known = 'due_time' in own ? own.due_time : chip && !chipTime && (first.date || first.repeat) ? null : opts.due_time;
    const day = 'due_date' in own ? own.due_date : opts.due_date;
    const agenda = !!(date || time || known || (day && (chip || 'due_date' in own || day !== ymd(now))));
    const fromDelay = !agenda && !senzaOra && written.find((f) => f.v.delay != null);
    if (fromDelay) {
      const target = new Date(now.getTime() + fromDelay.v.delay * 60000);
      date = at(target, 0);
      time = [target.getHours(), target.getMinutes()];
    }
    // Un'ora senza giorno: oggi se non è passata, altrimenti domani.
    if (time && !date) {
      const cand = at(now, 0); cand.setHours(time[0], time[1], 0, 0);
      passed = cand.getTime() <= now.getTime();
      date = at(now, passed ? 1 : 0);
    }
    const explicitTime = 'due_time' in own ? known : time ? hm(...time) : known;
    const baseDay = 'due_date' in own ? own.due_date
      : date && (D || !chip || !opts.due_date) ? ymd(date) : opts.due_date
        || ymd(at(now, explicitTime && explicitTime <= hm(now.getHours(), now.getMinutes()) ? 1 : 0));
    const series = !!(R || alarmRepeat || M.isRepeat(opts.repeat));
    // Una serie parte dalla sua prima data: «!02:30» si conta su quel giorno, non su oggi.
    const serie = (phrase) => {
      const s = phrase && Ricorrenza.read(phrase, ymd(passed ? today : date || today));
      if (!s) return null;
      // Oggi a un'ora già passata: si parte dalla volta dopo della serie.
      const next = passed && s.date === ymd(today) && M.nextDue(s.date, s.repeat, M.stepOf(s));
      return { ...s, date: D && date ? ymd(date) : next || s.date };
    };
    let phrase = bound ? `${R.phrase || 'ogni giorno'} ${bound.v.phrase}` : R?.phrase || alarmRepeat?.v.phrase;
    let recurrence = serie(phrase);
    const reminderDay = () => 'due_date' in own ? own.due_date : recurrence?.date || baseDay;
    // «!ogni lunedì 9!» dopo l'ora del task non è un promemoria, quindi non dice la serie.
    if (alarmRepeat && phrase === alarmRepeat.v.phrase && explicitTime && reminderDay() && clockOffset(reminderDay(), explicitTime, alarmRepeat.v.hour) < 0) recurrence = phrase = null;
    // Senza ora il task vale fino a sera: «oggi !30m» avvisa anche dopo le 9.
    const deadline = baseDay && new Date(baseDay + 'T' + (explicitTime || '23:59')).getTime();
    const accepted = [];
    for (const f of written) {
      const q = f.v;
      const day = reminderDay();
      let offset = q.offset || (q.hour && explicitTime && day ? clockOffset(day, explicitTime, q.hour) : 0);
      if (offset < 0 || q.offset && !explicitTime && !opts.dayRemind) continue;
      // Tolte a mano sia l'ora sia la data, «!14:00» non ha un giorno.
      if (q.hour && !q.phrase && senzaOra && !day) continue;
      let abs = null;
      // Tolta l'ora del task a mano, «!14:00» resta un avviso a quell'ora di quel giorno.
      if (q.hour && !q.phrase && senzaOra && day) {
        abs = new Date(day + 'T' + hm(q.hour.h, q.hour.min)).getTime();
        offset = null;
        if (opts.singleReminder) continue;
      } else if (q.delay != null && f !== fromDelay) {
        abs = Math.floor(now.getTime() / 60000 + q.delay) * 60000;
        if (deadline && abs > deadline && !fromDelay && !series) continue;
        offset = series ? null : M.remindOffset({ remind: q.remind, remind_abs: abs }, baseDay, explicitTime);
        if (opts.singleReminder && offset === null) continue;
        if (!date && !opts.due_date && baseDay) date = M.parseYmd(baseDay);
      } else if (!date && !time && !opts.due_date) date = today;
      const row = abs == null ? { type: q.remind, offset_min: offset } : { type: q.remind, at: M.stamp(abs) };
      accepted.push({ f, row, offset, abs });
    }
    if (phrase) {
      if (recurrence) {
        const { date: day, ...rule } = recurrence;
        if (bound) rule.repeat_text = `${R.phrase || R.repeat_text} ${bound.v.phrase}`;
        Object.assign(out, M.settleRepeat(rule));
        if (!D || !date) date = M.parseYmd(day);
      } else if (R) delete first.repeat;
    } else if (R) {
      Object.assign(out, M.settleRepeat(R));
      if (!date) date = today;
    }
    out.reminders = M.uniqueReminders(accepted.map((x) => x.row));
    // API v1, posta ed Eventi leggono ancora un solo promemoria.
    const legacy = accepted.find((x) => x.offset !== null);
    if (legacy) {
      out.remind = legacy.row.type;
      out.remind_offset = legacy.offset;
      out.remind_abs = legacy.abs;
    }
    if (first.priority) out.priority = first.priority.v.priority;
    if (first.project) {
      const name = first.project.v.project;
      const project = findProject(name, projects);
      if (project) { out.project_id = project.id; out.project_name = project.name; }
      else {
        out.project_name = name.replace(/[_]+/g, ' ');
        out.project_missing = [out.project_name.charAt(0).toUpperCase() + out.project_name.slice(1)];
      }
    }

    if (first.section) {
      const f = first.section;
      if (f.sec.found) { out.section_id = f.sec.found.id; out.section_name = f.sec.found.name; }
      else { out.section_missing = (opts.createSections || []).find((n) => soloLettere(n) === soloLettere(f.v.section)); out.section_name = out.section_missing; }
    }

    if (T?.duration) delete first.duration;
    out.duration = T?.duration || first.duration?.v.duration || null;
    out.duration_unit = out.duration ? 'minute' : null;
    out.deadline = first.deadline?.v.date || null;
    if (date) out.due_date = ymd(date);
    if (time) out.due_time = hm(time[0], time[1]);

    // Pezzi riconosciuti, per mostrarli e per poterli tenere come testo.
    // Su un task che c'è già un'ora da sola lascia la sua data.
    const shown = opts.task && opts.due_date && !D && !R && !recurrence ? M.parseYmd(opts.due_date) : date;
    const relDay = (d) => {
      const diff = Math.round((at(d, 0) - today) / 86400000);
      return diff === 0 ? 'Oggi' : diff === 1 ? 'Domani' : `${GG[d.getDay()]} ${d.getDate()} ${MM[d.getMonth()]}${d.getFullYear() !== now.getFullYear() ? ' ' + d.getFullYear() : ''}`;
    };
    const label = {
      duration: () => M.durationLabel(out),
      deadline: () => 'Scadenza ' + relDay(M.parseYmd(out.deadline)),
      date: () => relDay(date) + ((first.date.v.rel || (first.date.v.hour && !first.time)) && out.due_time ? ' ' + out.due_time : ''),
      time: () => (first.date ? '' : relDay(shown) + ' ') + M.taskTimeLabel(out),
      repeat: () => M.repeatLabel(out.repeat, { ...out, repeat_text: null }),
      priority: () => out.priority ? 'Priorità ' + ['', 'alta', 'media', 'bassa'][out.priority] : 'Nessuna priorità',
      part: () => label.time(),
      section: () => (out.section_id ? 'Sezione ' : 'Nuova sezione «') + out.section_name + (out.section_id ? '' : '»'),
      project: () => {
        if (out.project_id) { const chain = []; let p = projects.find((x) => x.id === out.project_id); while (p && chain.length < 6) { chain.unshift(p.name); p = projects.find((x) => x.id === p.parent_id); } return chain.join(' › '); }
        return `Nuovo progetto «${out.project_missing[0]}»`;
      },
    };
    // Già passata: la chip si colora come i task scaduti.
    const due = shown && new Date(shown.getFullYear(), shown.getMonth(), shown.getDate(), ...(time || [23, 59]));
    const past = due && due < now;
    for (const k of ['date', 'time', 'part', 'repeat', 'priority', 'project', 'section', 'duration', 'deadline']) {
      const f = first[k];
      if (!f) continue;
      const tok = { kind: k, start: f.start, end: f.end, text: text.slice(f.start, f.end), label: label[k]() };
      if (f.v.partLen && !T) tok.partLen = f.v.partLen;
      if (past && (k === 'date' || k === 'time' || k === 'part')) tok.past = true;
      out.tokens.push(tok);
    }
    for (const { f, row } of accepted) {
      const when = row.at ? relDay(new Date(row.at)).toLowerCase() + ' ' + row.at.slice(11) : OFFSET_LABEL(row.offset_min);
      out.tokens.push({ kind: 'remind', start: f.start, end: f.end, text: text.slice(f.start, f.end), setsTime: f === fromClock || f === fromDelay, reminder: row, label: (row.type === 'alarm' ? 'Sveglia ' : 'Notifica ') + when });
    }
    if (bound && first.repeat) out.tokens.push({ kind: 'repeat', start: bound.start, end: bound.end, text: text.slice(bound.start, bound.end), label: label.repeat() });
    for (const a of assigned) out.tokens.push({ kind: 'assign', start: a.f.start, end: a.f.end, text: text.slice(a.f.start, a.f.end), label: 'Assegnato a ' + (a.p.id === opts.me ? 'me' : a.p.name), id: a.p.id });
    for (const l of labels) out.tokens.push({ kind: 'label', start: l.f.start, end: l.f.end, text: text.slice(l.f.start, l.f.end), label: 'Etichetta ' + l.name });
    out.tokens.sort((a, b) => a.start - b.start);

    // Titolo: il testo senza i pezzi riconosciuti, ripulito.
    let t = '';
    let i = 0;
    for (const k of out.tokens) { t += text.slice(i, k.start) + (opts.task ? '\u0003' : ' '); i = k.end; }
    t += text.slice(i);
    const literalsInTitle = [];
    t = t.replace(/\{[^]*?(?:\}|$)|(?<![^\s([{«"'])!(?:\s*\d)?\S*/g, (value) => '\u0001' + (literalsInTitle.push(value) - 1) + '\u0002');
    t = t.replace(/\s+/g, ' ').trim();
    if (out.tokens.length && opts.task) {
      // Di un task che c'è già si ripulisce solo dove è uscito un pezzo (\u0003): il resto l'ha scritto così chi lo ha creato.
      const testa = /^\s*\u0003/.test(t), coda = /\u0003\s*$/.test(t);
      t = t.replace(/[,;:]?(?:\s*\u0003)+\s*([,.;:?])/g, '$1').replace(/(?:\s*\u0003)+\s*/g, ' ').trim();
      // Una parola per volta, fino alla prima o all'ultima del titolo di prima: quelle c'erano già.
      const prima = fold(opts.titolo || '').trim().split(/\s+/), dopo = () => fold(t).split(' ');
      if (testa) while (dopo()[0] !== prima[0] && TITLE_HEAD.test(t)) t = t.replace(/^(?:[,;:\-–]\s*|\S+\s+)/, '');
      if (coda) while (dopo().pop() !== prima[prima.length - 1] && TITLE_TAIL.test(t)) t = t.replace(/(?:\s*[,;:\-–]|\s+[^\s,;:\-–]+)$/, '');
      t = t.trim();
      // «iPhone» ha già la sua maiuscola.
      if (testa && t && !/^[\p{L}\p{N}]+\p{Lu}/u.test(t)) t = t.charAt(0).toUpperCase() + t.slice(1);
    } else if (out.tokens.length) {
      t = t.replace(/\s+([,.;:?])/g, '$1').replace(/([,;:])(?=[,;:])/g, '');
      t = t.replace(TITLE_HEAD, '').replace(TITLE_TAIL, '').trim();
      if (t) t = t.charAt(0).toUpperCase() + t.slice(1);
    }
    // Solo istruzioni: sveglie e promemoria hanno un titolo, il resto resta vuoto (non si crea).
    if (!t && out.reminders.length) t = (out.remind === 'alarm' || out.remind === 'none' && out.reminders[0].type === 'alarm') ? 'Sveglia' : 'Promemoria';
    out.title = t.replace(/\u0001(\d+)\u0002/g, (_, n) => literalsInTitle[Number(n)]);
    return out;
  }

  // Il testo senza le parole che dicono l'ora: il giorno e la serie restano («ogni lunedì
  // sera» → «ogni lunedì», «ogni sera» → «ogni giorno»). opts come in parse.
  function dropTime(text, opts = {}) {
    for (let n = 0; n < 10; n++) {
      const { tokens } = parse(text, opts);
      const t = tokens.find((x) => x.kind === 'time' || x.kind === 'part') || tokens.find((x) => x.partLen || (x.kind === 'repeat' && /^ogni\s+(mattina|sera)$/i.test(x.text)));
      if (!t) break;
      text = text.slice(0, t.start) + (t.partLen ? t.text.slice(0, -t.partLen) : t.kind === 'repeat' ? 'ogni giorno' : '') + text.slice(t.end);
    }
    return text.replace(/\s{2,}/g, ' ').trimStart();
  }

  // Quante volte un pezzo compare in un titolo come parola intera («alle 10» non sta in «alle 10:30»).
  function volte(pezzo, titolo) {
    const p = fold(pezzo).trim(), t = fold(titolo);
    let n = 0;
    for (let i = t.indexOf(p); p && i >= 0; i = t.indexOf(p, i + p.length)) {
      const prima = t.slice(0, i), dopo = t.slice(i + p.length);
      if (!(/^[\p{L}\p{N}_]/u.test(p) && /(?:[\p{L}\p{N}_]|\d[:.,])$/u.test(prima)) && !/^(?:[\p{L}\p{N}_]|[:.,]\d)/u.test(dopo)) n++;
    }
    return n;
  }
  // Il titolo di un task che c'è già, mentre si modifica (ADR 0007): le parole che erano
  // nel titolo di partenza restano testo, tante volte quante c'erano, e contano solo
  // quelle nuove. Si guarda il testo di adesso: togliendone o cambiando un campo, una
  // parola di prima può diventare un pezzo che all'apertura non lo era.
  function parseEdit(text, titolo, opts = {}) {
    const ignore = [...(opts.ignore || [])], tenute = new Map();
    for (;;) {
      const r = parse(text, { ...opts, task: true, titolo, ignore });
      const vecchie = r.tokens.filter((t) => {
        const k = fold(t.text).trim(), n = tenute.get(k) || 0;
        if (n >= volte(t.text, titolo)) return false;
        tenute.set(k, n + 1);
        return true;
      });
      if (!vecchie.length) return r;
      ignore.push(...vecchie.map((t) => t.text));
    }
  }

  return { parse, parseEdit, dropTime, findPerson, OFFSET_LABEL, PARTE_ORA };
});
