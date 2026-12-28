// L'interfaccia gira anche nella WebView dell'app, che su un telefono con
// Android 10 (minSdk 29) mai aggiornato è ferma a Chrome 80.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const dir = path.join(__dirname, '../public/js');
const TOO_NEW = /\|\|=|&&=|\?\?=|\breplaceChildren\b|\breplaceAll\b|\.at\(|\bstructuredClone\b|\bObject\.hasOwn\b|\bfindLast/;

test('solo sintassi che la WebView 80 legge', () => {
  const found = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) {
    fs.readFileSync(path.join(dir, f), 'utf8').split('\n').forEach((line, i) => { if (TOO_NEW.test(line)) found.push(`${f}:${i + 1} ${line.trim()}`); });
  }
  assert.deepEqual(found, []);
});

test('dvh solo dove è definita --vh: altrove una WebView vecchia perde la misura', () => {
  const css = fs.readFileSync(path.join(dir, '../css/app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.deepEqual(css.split('\n').filter((r) => /\d[dsl]v[hw]\b/.test(r)), ['@supports (height: 1dvh){ :root{ --vh: 1dvh; } }']);
});

test('il calendario a ore non usa proprietà arrivate dopo la WebView 80', () => {
  const css = fs.readFileSync(path.join(dir, '../css/app.css'), 'utf8').split('\n').filter((line) => line.includes('.hour') || /^\s+(?:left|inset)/.test(line));
  assert.deepEqual(css.filter((line) => /[ ;{](?:inset(?:-[a-z-]+)?|margin-block|margin-inline|padding-block|padding-inline)\s*:/.test(line)), []);
});
