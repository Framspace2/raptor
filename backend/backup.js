// Backup coerente del DB (VACUUM INTO) in BACKUP_DIR, tenendo le ultime
// BACKUP_KEEP copie, e copia degli allegati in BACKUP_DIR/attachments.
// Lo lancia crond ogni notte; a mano:
//   docker exec raptor node /app/backup.js
const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');

const src = process.env.DB_PATH || '/app/data/raptor.db';
const dir = process.env.BACKUP_DIR || '/app/backups';
// Con un valore non valido («30gg», 0) si tengono le 30 di sempre: con NaN o zero si
// cancellerebbero tutte, compresa quella appena fatta.
let keep = Number(process.env.BACKUP_KEEP || 30);
if (!Number.isInteger(keep) || keep < 1) { console.error(`[backup] BACKUP_KEEP non valido («${process.env.BACKUP_KEEP}»): tengo le ultime 30 copie`); keep = 30; }
fs.mkdirSync(dir, { recursive: true });
// «docker exec» gira come root, il backup notturno come node: a mano si scrive
// con l'utente dei dati, o di notte node non potrebbe più toccare questi file.
if (process.getuid?.() === 0) {
  const data = fs.statSync(path.dirname(src)), to = fs.statSync(dir);
  if (data.uid && (to.uid === data.uid || to.mode & 2)) { process.setgroups([]); process.setgid(data.gid); process.setuid(data.uid); }
}
const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
let out = path.join(dir, `raptor-${stamp}.db`);
// Lanciato due volte nello stesso secondo: il secondo file prende un suffisso.
for (let i = 2; fs.existsSync(out); i++) out = path.join(dir, `raptor-${stamp}-${i}.db`);
const db = new Database(src, { readonly: true });
db.exec(`VACUUM INTO '${out.replace(/'/g, "''")}'`);
db.close();
const check = new Database(out, { readonly: true });
const ok = check.pragma('integrity_check', { simple: true });
const sizes = new Map(ok === 'ok' && check.pragma('table_info(attachments)').length ? check.prepare('SELECT id, size FROM attachments').raw().all() : []);
check.close();
if (ok !== 'ok') { console.error(`[backup] ${out} non integro: ${ok}`); process.exit(1); }
const copies = fs.readdirSync(dir).filter((f) => /^raptor-.*\.db$/.test(f)).sort().reverse();
for (const f of copies.slice(keep)) fs.unlinkSync(path.join(dir, f));
// Quando è stata fatta la copia più vecchia rimasta: lo dice il nome (UTC).
const [, day, h, m, s] = /^raptor-(\d{4}-\d{2}-\d{2})-(\d{2})-(\d{2})-(\d{2})/.exec(copies.slice(0, keep).pop()) || [];
const oldest = day ? Date.parse(`${day}T${h}:${m}:${s}Z`) : 0;

// Allegati: un file per id. Si copiano quelli nuovi e quelli cambiati dopo l'ultima
// copia (un ripristino può riscriverli), purché interi: uno troncato non prende il
// posto di quello buono. Il file di prima resta come «.<id>.<ora>.gone».
// Uno che non si legge si segnala, e il resto va avanti.
const attSrc = path.join(path.dirname(src), 'attachments');
const attDst = path.join(dir, 'attachments');
let copied = 0, removed = 0;
if (fs.existsSync(attSrc)) {
  fs.mkdirSync(attDst, { recursive: true });
  const live = new Set(fs.readdirSync(attSrc));
  const now = new Date();
  for (const f of live) {
    const from = path.join(attSrc, f), to = path.join(attDst, f);
    try {
      const old = fs.statSync(to, { throwIfNoEntry: false });
      if (old) {
        const cur = fs.statSync(from, { throwIfNoEntry: false });
        if (!cur || (cur.mtimeMs <= old.mtimeMs && cur.size === old.size) || cur.size !== sizes.get(f)) continue;
        // Cambiata solo la data: la si prende, così domani non si rilegge.
        if (cur.size === old.size && fs.readFileSync(from).equals(fs.readFileSync(to))) { fs.utimesSync(to, cur.atime, cur.mtime); continue; }
      }
      fs.copyFileSync(from, to + '.tmp');
      if (old) {
        const prev = path.join(attDst, `.${f}.${now.getTime()}.gone`);
        fs.copyFileSync(to, prev);
        fs.utimesSync(prev, now, now);
      }
      fs.renameSync(to + '.tmp', to);
      copied++;
    } catch (e) {
      console.error(`[backup] allegato ${f} non copiato: ${e.message}`);
      process.exitCode = 1;
    }
  }
  // Tolto dal server: diventa «.gone» con la data di oggi, e si cancella
  // quando tutte le copie del DB rimaste sono state fatte dopo.
  for (const f of fs.readdirSync(attDst)) {
    const p = path.join(attDst, f);
    if (f.endsWith('.tmp')) fs.rmSync(p, { force: true });
    else if (f.endsWith('.gone')) { if (fs.statSync(p).mtimeMs < oldest) { fs.rmSync(p, { force: true }); removed++; } }
    else if (!live.has(f)) { fs.renameSync(p, p + '.gone'); fs.utimesSync(p + '.gone', now, now); }
  }
}
console.log(`[backup] ${new Date().toISOString()} ${out} · allegati: ${copied} copiati, ${removed} tolti`);
