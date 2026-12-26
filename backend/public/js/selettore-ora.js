// Selettore dell'ora di Raptor (#259, forma decisa in #236): una finestra con
// l'interruttore «Ora», l'orologio e l'inserimento da tastiera. Le ore sono
// stringhe locali HH:MM. Nei Task c'è anche la durata (#260), scelta con due rulli.
// Con il mouse (#261) un riquadro con i campi «Ora» e «Durata», da scrivere o da
// scegliere in un elenco. Le funzioni prima di icon sono pure, senza DOM: le usano
// le finestre e i test (Node).
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const picker = factory(node ? require('./model.js') : root.RaptorModel, node ? require('./calendario.js') : root.RaptorCalendario);
  if (node) module.exports = picker;
  else root.RaptorSelettoreOra = picker;
})(typeof self !== 'undefined' ? self : this, function (M, RC) {
  const pad = (n) => String(n).padStart(2, '0');
  // Distanze dal centro come parte del raggio: numeri fuori, numeri dentro, e il confine a metà.
  const OUTER = 0.79, INNER = 0.53, EDGE = (OUTER + INNER) / 2, CENTER = 0.15;
  // Sotto questi pixel il dito sta toccando, non trascinando.
  const DRAG = 6;

  const isInner = (part, value) => part === 'h' && value > 11;
  const angleOf = (part, value) => (part === 'h' ? value % 12 * 30 : value * 6);

  // I numeri del quadrante ('h' ore, 'm' minuti), con x e y in percentuale del lato.
  function face(part) {
    return Array.from({ length: part === 'h' ? 24 : 12 }, (_, i) => {
      const value = part === 'h' ? i : i * 5, inner = isInner(part, value);
      const a = angleOf(part, value) * Math.PI / 180, r = 50 * (inner ? INNER : OUTER);
      return { value, inner, x: 50 + Math.sin(a) * r, y: 50 - Math.cos(a) * r };
    });
  }

  // Il valore indicato da un punto a dx, dy dal centro; null al centro.
  // step: 5 per un tocco sui minuti, che va al segno più vicino.
  function pointed(part, dx, dy, radius, step = 1) {
    const distance = Math.hypot(dx, dy) / radius;
    if (distance < CENTER) return null;
    const angle = Math.atan2(dx, -dy) * 180 / Math.PI + 360;
    if (part === 'h') return Math.round(angle / 30) % 12 + (distance < EDGE ? 12 : 0);
    return Math.round(angle / (6 * step)) * step % 60;
  }

  function readFields(h, m) {
    const ok = /^\d{1,2}$/.test(h) && /^\d{1,2}$/.test(m) && Number(h) < 24 && Number(m) < 60;
    return ok ? pad(h) + ':' + pad(m) : null;
  }

  // La durata fra Inizio e Fine; uguali, nessuna durata.
  const between = (start, end) => M.settleDuration({ duration: M.minutesBetween(RC.minutes(start), RC.minutes(end)), duration_unit: 'minute' });

  // Gli orari proposti per un testo, il primo è quello che vale; now: HH:MM di adesso.
  // Senza testo: ogni 15 minuti dal prossimo quarto d'ora, per 24 ore.
  function timeChoices(text, now) {
    const s = text.trim().toLowerCase();
    if (!s) {
      const next = Math.floor(RC.minutes(now) / 15) + 1;
      return Array.from({ length: 96 }, (_, i) => RC.timeAt((next + i) % 96 * 15));
    }
    const read = /^(\d{1,2}?)(?:[:.,]?(\d{2})|[:.,](\d?))?(?:\s*([ap])\.?m?\.?)?$/.exec(s);
    if (!read) return [];
    let h = Number(read[1]);
    if (read[4] === 'p' && h < 12) h += 12;
    if (read[4] === 'a' && h === 12) h = 0;
    // 25:00 diventa 05:00 (#236): di un'ora che non c'è resta l'ultima cifra.
    if (h > 23) h %= 10;
    if (read[2]) return Number(read[2]) < 60 ? [pad(h) + ':' + read[2]] : [];
    return ['00', '15', '30', '45'].filter((m) => m.startsWith(read[3] || '')).map((m) => pad(h) + ':' + m);
  }

  // Le durate dell'elenco in minuti, 0 per nessuna, e come si leggono nel campo.
  const LENGTHS = [0, 15, 30, 45, ...Array.from({ length: 46 }, (_, i) => 60 + i * 30)];
  function lengthLabel(minutes) {
    const h = Math.floor(minutes / 60), m = minutes % 60;
    if (!h) return m ? m + ' min' : 'Nessuna';
    return m ? h + ' h ' + m + ' min' : h + (h === 1 ? ' ora' : ' ore');
  }
  // Le durate proposte per un testo, come timeChoices. Un numero da solo sono minuti.
  function lengthChoices(text) {
    const s = text.trim().toLowerCase();
    const read = /^(?:(\d{1,2})\s*(?:h|or[ae]|:)\s*(?:e\s*)?)?(?:(\d{1,4})\s*(?:m|min|minut[oi])?)?$/.exec(s);
    const minutes = read ? Number(read[1] || 0) * 60 + Number(read[2] || 0) : 0;
    const valid = minutes > 0 && minutes <= M.MAX_QUICK_DURATION && !(read[1] && Number(read[2]) > 59);
    return [...(valid ? [minutes] : []), ...LENGTHS.filter((n) => !(valid && n === minutes) && lengthLabel(n).toLowerCase().startsWith(s))];
  }

  // Uscendo da un campo vale la prima proposta; un testo che non si legge lascia il valore di prima.
  const settleText = (text, choices, before) => (text.trim() && choices.length ? choices[0] : before);

  const icon = (d) => '<svg class="i" viewBox="0 0 24 24" aria-hidden="true">' + d + '</svg>';
  const CLOCK = icon('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>');
  const KEYS = icon('<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 10h.01M10.3 10h.01M13.7 10h.01M17 10h.01M8 14h8"/>');

  const GLASS = icon('<path d="M7 3.5h10M7 20.5h10M8 3.5c0 5 8 5.5 8 8.5s-8 3.5-8 8.5M16 3.5c0 5-8 5.5-8 8.5s8 3.5 8 8.5"/>');
  const toggle = (key, svg, name) => `<button type="button" class="tglRow" data-o-${key}>${svg}<span class="txt"><b>${name}</b><small></small></span><span class="switch" aria-hidden="true"></span></button>`;

  // La finestra del selettore, con «Annulla» e il pulsante che applica. In fondo alla pagina:
  // Indietro chiude l'ultima finestra aperta, cioè questa.
  function frame(name, body, { extra = '', apply = 'Conferma' } = {}) {
    const opener = document.activeElement, dlg = document.createElement('dialog');
    dlg.className = 'ora';
    dlg.setAttribute('aria-label', name);
    dlg.innerHTML = `<form novalidate>${body}
      <div class="btns">${extra}<button type="button" class="btn" data-o-cancel>Annulla</button><button type="submit" class="btn primary">${apply}</button></div>
    </form>`;
    dlg.addEventListener('close', () => { dlg.remove(); opener?.focus(); });
    document.body.appendChild(dlg);
    dlg.showModal();
    return dlg;
  }

  // I due rulli della durata in root, già visibile. onChange riceve i minuti in tutto.
  // Il dito scorre la lista; tastiera e TalkBack usano il cursore nascosto di ogni rullo.
  function mountWheels(root, minutes, onChange) {
    const wheel = (part, name, n) => `<div class="oraRullo"><small aria-hidden="true">${name}</small><input type="range" class="sr" min="0" max="${n - 1}" data-o-wheel="${part}" aria-label="${name}">
      <div class="oraLista" tabindex="-1" aria-hidden="true">${Array.from({ length: n }, (_, i) => `<span>${i}</span>`).join('')}</div></div>`;
    root.innerHTML = wheel('h', 'Ore', 24) + wheel('m', 'Minuti', 60);
    const value = { h: Math.floor(minutes / 60), m: minutes % 60 };
    for (const range of root.querySelectorAll('[data-o-wheel]')) {
      const part = range.dataset.oWheel, list = range.nextElementSibling, last = Number(range.max);
      const mark = () => {
        const n = value[part];
        range.value = n;
        range.setAttribute('aria-valuetext', n + (part === 'h' ? (n === 1 ? ' ora' : ' ore') : n === 1 ? ' minuto' : ' minuti'));
        list.querySelector('.scelto')?.classList.remove('scelto');
        list.children[n].classList.add('scelto');
      };
      const room = () => list.scrollHeight - list.clientHeight;
      const roll = (n) => { list.scrollTop = room() * n / last; };
      // Fermo il dito e finito lo slancio, la lista si assesta sul valore. Non con scroll-snap:
      // la WebView di Android 11, arrivata in cima a un rullo, muoverebbe quello al posto dell'altro.
      let held = false, idle = 0;
      const settle = () => {
        clearTimeout(idle);
        idle = setTimeout(() => {
          const top = room() * value[part] / last;
          if (!held && Math.abs(list.scrollTop - top) > 1) list.scrollTo({ top, behavior: 'smooth' });
        }, 120);
      };
      list.addEventListener('touchstart', () => { held = true; }, { passive: true });
      for (const end of ['touchend', 'touchcancel']) list.addEventListener(end, () => { held = false; settle(); });
      list.addEventListener('scroll', () => {
        settle();
        const n = room() > 0 ? Math.max(0, Math.min(last, Math.round(list.scrollTop / room() * last))) : value[part];
        if (n === value[part]) return;
        value[part] = n;
        mark();
        onChange(value.h * 60 + value.m);
      });
      list.addEventListener('click', (e) => { if (e.target !== list) roll(Number(e.target.textContent)); });
      range.addEventListener('input', () => roll(Number(range.value)));
      mark();
      roll(value[part]);
    }
  }

  // I rulli in una finestra propria, sopra l'orologio.
  function openDuration({ minutes, onConfirm }) {
    const dlg = frame('Durata', '<h2>Durata</h2><div class="oraRulli"></div>');
    mountWheels(dlg.querySelector('.oraRulli'), minutes, (n) => {
      minutes = n;
      dlg.querySelector('[type="submit"]').disabled = !n;
    });
    dlg.addEventListener('click', (e) => { if (e.target === dlg || e.target.closest('[data-o-cancel]')) dlg.close(); });
    dlg.querySelector('form').addEventListener('submit', (e) => {
      e.preventDefault();
      dlg.close();
      onConfirm(minutes);
    });
  }

  // Apre il selettore sopra a tutto. time: HH:MM, o vuoto se l'ora non c'è.
  // duration: la coppia { duration, duration_unit } del task; senza, la durata non c'è.
  // edge: «Inizio» o «Fine», per scegliere solo quell'orario, senza interruttori.
  // required: l'ora è obbligatoria (Sveglie), quindi non c'è l'interruttore.
  // onConfirm riceve l'ora scelta, o '' con l'interruttore spento, e la durata;
  // «Annulla», Indietro e il tocco fuori chiudono senza chiamarlo.
  function open({ time, duration, required, edge = required ? 'Ora' : '', onConfirm }) {
    let on = !!time, part = 'h', typing = false, drawn = '';
    let [h, m] = (time || M.nowHm()).split(':').map(Number);
    // null: niente durata. A 0 minuti (solo dai rulli) non si conferma.
    let length = duration?.duration ? M.settleDuration(duration) : null;
    const dlg = frame(edge || 'Ora', `${edge ? `<h2>${edge}</h2>` : toggle('on', CLOCK, 'Ora')}
      <div class="oraCorpo">
        <div class="oraCifre" data-o-clock><button type="button" data-o-part="h"></button><span aria-hidden="true">:</span><button type="button" data-o-part="m"></button></div>
        <div class="oraFaccia" role="group" data-o-clock><i class="oraLancetta"></i><div data-o-face></div></div>
        <div class="oraCifre" data-o-keys><label><input data-o-field="h" inputmode="numeric" maxlength="2" autocomplete="off"><small>Ore</small></label><span aria-hidden="true">:</span><label><input data-o-field="m" inputmode="numeric" maxlength="2" autocomplete="off"><small>Minuti</small></label></div>
        <p class="hint warn" role="alert" data-o-error hidden></p>
      </div>
      ${duration ? `<div class="oraEstremi"><button type="button" class="btn dateRepeatToggle" data-o-edge="Inizio" aria-haspopup="dialog"><span>Inizio</span><b></b></button><button type="button" class="btn dateRepeatToggle" data-o-edge="Fine" aria-haspopup="dialog"><span>Fine</span><b></b></button></div>
      ${toggle('length', GLASS, 'Durata')}<div class="oraRulli"></div>` : ''}`, { extra: '<button type="button" class="iconBtn" data-o-mode></button>' });
    const $ = (s) => dlg.querySelector(s);
    const dial = $('.oraFaccia'), field = (k) => $('[data-o-field="' + k + '"]');

    function paint() {
      const value = part === 'h' ? h : m;
      const clock = on && !length;
      $('[data-o-on]')?.setAttribute('aria-pressed', on);
      $('.oraCorpo').hidden = $('[data-o-mode]').hidden = !clock;
      dlg.classList.toggle('tasti', clock && typing);
      dlg.classList.toggle('conQuadrante', clock && !typing);
      if (duration) paintLength();
      for (const el of dlg.querySelectorAll('[data-o-clock]')) el.hidden = typing;
      $('[data-o-keys]').hidden = !typing;
      $('[data-o-mode]').innerHTML = typing ? CLOCK : KEYS;
      $('[data-o-mode]').setAttribute('aria-label', typing ? 'Usa l\'orologio' : 'Usa la tastiera');
      for (const [k, n, name] of [['h', h, 'Ore'], ['m', m, 'Minuti']]) {
        const digits = $('[data-o-part="' + k + '"]');
        digits.textContent = pad(n);
        digits.setAttribute('aria-label', name + ' ' + n);
        digits.setAttribute('aria-pressed', k === part);
      }
      if (drawn !== part) {
        drawn = part;
        dial.setAttribute('aria-label', part === 'h' ? 'Ore' : 'Minuti');
        $('[data-o-face]').innerHTML = face(part).map((n) => `<button type="button" data-o-value="${n.value}" class="${n.inner ? 'dentro' : ''}" style="left:${n.x}%;top:${n.y}%" aria-label="${part === 'h' ? 'Ore ' + n.value : n.value + ' minuti'}">${n.value}</button>`).join('');
      }
      for (const el of dlg.querySelectorAll('[data-o-value]')) el.setAttribute('aria-pressed', Number(el.dataset.oValue) === value);
      dial.style.setProperty('--angolo', angleOf(part, value) + 'deg');
      dial.style.setProperty('--braccio', 50 * (isInner(part, value) ? INNER : OUTER) + '%');
      dial.classList.toggle('tra', part === 'm' && value % 5 > 0);
    }
    // Con un'ora: Inizio e Fine al posto dell'orologio. Senza: i rulli. Una durata lunga resta un testo.
    function paintLength() {
      const long = !!length && M.longDuration(length), rolling = !on && !!length && !long, wheels = $('.oraRulli');
      $('[data-o-length]').setAttribute('aria-pressed', !!length);
      $('[data-o-length] small').textContent = length && !rolling ? M.durationLabel(length) : '';
      $('.oraEstremi').hidden = !on || !length;
      $('[data-o-edge="Inizio"] b').textContent = now();
      $('[data-o-edge="Fine"]').hidden = long;
      if (on && length && !long) {
        const end = M.endOf(now(), length.duration);
        $('[data-o-edge="Fine"] b').textContent = end.time + (end.days ? ' +1 g' : '');
      }
      wheels.hidden = !rolling;
      if (!rolling) wheels.innerHTML = '';
      else if (!wheels.firstChild) mountWheels(wheels, length.duration, (n) => { length = { duration: n, duration_unit: 'minute' }; paintLength(); });
      $('[type="submit"]').disabled = rolling && !length.duration;
    }
    const now = () => pad(h) + ':' + pad(m);
    // L'ora dell'orologio o dei campi; null, con l'errore in vista, se nei campi non è un'ora.
    function read() {
      const chosen = typing ? readFields(field('h').value, field('m').value) : now();
      if (chosen === null) {
        fail('Scrivi le ore da 0 a 23 e i minuti da 0 a 59.');
        // Anche se il fuoco è già lì: a campo pieno la cifra nuova non entrerebbe.
        const wrong = field(readFields(field('h').value, '0') ? 'm' : 'h');
        wrong.focus();
        wrong.select();
      }
      return chosen;
    }
    function toggleLength() {
      if (length) length = null;
      else if (!on) length = { duration: 60, duration_unit: 'minute' };
      else if (read()) {
        openDuration({ minutes: 60, onConfirm: (n) => { length = { duration: n, duration_unit: 'minute' }; typing = false; paint(); } });
      }
      paint();
    }
    // Cambiare Inizio tiene la durata; cambiare Fine la ricalcola.
    function pickEdge(edge) {
      open({ edge, time: edge === 'Inizio' ? now() : M.endOf(now(), length.duration).time, onConfirm: (chosen) => {
        if (edge === 'Inizio') [h, m] = chosen.split(':').map(Number);
        else {
          length = between(now(), chosen);
          if (!length.duration) length = null;
        }
        paint();
        // Senza durata la Fine non c'è più: il fuoco resta nella finestra.
        if (!length) $('[data-o-length]').focus();
      } });
    }
    const setValue = (value) => { if (part === 'h') h = value; else m = value; };
    // I numeri delle ore spariscono: il fuoco passa ai minuti in cifre, che TalkBack legge.
    const toMinutes = () => { part = 'm'; $('[data-o-part="m"]').focus(); };
    const fail = (text) => { const p = $('[data-o-error]'); p.hidden = !text; p.textContent = text; };

    // Dito o mouse sul quadrante: segue il punto, e al rilascio dalle ore passa ai minuti.
    let touch = null, released = -1e9;
    const follow = (e) => {
      const r = dial.getBoundingClientRect();
      const value = pointed(part, e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2, r.width / 2, touch.drag ? 1 : 5);
      if (value === null) return;
      touch.chosen = true;
      setValue(value);
      paint();
    };
    // Senza i gesti del browser: dopo un trascinamento veloce il tocco seguente andrebbe perso.
    dial.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
    dial.addEventListener('pointerdown', (e) => {
      if (touch || e.button) return;
      touch = { id: e.pointerId, x: e.clientX, y: e.clientY, before: [h, m], drag: false, chosen: false };
      dial.setPointerCapture(e.pointerId);
      follow(e);
    });
    dial.addEventListener('pointermove', (e) => {
      if (touch?.id !== e.pointerId) return;
      if (!touch.drag && Math.hypot(e.clientX - touch.x, e.clientY - touch.y) < DRAG) return;
      touch.drag = true;
      follow(e);
    });
    dial.addEventListener('pointerup', (e) => {
      if (touch?.id !== e.pointerId) return;
      if (touch.drag) follow(e);
      if (touch.chosen && part === 'h') toMinutes();
      touch = null;
      released = e.timeStamp;
      paint();
    });
    dial.addEventListener('pointercancel', (e) => {
      if (touch?.id !== e.pointerId) return;
      [h, m] = touch.before;
      touch = null;
      paint();
    });

    dlg.addEventListener('click', (e) => {
      // Il clic che segue un gesto sul quadrante è già stato contato.
      if (e.timeStamp - released < 300 && !e.target.closest('button:not([data-o-value])')) return;
      if (e.target === dlg) return dlg.close();
      const b = e.target.closest('button');
      if (!b) return;
      if (b.hasAttribute('data-o-cancel')) dlg.close();
      else if (b.hasAttribute('data-o-on')) {
        on = !on;
        // I campi nascosti non contano più: l'ora è quella che si vede.
        typing = false;
        if (length && !length.duration) length = null;
        fail('');
        paint();
      } else if (b.hasAttribute('data-o-length')) toggleLength();
      else if (b.dataset.oEdge) pickEdge(b.dataset.oEdge);
      else if (b.dataset.oPart) { part = b.dataset.oPart; paint(); }
      else if (b.dataset.oValue) {
        // Da TalkBack o dalla tastiera, senza un gesto sul quadrante.
        setValue(Number(b.dataset.oValue));
        if (part === 'h') toMinutes();
        paint();
      } else if (b.hasAttribute('data-o-mode')) {
        typing = !typing;
        fail('');
        field('h').value = pad(h);
        field('m').value = pad(m);
        paint();
        if (typing) field(part).focus();
      }
    });
    dlg.addEventListener('focusin', (e) => {
      if (!e.target.dataset.oField) return;
      part = e.target.dataset.oField;
      e.target.select();
    });
    dlg.addEventListener('input', (e) => {
      e.target.value = e.target.value.replace(/\D/g, '');
      fail('');
      const typed = readFields(field('h').value, field('m').value);
      if (typed) [h, m] = typed.split(':').map(Number);
      if (e.target === field('h') && /^([01]\d|2[0-3])$/.test(e.target.value)) field('m').focus();
    });
    $('form').addEventListener('submit', (e) => {
      e.preventDefault();
      const chosen = on ? read() : '';
      if (chosen === null) return;
      dlg.close();
      onConfirm(chosen, M.settleDuration(length || {}));
    });
    paint();
  }

  // Un campo di testo con il suo elenco (combobox). choices(testo) dà le proposte, label
  // come si scrive un valore. Restituisce la funzione che chiude l'elenco e dà il valore scelto.
  function mountCombo(input, { value, choices, label }) {
    const list = input.nextElementSibling;
    let items = [], at = -1;
    const mark = (i) => {
      list.children[at]?.setAttribute('aria-selected', 'false');
      at = i;
      const row = list.children[at];
      if (!row) return input.removeAttribute('aria-activedescendant');
      row.setAttribute('aria-selected', 'true');
      input.setAttribute('aria-activedescendant', row.id);
      row.scrollIntoView({ block: 'nearest' });
    };
    const show = (next) => {
      items = next;
      list.innerHTML = items.map((x, i) => `<li role="option" id="${list.id}-${i}" aria-selected="false">${label(x)}</li>`).join('');
      list.hidden = !items.length;
      input.setAttribute('aria-expanded', !list.hidden);
      list.style.maxHeight = Math.max(88, Math.min(220, innerHeight - input.getBoundingClientRect().bottom - 12)) + 'px';
      mark(-1);
    };
    // Le proposte per quello che è scritto: con il valore di adesso tutto l'elenco, fermo su di lui.
    const reopen = () => {
      const typed = input.value !== label(value) && input.value.trim();
      show(choices(typed || ''));
      mark(typed && items.length ? 0 : items.findIndex((x) => label(x) === label(value)));
    };
    const settle = () => {
      if (at >= 0) value = items[at];
      else if (input.value !== label(value)) value = settleText(input.value, choices(input.value), value);
      input.value = label(value);
      show([]);
      return value;
    };
    input.value = label(value);
    input.addEventListener('click', () => { if (list.hidden) { reopen(); input.select(); } });
    input.addEventListener('focus', () => input.select());
    input.addEventListener('blur', settle);
    input.addEventListener('input', () => { show(choices(input.value)); if (input.value.trim() && items.length) mark(0); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (list.hidden) { reopen(); if (at < 0) mark(0); }
        else mark(e.key === 'ArrowDown' ? (at + 1) % items.length : (at < 1 ? items.length : at) - 1);
      } else if (e.key === 'Enter' && at >= 0) {
        e.preventDefault();
        settle();
        input.select();
      } else if (e.key === 'Escape' && !list.hidden) {
        // Il primo Esc chiude l'elenco, il secondo il riquadro.
        e.preventDefault();
        e.stopPropagation();
        show([]);
      }
    });
    // Il fuoco resta nel campo, anche trascinando la barra di scorrimento.
    list.addEventListener('mousedown', (e) => e.preventDefault());
    list.addEventListener('click', (e) => {
      const i = [...list.children].indexOf(e.target);
      if (i < 0) return;
      mark(i);
      settle();
    });
    return settle;
  }

  // Il selettore con il mouse: gli stessi parametri e lo stesso onConfirm di open.
  function openFields({ time, duration, onConfirm }) {
    const combo = (key, name, hint) => `<div class="field oraCampo"><label class="lbl" for="ora-${key}">${name}</label>
      <input class="inp" id="ora-${key}" role="combobox" aria-expanded="false" aria-controls="ora-${key}-elenco" aria-autocomplete="list" autocomplete="off" spellcheck="false" maxlength="20" placeholder="${hint}">
      <ul class="oraElenco" id="ora-${key}-elenco" role="listbox" aria-label="${name}" hidden></ul></div>`;
    const dlg = frame('Ora', combo('ora', 'Ora', 'Es. 9 o 13:07') + (duration ? combo('durata', 'Durata', '') : ''), { apply: 'Salva' });
    dlg.classList.add('campi');
    const minutes = (n) => M.settleDuration({ duration: n, duration_unit: 'minute' });
    const readTime = mountCombo(dlg.querySelector('#ora-ora'), { value: time || '', choices: (text) => timeChoices(text, M.nowHm()), label: (v) => v });
    const readLength = duration ? mountCombo(dlg.querySelector('#ora-durata'), {
      value: M.settleDuration(duration), choices: (text) => lengthChoices(text).map(minutes),
      label: (v) => (v.duration_unit === 'day' ? M.durationLabel(v) : lengthLabel(v.duration || 0)),
    }) : () => minutes(0);
    dlg.querySelector('#ora-ora').select();
    // Selezionando un testo il mouse può finire fuori: chiude solo un clic nato fuori.
    let pressed = null;
    dlg.addEventListener('mousedown', (e) => { pressed = e.target; });
    dlg.addEventListener('click', (e) => { if ((e.target === dlg && pressed === dlg) || e.target.closest('[data-o-cancel]')) dlg.close(); });
    dlg.querySelector('form').addEventListener('submit', (e) => {
      e.preventDefault();
      const chosen = readTime(), length = readLength();
      dlg.close();
      onConfirm(chosen, length);
    });
  }

  return { open, openFields, face, pointed, readFields, between, timeChoices, lengthChoices, lengthLabel, settleText };
});
