// Selettore dell'ora di Raptor (#259, forma decisa in #236): una finestra con
// l'interruttore «Ora», l'orologio e l'inserimento da tastiera. Le ore sono
// stringhe locali HH:MM. face, pointed e readFields sono pure, senza DOM: le
// usano open e i test (Node).
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const picker = factory(node ? require('./model.js') : root.RaptorModel);
  if (node) module.exports = picker;
  else root.RaptorSelettoreOra = picker;
})(typeof self !== 'undefined' ? self : this, function (M) {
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

  const icon = (d) => '<svg class="i" viewBox="0 0 24 24" aria-hidden="true">' + d + '</svg>';
  const CLOCK = icon('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>');
  const KEYS = icon('<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 10h.01M10.3 10h.01M13.7 10h.01M17 10h.01M8 14h8"/>');

  // Apre il selettore sopra a tutto. time: HH:MM, o vuoto se l'ora non c'è.
  // onConfirm riceve l'ora scelta, o '' con l'interruttore spento; «Annulla»,
  // Indietro e il tocco fuori chiudono senza chiamarlo.
  function open({ time, onConfirm }) {
    const opener = document.activeElement;
    let on = !!time, part = 'h', typing = false, drawn = '';
    let [h, m] = (time || M.nowHm()).split(':').map(Number);
    const dlg = document.createElement('dialog');
    dlg.className = 'ora';
    dlg.setAttribute('aria-label', 'Ora');
    dlg.innerHTML = `<form novalidate>
      <button type="button" class="tglRow" data-o-on>${CLOCK}<span class="txt"><b>Ora</b></span><span class="switch" aria-hidden="true"></span></button>
      <div class="oraCorpo">
        <div class="oraCifre" data-o-clock><button type="button" data-o-part="h"></button><span aria-hidden="true">:</span><button type="button" data-o-part="m"></button></div>
        <div class="oraFaccia" role="group" data-o-clock><i class="oraLancetta"></i><div data-o-face></div></div>
        <div class="oraCifre" data-o-keys><label><input data-o-field="h" inputmode="numeric" maxlength="2" autocomplete="off"><small>Ore</small></label><span aria-hidden="true">:</span><label><input data-o-field="m" inputmode="numeric" maxlength="2" autocomplete="off"><small>Minuti</small></label></div>
        <p class="hint warn" role="alert" data-o-error hidden></p>
        <button type="button" class="iconBtn" data-o-mode></button>
      </div>
      <div class="btns"><button type="button" class="btn" data-o-cancel>Annulla</button><button type="submit" class="btn primary">Conferma</button></div>
    </form>`;
    const $ = (s) => dlg.querySelector(s);
    const dial = $('.oraFaccia'), field = (k) => $('[data-o-field="' + k + '"]');

    function paint() {
      const value = part === 'h' ? h : m;
      $('[data-o-on]').setAttribute('aria-pressed', on);
      $('.oraCorpo').hidden = !on;
      dlg.classList.toggle('tasti', on && typing);
      dlg.classList.toggle('conQuadrante', on && !typing);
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
      else if (b.hasAttribute('data-o-on')) { on = !on; fail(''); paint(); }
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
      const chosen = !on ? '' : typing ? readFields(field('h').value, field('m').value) : pad(h) + ':' + pad(m);
      if (chosen === null) {
        fail('Scrivi le ore da 0 a 23 e i minuti da 0 a 59.');
        // Anche se il fuoco è già lì: a campo pieno la cifra nuova non entrerebbe.
        const wrong = field(readFields(field('h').value, '0') ? 'm' : 'h');
        wrong.focus();
        return wrong.select();
      }
      dlg.close();
      onConfirm(chosen);
    });
    dlg.addEventListener('close', () => { dlg.remove(); opener?.focus(); });

    // In fondo alla pagina: Indietro chiude l'ultima finestra aperta, cioè questa.
    document.body.appendChild(dlg);
    paint();
    dlg.showModal();
  }

  return { open, face, pointed, readFields };
});
