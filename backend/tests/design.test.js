// Regole del design system (Auror) che si possono controllare nel CSS.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const pub = path.join(__dirname, '..', 'public');
const files = [...fs.readdirSync(path.join(pub, 'css')).map((f) => path.join(pub, 'css', f)), ...fs.readdirSync(pub).filter((f) => f.endsWith('.html')).map((f) => path.join(pub, f)), path.join(pub, 'js', 'app.js')];
// Eccezioni motivate: non sono strisce su un riquadro.
const ALLOWED = [
  /^\.gNow\{/, // Gantt: la linea verticale di «adesso» attraversa il grafico, non borda una card
];

test('REGOLA AUROR: niente strisce colorate sul bordo di card, righe e avvisi', () => {
  const bad = [];
  for (const f of files) {
    const lines = fs.readFileSync(f, 'utf8').split('\n');
    lines.forEach((line, i) => {
      const l = line.trim();
      if (ALLOWED.some((re) => re.test(l))) return;
      // Bordo laterale spesso 2 px o più, o colorato con un colore che non è un bordo neutro.
      const side = /border-(left|right|inline-start|inline-end)\s*:\s*([0-9.]+)px\s+\w+\s+([^;}"]+)/g;
      for (const m of l.matchAll(side)) if (Number(m[2]) >= 2 || !/var\(--border/.test(m[3])) bad.push(`${path.basename(f)}:${i + 1} ${m[0]}`);
      for (const m of l.matchAll(/border-(left|right|inline-start|inline-end)-(color|width)\s*:\s*[^;}"]+/g)) bad.push(`${path.basename(f)}:${i + 1} ${m[0]}`);
      // Striscia fatta con un'ombra interna: inset Npx 0 …
      for (const m of l.matchAll(/inset\s+-?([2-9]|\d{2,})px\s+0(px)?\s+0/g)) bad.push(`${path.basename(f)}:${i + 1} ${m[0]}`);
    });
  }
  assert.deepEqual(bad, [], 'strisce colorate sul bordo: usa il quadratino (.pdot) o un badge');
});

// Colori di tokens.css risolti per tema: valore diretto o var() verso un altro token.
const colori = (tema) => {
  const css = fs.readFileSync(path.join(pub, 'css', 'tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const blocco = (sel) => css.slice(css.indexOf(sel + '{') + sel.length + 1).split('\n}')[0];
  const v = {};
  for (const b of [blocco(':root'), ...(tema ? [blocco(`[data-theme="${tema}"]`)] : [])]) for (const m of b.matchAll(/(--[\w-]+):\s*([^;]+);/g)) v[m[1]] = m[2].trim();
  return (n) => { let c = v[n]; while (/^var\(/.test(c)) c = v[c.slice(4, -1)]; return c; };
};
const luce = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((x) => x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrasto = (a, b) => { const [x, y] = [luce(a), luce(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test('i colori usati come testo si leggono su tutti i fondi, nel tema chiaro e in quello scuro', () => {
  const male = [];
  for (const tema of ['', 'dark']) {
    const c = colori(tema);
    for (const t of ['--text', '--text-secondary', '--text-muted', '--kick', '--success', '--warn', '--danger', '--info', '--prio-1', '--prio-2', '--prio-3']) for (const f of ['--surface', '--surface-raised', '--surface-sunken']) {
      const k = contrasto(c(t), c(f));
      if (k < 4.5) male.push(`${tema || 'chiaro'}: ${t} su ${f} ${k.toFixed(2)}`);
    }
    for (const f of ['--danger-fill', '--success-fill']) { const k = contrasto('#ffffff', c(f)); if (k < 4.5) male.push(`${tema || 'chiaro'}: bianco su ${f} ${k.toFixed(2)}`); }
  }
  assert.deepEqual(male, [], 'contrasto sotto 4,5:1');
});

test('testo bianco solo su fondi pieni scuri in ogni tema (--danger-fill, --success-fill)', () => {
  const css = fs.readFileSync(path.join(pub, 'css', 'app.css'), 'utf8');
  const male = [...css.matchAll(/\{[^{}]*background(-color)?:\s*var\(--(danger|success|warn|info)\)[^{}]*;\s*color:\s*(#fff|white|var\(--ink-on-dark\))[^{}]*\}/g)].map((m) => m[0]);
  assert.deepEqual(male, [], 'nel tema scuro questi colori sono chiari: il bianco sopra non si legge');
});

test('le forme base hanno una misura sola, scritta in tokens.css (#225)', () => {
  const css = fs.readFileSync(path.join(pub, 'css', 'app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const forme = {
    '--h-control': ['.btn', '.iconBtn', '.hBtn', '.hIco', '.hTxt', '.barBtn', '.colEdit', '.secMore', '.pmore', '.railAdd', '.qBtn', '.inp'],
    '--h-chip': ['.chip', '.pchip', '.qaChip', '.fgChip', '.swOther'],
    '--h-row': ['.row', '.prow', '.navItem', '.nbItem', '.fgTesta', '.pAct', '.setRow', '.chkRow', '.tglRow'],
    '--h-menu': ['.cmdItem', '.railItem', '.ctx button', '.qaMenu button', '.railMore button'],
    '--h-badge': ['.pBad', '.actTag', '.nowPill'],
  };
  const male = [];
  for (const [misura, nomi] of Object.entries(forme)) for (const nome of nomi) {
    const re = new RegExp(`(?:^|[\\n{}])\\s*(?:html\\.app )?${nome.replace(/\./g, '\\.')}\\s*\\{([^}]*)\\}`, 'g');
    const altezze = [...css.matchAll(re)].flatMap((m) => [...m[1].matchAll(/(?:^|;)\s*(?:min-)?height:\s*([^;]+)/g)].map((h) => h[1].trim()));
    if (altezze.length !== 1 || altezze[0] !== `var(${misura})`) male.push(`${nome}: ${altezze.join(' e ') || 'nessuna altezza'}, serve var(${misura})`);
  }
  assert.deepEqual(male, [], 'niente varianti più piccole o più grandi della stessa forma');
});
