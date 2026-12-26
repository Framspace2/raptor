// Selettore Data dei task e menu Ripeti condiviso con il dettaglio eventi.
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const picker = factory(node ? require('./model.js') : root.RaptorModel,
    node ? require('./ricorrenza.js') : root.RaptorRicorrenza,
    node ? require('./parse.js') : root.RaptorParse);
  if (node) module.exports = picker;
  else root.RaptorSelettoreData = picker;
})(typeof self !== 'undefined' ? self : this, function (M, R, P) {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad = (n) => String(n).padStart(2, '0');
  const label = (fields) => M.repeatLabel(fields.repeat, fields);
  const UNITS = [['day', 'Giorni'], ['week', 'Settimane'], ['weekday', 'Giorni feriali'], ['month', 'Mesi'], ['year', 'Anni']];
  const PRESETS = ['day', 'week', 'weekday', 'month', 'year'];

  function readDate(text, now = new Date()) {
    const today = M.ymd(now);
    const recurring = R.read(text, today);
    if (recurring) return recurring;
    const parsed = P.parse(text, { now });
    if (parsed.title || (!parsed.due_date && !parsed.duration) || !parsed.tokens.length || parsed.tokens.some((token) => !['date', 'time', 'part', 'duration', 'repeat'].includes(token.kind))) return null;
    const series = M.isRepeat(parsed.repeat) && { ...M.settleRepeat(parsed), date: parsed.due_date };
    return { date: parsed.due_date, ...series, time: parsed.due_time, ...(parsed.duration ? M.settleDuration(parsed) : {}) };
  }

  const option = (value, title, checked) => '<option value="' + esc(value) + '"' + (checked ? ' selected' : '') + '>' + esc(title) + '</option>';

  function customOf(fields) {
    const rule = M.readRule(fields.repeat);
    if (!rule) return { unit: 'day', n: 1, days: [], pattern: 'date', until: '', bounded: false, fromDone: false };
    const unit = M.isWeekdays(rule) ? 'weekday' : M.FREQ[rule.freq];
    return {
      unit, n: unit === 'weekday' ? M.stepOf(fields) : rule.n, days: rule.days.map((d) => d.d),
      pattern: 'current', initialUnit: unit, previous: rule.text,
      until: rule.until || '', bounded: !!rule.until, fromDone: fields.repeat_from === 'completion',
    };
  }

  function patternsOf(date, unit) {
    const d = M.parseYmd(date), day = d.getDate();
    const dow = M.DAY_IT[M.isoDow(d) - 1], suffix = unit === 'year' ? ' di ' + M.MONTH_IT[d.getMonth()] : '';
    const ordinal = Math.ceil(day / 7), sunday = d.getDay() === 0;
    const last = day + 7 > new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    return [['date', unit === 'year' ? day + ' ' + M.MONTH_IT[d.getMonth()] : day + 'º'],
      ...(ordinal <= 4 ? [['ordinal', ordinal + (sunday ? 'ª ' : 'º ') + dow + suffix]] : []),
      ...(last ? [['last-weekday', (sunday ? 'Ultima ' : 'Ultimo ') + dow + suffix]] : []),
      ...(unit === 'month' ? [['last-day', 'Ultimo giorno del mese']] : [])];
  }

  function mountRepeat(root, { getDate, getRepeat, onRepeat, event = false, disabled = false }) {
    let expanded = false, draft = null;
    const view = () => {
      const current = getRepeat(), date = getDate() || M.today();
      root.innerHTML = `<div class="dateRepeatBar"><button type="button" class="btn dateRepeatToggle" data-r-toggle aria-expanded="${expanded}" ${disabled ? 'disabled' : ''}><span>Ripeti</span><small>${esc(label(current))}</small></button>
        ${!disabled && M.isRepeat(current.repeat) ? '<button type="button" class="iconBtn" data-r-clear aria-label="Togli ricorrenza">×</button>' : ''}</div>`;
      if (!expanded) return;
      if (!draft) {
        root.insertAdjacentHTML('beforeend', `<div class="pickList dateRepeatMenu">${PRESETS.map((unit) => `<button type="button" class="btn" data-r-preset="${unit}">${esc(label(M.repeatChoice(date, { unit })))}</button>`).join('')}
          <button type="button" class="btn" data-r-custom>Personalizza</button></div>`);
        return;
      }
      const patterns = patternsOf(date, draft.unit);
      if (draft.previous && draft.initialUnit === draft.unit) patterns.unshift(['current', 'Giorno della serie attuale']);
      const pattern = patterns.some(([value]) => value === draft.pattern) ? draft.pattern : 'date';
      const weekdays = draft.days.length ? draft.days : [M.DAYS[M.isoDow(M.parseYmd(date)) - 1]];
      root.insertAdjacentHTML('beforeend', `<div class="setList dateRepeatCustom">
        ${event ? '' : `<label class="field"><span>Conta da</span><select class="inp" data-r-field="fromDone"><option value="false">Data prevista</option><option value="true" ${draft.fromDone ? 'selected' : ''}>Completamento</option></select></label>`}
        <div class="grid2"><label class="field"><span>Ogni</span><input class="inp" type="number" min="1" max="${M.MAX_STEP}" value="${draft.n}" data-r-field="n"></label>
          <label class="field"><span>Unità</span><select class="inp" data-r-field="unit">${UNITS.map(([id, name]) => option(id, name, id === draft.unit)).join('')}</select></label></div>
        ${!draft.fromDone && draft.unit === 'week' ? `<fieldset class="dateRepeatDays"><legend>Giorni</legend>${M.DAYS.map((day, i) => `<label class="chkRow"><input type="checkbox" data-r-day="${day}" ${weekdays.includes(day) ? 'checked' : ''} aria-label="${M.DAY_IT[i]}">${M.DAY_IT[i][0].toUpperCase()}</label>`).join('')}</fieldset>` : ''}
        ${!draft.fromDone && ['month', 'year'].includes(draft.unit) ? `<label class="field"><span>Il</span><select class="inp" data-r-field="pattern">${patterns.map(([id, name]) => option(id, name, id === pattern)).join('')}</select></label>` : ''}
        <label class="field"><span>Fine</span><select class="inp" data-r-field="bounded"><option value="false">Mai</option><option value="true" ${draft.bounded ? 'selected' : ''}>In data (inclusa)</option></select></label>
        ${draft.bounded ? `<label class="field"><span>Ultima data</span><input class="inp" type="date" min="${esc(date)}" value="${esc(draft.until)}" data-r-field="until"></label>` : ''}
        <p class="hint warn" data-r-error role="status" hidden></p>
        <div class="btns"><button type="button" class="btn" data-r-back>Indietro</button><button type="button" class="btn primary" data-r-apply>Applica</button></div>
      </div>`);
    };

    function save(fields) {
      onRepeat(fields);
      expanded = false;
      draft = null;
      view();
      root.querySelector('[data-r-toggle]').focus();
    }

    root.onclick = (e) => {
      const button = e.target.closest('button');
      if (!button || disabled) return;
      if (button.hasAttribute('data-r-toggle')) {
        expanded = !expanded; draft = null; view();
        root.querySelector('[data-r-toggle]').focus();
      } else if (button.hasAttribute('data-r-clear')) {
        save(M.settleRepeat({ repeat: 'none' }));
      } else if (button.dataset.rPreset) {
        save(M.repeatChoice(getDate() || M.today(), { unit: button.dataset.rPreset }));
      } else if (button.hasAttribute('data-r-custom')) {
        draft = customOf(getRepeat()); view();
        root.querySelector('[data-r-field]').focus();
      } else if (button.hasAttribute('data-r-back')) {
        draft = null; view();
        root.querySelector('[data-r-custom]').focus();
      } else if (button.hasAttribute('data-r-apply')) {
        const input = (k) => root.querySelector('[data-r-field="' + k + '"]');
        const days = [...root.querySelectorAll('[data-r-day]:checked')].map((el) => el.dataset.rDay);
        const date = getDate() || M.today(), until = input('until')?.value || '';
        const fields = (!draft.bounded || until >= date) && M.repeatChoice(date, {
          unit: draft.unit, n: Number(input('n').value), fromDone: !event && draft.fromDone,
          days, pattern: input('pattern')?.value, until, previous: draft.previous,
        });
        if (fields && (draft.unit !== 'week' || draft.fromDone || days.length)) save(fields);
        else {
          const err = root.querySelector('[data-r-error]');
          err.hidden = false;
          err.textContent = 'Scegli un intervallo valido, almeno un giorno per la settimana e una fine che includa una ricorrenza.';
        }
      }
    };
    root.onchange = (e) => {
      if (!draft) return;
      const key = e.target.dataset.rField;
      if (key === 'unit' || key === 'fromDone' || key === 'bounded') {
        draft.n = Number(root.querySelector('[data-r-field="n"]').value) || 1;
        draft[key] = key === 'unit' ? e.target.value : e.target.value === 'true';
        view();
        root.querySelector('[data-r-field="' + key + '"]').focus();
      } else if (key) draft[key] = key === 'n' ? Number(e.target.value) : e.target.value;
      else if (e.target.dataset.rDay) draft.days = [...root.querySelectorAll('[data-r-day]:checked')].map((el) => el.dataset.rDay);
    };
    view();
    return view;
  }

  function mountDate(root, { getDate, setDate, getTime, setTime, getRepeat, onRepeat, getDuration, setDuration, close, quickDates, dateLabel, pickTime }) {
    const currentDuration = getDuration?.() || {};
    const bounded = currentDuration.duration_unit === 'minute' && currentDuration.duration <= M.MAX_QUICK_DURATION;
    let month = (getDate() || M.today()).slice(0, 7);
    const task = !!getRepeat;
    root.innerHTML = `${task ? '<div class="dateText"><label class="field"><span>Data o ricorrenza</span><input class="inp" data-date-text maxlength="200" placeholder="Es. venerdì, ogni 2 venerdì"></label><button type="button" class="btn" data-date-apply>Applica</button><p class="hint warn" data-date-error role="status" hidden></p></div>' : ''}
      <div class="pickList">${quickDates.map(({ label, sub }, i) => `<button type="button" class="btn" data-date-quick="${i}"><span>${esc(label)}</span><small>${esc(sub)}</small></button>`).join('')}</div>
      <div class="dateCalendar" data-date-calendar></div>
      ${setDuration ? `<label class="field"><span>Durata (minuti)</span><input class="inp" type="number" min="1" max="${M.MAX_QUICK_DURATION}" step="1" data-date-duration value="${bounded ? currentDuration.duration : ''}" placeholder="${esc(M.durationLabel(currentDuration))}"></label>
      <button type="button" class="btn" data-duration-clear${currentDuration.duration ? '' : ' hidden'}>Togli durata</button>` : ''}
      ${task ? `${pickTime ? `<div class="dateRepeatBar"><button type="button" class="btn dateRepeatToggle" data-time-pick aria-haspopup="dialog"><span>Ora</span><small data-time-value></small></button><button type="button" class="iconBtn" data-time-clear aria-label="Togli l'ora">×</button></div>`
        : `<label class="field"><span>Ora</span><input class="inp" type="time" data-date-time value="${esc(getTime())}"></label>`}<div class="dateRepeat" data-date-repeat></div>` : ''}`;

    const drawCalendar = () => {
      const [y, m] = month.split('-').map(Number);
      let cells = '<span></span>'.repeat(M.isoDow(new Date(y, m - 1, 1)) - 1);
      for (let day = 1, n = new Date(y, m, 0).getDate(); day <= n; day++) {
        const d = month + '-' + pad(day);
        cells += `<button type="button" data-date-day="${d}" class="${d === M.today() ? 'oggi' : ''}" aria-pressed="${d === getDate()}" aria-label="${esc(dateLabel(d))}">${day}</button>`;
      }
      root.querySelector('[data-date-calendar]').innerHTML = `<div class="dateMonth"><button type="button" class="iconBtn" data-date-month="-1" aria-label="Mese precedente">‹</button><b>${M.MONTH_IT[m - 1]} ${y}</b><button type="button" class="iconBtn" data-date-month="1" aria-label="Mese successivo">›</button></div>
        <div class="dateDays" aria-hidden="true">${M.DAY_IT.map((d) => '<span>' + d.slice(0, 3) + '</span>').join('')}</div><div class="dateDays">${cells}</div>`;
    };

    const chooseTime = (value) => {
      if (!getDate() && value) { setDate(M.today()); month = getDate().slice(0, 7); drawCalendar(); }
      setTime(value);
    };
    // La riga che apre il selettore dell'ora: ripete l'ora scelta e la toglie con la ×.
    const drawTime = () => {
      root.querySelector('[data-time-value]').textContent = getTime() || 'Nessuna';
      root.querySelector('[data-time-clear]').hidden = !getTime();
    };

    const applyText = () => {
      const input = root.querySelector('[data-date-text]');
      const chosen = readDate(input.value);
      if (!chosen) {
        const error = root.querySelector('[data-date-error]');
        error.hidden = false;
        error.textContent = 'Non ho riconosciuto una data o una ricorrenza.';
        input.focus();
        return;
      }
      if (chosen.repeat) {
        onRepeat(chosen);
        drawRepeat();
      } else if (chosen.date) setDate(chosen.date);
      if (chosen.time) setTime(chosen.time);
      if (chosen.duration) setDuration?.(M.settleDuration(chosen));
      close();
    };

    root.onclick = (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      if (btn.dataset.dateQuick !== undefined) { quickDates[Number(btn.dataset.dateQuick)].run(); close(); }
      else if (btn.dataset.dateDay) { setDate(btn.dataset.dateDay); close(); }
      else if (btn.dataset.dateMonth) {
        const [y, m] = month.split('-').map(Number);
        month = M.ymd(new Date(y, m - 1 + Number(btn.dataset.dateMonth), 1)).slice(0, 7);
        drawCalendar();
        root.querySelector('[data-date-month="' + btn.dataset.dateMonth + '"]').focus();
      } else if (btn.hasAttribute('data-date-apply')) applyText();
      else if (btn.hasAttribute('data-time-pick')) {
        pickTime({ time: getTime(), onConfirm: (value) => { if (value !== getTime()) { chooseTime(value); drawTime(); } } });
      } else if (btn.hasAttribute('data-time-clear')) {
        chooseTime('');
        drawTime();
        root.querySelector('[data-time-pick]').focus();
      } else if (btn.hasAttribute('data-duration-clear')) {
        const input = root.querySelector('[data-date-duration]');
        input.value = '';
        input.placeholder = '';
        btn.hidden = true;
        setDuration(M.settleDuration({}));
      }
    };
    root.onchange = (e) => {
      if (e.target.hasAttribute('data-date-duration')) {
        const input = e.target;
        if (input.validity.badInput || (input.value && !input.checkValidity())) { input.reportValidity(); return; }
        input.placeholder = '';
        const fields = M.settleDuration({ duration: input.valueAsNumber, duration_unit: 'minute' });
        setDuration(fields);
        root.querySelector('[data-duration-clear]').hidden = !fields.duration;
        return;
      }
      if (e.target.hasAttribute('data-date-time')) chooseTime(e.target.value);
    };
    root.onkeydown = (e) => {
      if (e.key === 'Enter' && e.target.hasAttribute('data-date-text')) { e.preventDefault(); applyText(); }
    };
    const drawRepeat = task && mountRepeat(root.querySelector('[data-date-repeat]'), { getDate, getRepeat, onRepeat: (fields) => {
      onRepeat(fields);
      if (fields.date) { month = fields.date.slice(0, 7); drawCalendar(); }
    } });
    drawCalendar();
    if (task && pickTime) drawTime();
  }

  return { mountDate, mountRepeat, readDate };
});
