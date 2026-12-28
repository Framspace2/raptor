#!/usr/bin/env python3
"""Genera backend/public/guida.html: la guida di Raptor in un file unico, con
le schermate incorporate. L'app la serve su /guida.html (Impostazioni › Guida,
barra comandi, pagina di accesso) e la copia nell'APK, quindi si apre anche
senza rete. Le schermate stanno in docs/img (rigenerabili con
docs/screenshots/make.sh).
Uso: python3 docs/make-guide.py"""
import base64, html, os

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
IMG = os.path.join(HERE, "img")
PUB = os.path.join(ROOT, "backend", "public")
OUT = os.path.join(PUB, "guida.html")

E = html.escape


def data_uri(path, mime):
    with open(path, "rb") as f:
        return f"data:{mime};base64," + base64.b64encode(f.read()).decode()


RAP_L = data_uri(os.path.join(PUB, "img", "raptor", "raptor-aspetta-chiaro.gif"), "image/gif")
RAP_D = data_uri(os.path.join(PUB, "img", "raptor", "raptor-aspetta-scuro.gif"), "image/gif")


def fig(name, caption, width=None, alt=None):
    w = f' style="max-width:{width}px"' if width else ""
    src = data_uri(os.path.join(IMG, name + ".webp"), "image/webp")
    return (f'<figure><img src="{src}" alt="{E(alt or caption)}"'
            f' loading="lazy"{w}><figcaption>{caption}</figcaption></figure>')


def mockup():
    l = data_uri(os.path.join(IMG, "mockup-chiaro.webp"), "image/webp")
    d = data_uri(os.path.join(IMG, "mockup-scuro.webp"), "image/webp")
    return (f'<figure class="mock"><img class="only-light" src="{l}" alt="Raptor sul PC e sul telefono, scheda Oggi">'
            f'<img class="only-dark" src="{d}" alt="Raptor sul PC e sul telefono, tema scuro">'
            '<figcaption>Raptor sul PC e sul telefono: la stessa scheda Oggi.</figcaption></figure>')


def kbd(*keys):
    return " ".join(f"<kbd>{E(k)}</kbd>" for k in keys)


def rows(items, code=False):
    a = (lambda x: f"<code>{E(x)}</code>") if code else (lambda x: f"<strong>{E(x)}</strong>")
    return "".join(f"<tr><td>{a(x)}</td><td>{y}</td></tr>" for x, y in items)


SHORTCUTS = [
    (("Ctrl", "K"), "Barra comandi: cerca, crea, sposta"), (("N",), "Nuovo task"), (("E",), "Nuovo evento"),
    (("A",), "Sveglie"), (("/",), "Cerca"), (("1", "2", "3"), "Oggi, Prossimi, Progetti"),
    (("T",), "Modifica come testo i task della vista (Scrivi in blocco)"), (("S",), "La tua settimana"),
    (("P",), "Ferma o riprendi il pomodoro"), (("G",), "Vai a oggi nel calendario"),
    (("Ctrl", "clic"), "Seleziona più task"),
    (("Ctrl", "]"), "In un progetto o in In arrivo: il task della riga rientra sotto quello sopra"),
    (("Ctrl", "["), "Il sottotask esce di un livello e va dopo il ramo del padre"),
    (("Ctrl", "Invio"), "Salva il task"),
    (("Esc",), "Chiudi pannello o ricerca"), (("?",), "Elenco delle scorciatoie"),
]
shortcut_rows = "".join(f"<tr><td>{kbd(*k)}</td><td>{E(v)}</td></tr>" for k, v in SHORTCUTS)

SYNTAX = [
    ("domani, dopodomani, venerdì, 15/12, 3 gennaio, 2026-12-15", "Il giorno. Anche «settimana prossima», «tra 2 ore», «domani sera», «nel pomeriggio»."),
    ("alle 9, alle 18:30, dalle 10 alle 12", "L'ora, sempre a 24 ore: per la sera si scrive «alle 21»."),
    ("#casa", "Il progetto. Se non c'è, Raptor lo crea."),
    ("/fatture", "Una sezione attiva del progetto. Se manca, resta nel titolo. Si crea dal menu / dell’Aggiunta rapida."),
    ("+luca, +io", "Assegna il task a una persona del progetto (nome utente, nome o nome completo). <code>+io</code> sei tu. Un indirizzo email resta nel titolo."),
    ("%urgente", "Un'etichetta. Se ne possono mettere più di una."),
    ("p1, p2, p3, p4", "Priorità alta, media, bassa e nessuna."),
    ("ogni lunedì, ogni 31, il primo di ogni mese, ogni 2 settimane, giorni feriali, ogni giorno per 2 settimane", "La ripetizione. «Ogni mese» segue la data del task, «ogni 31» torna sempre al 31. Anche «per 2 settimane» da solo ripete ogni giorno: se non lo vuoi, tocca il pezzo riconosciuto."),
    ("\"tra virgolette\"", "Un titolo citato resta com'è. Una data da sola tra virgolette vale lo stesso."),
    ("!14:00, !30m prima, !30m, !14:00!", "Notifica a quell’ora, in anticipo (se il task ha un’ora) o fra 30 minuti da adesso. Il ! finale imposta una sveglia sul telefono."),
]
syntax_rows = "".join(f"<tr><td><code>{E(a)}</code></td><td>{b}</td></tr>" for a, b in SYNTAX)

ROLES = [
    ("Sola lettura", "Vede task ed eventi del progetto, commenta."),
    ("Lettura e scrittura", "Aggiunge, modifica, completa e sposta i task; cambia le sezioni."),
    ("Admin", "In più gestisce chi è nel progetto, rinomina il progetto, crea link senza account e webhook."),
]

ENV = [
    ("SESSION_SECRET", "Obbligatorio. Segreto delle sessioni (lo genera <code>installa.sh</code>). Cambiarlo disconnette tutti."),
    ("SERVER_IP, SERVER_NAME", "IP e nome DNS del server: entrano nel certificato self-signed."),
    ("RAPTOR_HTTPS_PORT, RAPTOR_HTTP_PORT", "Porte sul server (8443 e 8080)."),
    ("PUBLIC_URL", "Indirizzo completo con cui si apre Raptor, se diverso da https://host:porta (calendari, webhook). Con SMTP serve: senza, le mail partono senza link e inviti e conferme non si spediscono."),
    ("TZ", "Fuso orario dei promemoria inviati dal server (Europe/Rome)."),
    ("ORG_NAME", "Nome mostrato nella pagina di accesso."),
    ("TRUST_PROXY", "1 se davanti c'è un reverse proxy che fa HTTPS, altrimenti 0."),
    ("AGGIORNAMENTI_AUTOMATICI", "true: ogni ora controlla le release e si aggiorna da solo. false: a mano."),
    ("BACKUP_PATH, BACKUP_CRON, BACKUP_KEEP", "Dove, quando e quante copie tenere (./backups, alle 02:00, 30)."),
    ("SMTP_*", "Mail in uscita: inviti, notifiche via email, riepilogo del mattino (<code>DIGEST_HOUR</code>)."),
    ("MAIL_IMAP_*", "Casella da cui leggere i task via email."),
    ("OIDC_*", "Accesso SSO con un provider OIDC esistente."),
    ("MS_*, GOOGLE_*, CALDAV_*", "Calendari esterni in tutte e due le direzioni (facoltativi). Si attivano anche da Impostazioni › Integrazioni; le chiavi scritte qui vincono."),
    ("CALDAV_ALLOW_PRIVATE", "true per calendari CalDAV in LAN (es. Nextcloud o un NAS)."),
    ("ICS_ENABLED", "false per non lasciare aggiungere abbonamenti a calendari .ics (attivi di serie)."),
    ("MAIL_REQUIRE_AUTH, MAIL_AUTHSERV_ID", "true: task via email solo da mittenti verificati (DMARC, o DKIM del loro dominio). Nome del tuo server di posta in Authentication-Results."),
    ("MAX_ATTACHMENT_MB, ATTACHMENTS_QUOTA_MB", "Dimensione massima di un allegato (25) e spazio per ogni utente (5000; 0 = senza limite)."),
    ("PUSH_EXTRA_HOSTS", "Altri servizi push ammessi, oltre a quelli dei browser."),
    ("WEBHOOK_ALLOW_PRIVATE", "true per chiamare webhook in LAN (es. n8n)."),
]

page = f"""<!doctype html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Guida Raptor</title>
<link rel="icon" href="icons/icon.svg" type="image/svg+xml">
<style>
:root {{
  --bg: #f4f5f7; --paper: #ffffff; --ink: #111827; --muted: #5f6673; --line: #dde0e5;
  --accent: #f5a000; --on-accent: #111827; --link: #a35f00; --soft: #fff5e0; --chip: #fdeccc;
  --warn: #fff4e5; --warn-ink: #7a4300; --code: #f1f2f4;
}}
@media (prefers-color-scheme: dark) {{
  :root:not([data-theme="light"]) {{
    --bg: #0f1115; --paper: #181b21; --ink: #e8eaee; --muted: #a0a6b0; --line: #2c313a;
    --link: #ffbf47; --soft: #2a2216; --chip: #3a2c12; --warn: #33260f; --warn-ink: #ffd58a; --code: #222630;
  }}
}}
:root[data-theme="dark"] {{
  --bg: #0f1115; --paper: #181b21; --ink: #e8eaee; --muted: #a0a6b0; --line: #2c313a;
  --link: #ffbf47; --soft: #2a2216; --chip: #3a2c12; --warn: #33260f; --warn-ink: #ffd58a; --code: #222630;
}}
.only-dark {{ display: none !important; }}
:root[data-theme="dark"] .only-dark {{ display: block !important; }}
:root[data-theme="dark"] .only-light {{ display: none !important; }}
@media (prefers-color-scheme: dark) {{
  :root:not([data-theme="light"]) .only-dark {{ display: block !important; }}
  :root:not([data-theme="light"]) .only-light {{ display: none !important; }}
}}
* {{ box-sizing: border-box; }}
body {{ margin: 0; background: var(--bg); color: var(--ink);
  font: 16px/1.6 Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; }}
header {{ background: var(--paper); border-bottom: 1px solid var(--line); }}
.wrap {{ max-width: 920px; margin: 0 auto; padding: 0 20px; }}
.back {{ display: inline-block; margin-top: 14px; font-size: 14px; text-decoration: none; }}
.hero {{ display: flex; gap: 22px; align-items: center; padding: 18px 0 22px; }}
.hero img {{ width: 120px; height: auto; flex: none; image-rendering: pixelated; }}
h1 {{ font-size: 34px; line-height: 1.15; margin: 0 0 6px; letter-spacing: -.02em; }}
.lead {{ margin: 0; color: var(--muted); font-size: 17px; }}
nav {{ display: flex; flex-wrap: wrap; gap: 8px; padding-bottom: 18px; }}
nav a {{ font-size: 14px; color: var(--ink); text-decoration: none; background: var(--chip); padding: 5px 12px; border-radius: 999px; }}
nav a:hover {{ background: var(--accent); color: var(--on-accent); }}
nav .sep {{ flex-basis: 100%; height: 0; }}
main {{ padding: 10px 0 60px; }}
section {{ background: var(--paper); border: 1px solid var(--line); border-radius: 16px; padding: 26px 28px; margin: 22px 0; }}
section.it {{ border-top: 4px solid var(--accent); }}
h2 {{ font-size: 24px; margin: 0 0 12px; letter-spacing: -.01em; }}
h3 {{ font-size: 18px; margin: 26px 0 8px; }}
p {{ margin: 0 0 12px; }}
ul {{ margin: 0 0 12px; padding-left: 22px; }}
ol.steps {{ counter-reset: s; list-style: none; padding: 0; margin: 0; }}
ol.steps > li {{ counter-increment: s; position: relative; padding-left: 44px; margin: 0 0 18px; }}
ol.steps > li::before {{ content: counter(s); position: absolute; left: 0; top: 0; width: 30px; height: 30px; border-radius: 50%;
  background: var(--accent); color: var(--on-accent); font-weight: 700; display: grid; place-items: center; font-size: 15px; }}
figure {{ margin: 14px 0 6px; }}
figure img {{ width: 100%; height: auto; display: block; border-radius: 10px; border: 1px solid var(--line); box-shadow: 0 8px 22px rgba(0,0,0,.10); }}
figure.mock img {{ border: none; box-shadow: none; border-radius: 12px; }}
figcaption {{ font-size: 13.5px; color: var(--muted); margin-top: 8px; }}
.note {{ background: var(--soft); border-radius: 10px; padding: 12px 16px; margin: 12px 0; font-size: 15px; }}
.warn {{ background: var(--warn); color: var(--warn-ink); border-radius: 10px; padding: 12px 16px; margin: 12px 0; font-size: 15px; }}
.cols {{ display: grid; grid-template-columns: 1fr 1fr; gap: 22px; align-items: start; }}
.phones {{ display: grid; grid-template-columns: repeat(3, 1fr); gap: 18px; }}
table {{ width: 100%; border-collapse: collapse; font-size: 15px; margin: 8px 0 4px; }}
td, th {{ text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--line); vertical-align: top; }}
th {{ font-size: 13px; color: var(--muted); font-weight: 600; }}
code {{ font: 13.5px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; background: var(--code); padding: 2px 6px; border-radius: 5px; overflow-wrap: anywhere; }}
pre {{ background: var(--code); border-radius: 10px; padding: 12px 14px; overflow-x: auto; font-size: 13.5px; margin: 8px 0 14px; }}
pre code {{ background: none; padding: 0; }}
kbd {{ font: 12.5px ui-monospace, Menlo, Consolas, monospace; background: var(--paper); border: 1px solid var(--line); border-bottom-width: 2px; border-radius: 6px; padding: 1px 7px; }}
details {{ border-bottom: 1px solid var(--line); padding: 10px 0; }}
summary {{ cursor: pointer; font-weight: 600; }}
details p, details pre {{ margin: 8px 0 4px; }}
a {{ color: var(--link); }}
footer {{ color: var(--muted); font-size: 13px; text-align: center; padding: 0 0 40px; }}
@media (max-width: 680px) {{
  .hero {{ flex-direction: column; align-items: flex-start; }} h1 {{ font-size: 28px; }}
  section {{ padding: 20px 16px; }} ol.steps > li {{ padding-left: 40px; }}
  .cols {{ grid-template-columns: 1fr; }} .phones {{ grid-template-columns: 1fr 1fr; }}
}}
@media print {{ nav, .back {{ display: none; }} section {{ break-inside: avoid; border: none; }} }}
</style>
<script>
  // Nell'app Android il tasto Indietro torna a Raptor invece di chiuderla.
  window.raptorBack = function () {{ location.href = 'index.html'; return true; }};
  // Stesso tema dell'app (Impostazioni › Aspetto).
  (function () {{ try {{ var t = localStorage.getItem('raptor.theme'); if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t; }} catch (e) {{}} }})();
</script>
</head>
<body>
<header><div class="wrap">
  <a class="back" href="index.html">← Torna a Raptor</a>
  <div class="hero">
    <img class="only-light" src="{RAP_L}" alt="">
    <img class="only-dark" src="{RAP_D}" alt="">
    <div>
      <h1>Raptor</h1>
      <p class="lead">I tuoi task sul tuo server: oggi, prossimi e progetti, da soli o in squadra.</p>
    </div>
  </div>
  <nav>
    <a href="#inbreve">In breve</a><a href="#accesso">Accedere</a><a href="#schede">Oggi, Prossimi, Progetti</a>
    <a href="#scrivere">Scrivere come parli</a><a href="#task">Il task</a><a href="#progetti">Progetti e Kanban</a>
    <a href="#gantt">Dipendenze e Gantt</a><a href="#calendario">Eventi e sveglie</a><a href="#insieme">Lavorare insieme</a>
    <a href="#blocco">Scrivi in blocco</a><a href="#registro">Registro attività</a><a href="#cerca">Cercare</a>
    <a href="#android">App Android</a><a href="#copia">Copia dei dati</a><a href="#tasti">Scorciatoie</a><a href="#schermate">Schermate</a><a href="#problemi">Problemi</a>
    <span class="sep"></span>
    <a href="#installare">Installare</a><a href="#configurare">Configurare</a><a href="#utenti">Utenti e accessi</a>
    <a href="#backup">Backup</a><a href="#ripristino">Ripristino</a><a href="#aggiornare">Aggiornare</a><a href="#it">Per l’IT</a>
  </nav>
</div></header>

<main class="wrap">

<section id="inbreve">
  <h2>In breve</h2>
  <p>Raptor è un gestore di task che gira sul tuo server: i dati restano lì, non in un cloud.
  Si usa dal browser del PC e dal telefono (app Android, che funziona anche senza rete).
  Tre schede rispondono a tre domande: <strong>Oggi</strong> (cosa faccio adesso), <strong>Prossimi</strong> (cosa arriva)
  e <strong>Progetti</strong> (a che punto sono).</p>
  <p>Si scrive tutto come si parla: «domani alle 9 chiama Mario #lavoro !09:00» diventa un task con data, ora, progetto e promemoria.
  Da soli funziona subito; con un server si condividono i progetti con altre persone, si assegnano i task e si commenta.</p>
  {mockup()}
</section>

<section id="accesso">
  <h2>Accedere</h2>
  <div class="cols">
    <div>
      <ol class="steps">
        <li><strong>Apri l’indirizzo</strong> che ti hanno dato, ad esempio <code>https://raptor.esempio.local:8443</code>.
          Se il browser avvisa che la connessione non è privata, vedi <a href="#problemi">Problemi</a>.</li>
        <li><strong>Entra</strong> con utente e password, oppure con il pulsante SSO se c’è.</li>
        <li><strong>Al primissimo avvio</strong> del server la pagina chiede di creare l’account amministratore.</li>
        <li><strong>Hai ricevuto un invito?</strong> Apri il link: scegli nome utente e password (vale 7 giorni).</li>
      </ol>
    </div>
    <div>{fig("accesso", "La pagina di accesso.", 420)}</div>
  </div>
  <p>Raptor all’apertura entra correndo e ti saluta; si spegne da Impostazioni › Aspetto, dove ci sono anche tema chiaro o scuro e dimensione del testo.</p>
</section>

<section id="schede">
  <h2>Oggi, Prossimi, Progetti</h2>
  <h3>Oggi</h3>
  <p>In cima la prossima sveglia e l’agenda del giorno (gli eventi). Poi i task <strong>in ritardo</strong>, con «Sposta a oggi» per portarli tutti a oggi,
  il task <strong>Adesso</strong> con l’ora e quanto manca, il resto della giornata e quelli già fatti.
  Sul PC a destra c’è il calendario del mese: si trascinano i task da un giorno all’altro e quelli senza data dalla riga «Senza data».</p>
  {fig("oggi", "Oggi sul PC: progetti e sveglie a sinistra, la giornata al centro, il mese a destra.")}
  <h3>Calendario a ore</h3>
  <p>In un progetto, in In arrivo o in un filtro è la vista <strong>Calendario</strong>. In Oggi e Prossimi si apre sul telefono dal simbolo
  del calendario accanto al titolo, sul PC dalla barra comandi (<kbd>Ctrl</kbd>+<kbd>K</kbd>, «Calendario a ore»). Oggi ha un giorno.
  Su schermo largo puoi scegliere settimana, tre giorni o mese e tenere visibile il mese laterale.
  Su schermo stretto scegli giorno o tre giorni, oppure settimana in orizzontale. Per tornare ai task, sul PC c’è <strong>Elenco</strong> (in Prossimi <strong>Agenda</strong>) in testa al calendario, sul telefono lo stesso simbolo.</p>
  <p>Un task alle 09:00 con durata di 90 minuti occupa fino alle 10:30. Senza durata occupa 15 minuti solo nella griglia.
  Task senza ora, durate in giorni e scadenze stanno in alto. La linea tratteggiata apre la sveglia.
  Da <strong>Visualizza</strong> puoi mostrare le occorrenze future e i task completati, e nascondere i calendari collegati.</p>
  <p>Trascina un blocco per spostarlo e il suo bordo inferiore per cambiarne la durata. Sul telefono tieni premuto il blocco per spostarlo
  e usa <strong>Pianifica</strong> per i task senza data. Clicca uno spazio libero per aprire un nuovo task con quel giorno e quell’ora; nell’app tienilo premuto e si apre l’Aggiunta rapida.
  Lo spostamento di una ricorrenza cambia la singola volta. Un progetto in sola lettura permette di aprire task ed eventi.</p>
  <h3>Prossimi</h3>
  <p>La settimana (o il mese) con un puntino per ogni task; un tocco su un giorno mostra solo quel giorno. Ci sono anche gli eventi.</p>
  {fig("prossimi", "Prossimi: i giorni in arrivo, uno sotto l’altro.")}
  <h3>Progetti</h3>
  <p>Quanti task restano in ogni progetto, cosa è in ritardo e cosa viene dopo. I sottoprogetti stanno rientrati sotto la madre.
  Dentro un progetto si sceglie la vista: <strong>Kanban</strong>, <strong>Elenco</strong>, <strong>Gantt</strong> o <strong>Calendario</strong>.
  Raptor la ricorda per ogni progetto, su tutti i dispositivi; un progetto nuovo parte da Elenco. In un progetto condiviso la vista è la stessa per tutti:
  la cambia chi può scrivere, mentre con la sola lettura la cambi solo per te, su quel dispositivo.</p>
  <h3>Ordinare a mano</h3>
  <p>Oggi, Prossimi, ogni progetto (anche In arrivo, in Elenco e Kanban) e i sottotask di un task hanno «<strong>Ordinamento: Automatico / Manuale</strong>».
  Automatico, di serie, mette i task per data, ora e priorità; i sottotask restano nell’ordine in cui li hai messi. <strong>Trascinando</strong> un task lo lasci dove vuoi (una linea dice dove entra) e la vista passa a Manuale;
  in un’altra sezione o colonna il task ci entra in quel punto, in Prossimi su un altro giorno ne prende la data. Tornando ad Automatico l’ordine a mano resta salvato e riappare rimettendo Manuale.
  Un task scritto dopo entra prima del primo che per data, ora e priorità verrebbe dopo di lui; gli altri restano fermi. Gli <strong>in ritardo</strong> di Oggi non si riordinano, si portano su un giorno.
  L’ordine di un progetto condiviso è lo stesso per tutti e chi ha sola lettura non lo cambia; l’ordine di Oggi e Prossimi e la scelta Automatico/Manuale sono tuoi e ti seguono sugli altri dispositivi.
  Il menu sta nella barra in alto sul PC e sul telefono nel menu ☰ accanto al titolo (nell’app, per i sottotask, nel ☰ del task). Con un server non ancora aggiornato c’è solo Automatico.
  Un progetto importato da Todoist (anche uno che c’era già, o In arrivo) si apre in Manuale: i task che c’erano tengono l’ordine che avevi dato a mano o, se non l’avevi dato, quello in cui li vedevi; quelli importati vengono dopo, con l’ordine del file.</p>
  <h3>Sul telefono</h3>
  <p>Le schede sono in basso: Oggi, Prossimi, Sveglie e, nell’app, <strong>Naviga</strong> (progetti, ricerca, filtri, report e guida) o, nel browser, Progetti. Il <strong>+</strong> scrive un task.
  Il menu <strong>☰</strong> in alto raccoglie ordinamento e azioni sulla lista o sul progetto; nel browser anche le Impostazioni.
  <strong>Swipe a destra</strong> segna fatto, <strong>swipe a sinistra</strong> rimanda; con la <strong>pressione lunga</strong> si trascina o si selezionano più task.
  Tenendo premuto il <strong>+</strong> lo porti nel punto della lista dove deve nascere il task: in quel giorno, in quella sezione o sotto quel task.</p>
  <div class="phones">
    {fig("telefono-oggi", "Oggi")}
    {fig("telefono-progetti", "Progetti e sottoprogetti")}
    {fig("telefono-sveglie", "Sveglie, tema scuro")}
  </div>
</section>

<section id="scrivere">
  <h2>Scrivere come parli</h2>
  <p>Con il <strong>+</strong>, o con <kbd>N</kbd> sul PC, si scrive il task in una riga.
  Mentre scrivi, Raptor mostra sotto cosa ha capito: tocca un pezzo per lasciarlo nel titolo. <strong>Invio</strong> e il task c’è.</p>
  {fig("barra", "Anteprima del testo riconosciuto nella barra: data, progetto, assegnato, etichette e promemoria.", 640)}
  <table><tr><th>Scrivi</th><th>Cosa fa</th></tr>{syntax_rows}</table>
  <p>Funzionano anche la <strong>dettatura</strong> (il microfono: parli e Raptor capisce come se avessi scritto) e il pannello Nuovo,
  che crea anche <strong>eventi</strong> e <strong>sveglie</strong>: «evento venerdì dalle 10 alle 12 riunione», «sveglia alle 6:45 giorni feriali».</p>
</section>

<section id="task">
  <h2>Il task</h2>
  <div class="cols">
    <div>
      <p>Un clic (o un tocco) apre il task: sul PC a destra, accanto all’elenco.</p>
      <ul>
        <li><strong>Titolo</strong>: si riscrive come quando si crea il task. «domani alle 9 #lavoro» cambia data, ora e progetto; le etichette si aggiungono.
          Un giorno scritto toglie l’ora e la ripetizione di prima, un’ora scritta toglie la ripetizione. Le parole che c’erano già restano nel titolo; una parola appena capita ci resta se la tocchi.</li>
        <li><strong>Rimanda</strong>: +1 ora, Sera, Domani, Lunedì con un tocco.</li>
        <li><strong>Sottotask</strong>, anche con la data («domani alle 10 provare la demo»). Con solo una data non si crea: tocca le parole capite per usarle come nome. Nelle liste il task mostra quanti sono fatti (1/3).
          «Rendi i sottotask task singoli» li trasforma in task veri.
          Un sottotask può avere i suoi sottotask, fino a 4 livelli sotto il task in cima: spuntare un task completa tutto il suo ramo.
          Il chevron comprime o apre l'albero (solo per te, su tutti i tuoi dispositivi); sul telefono l'albero si apre in progetto e In arrivo, sul PC in ogni vista.
          Per cambiare livello, nel progetto e in In arrivo, trascina la riga a destra o a sinistra, oppure sul PC usa <kbd>Ctrl</kbd>+<kbd>]</kbd> (rientra) e <kbd>Ctrl</kbd>+<kbd>[</kbd> (esce);
          dal menu del task, in ogni vista, ci sono «Sposta sotto un task…» e «Porta su di un livello».</li>
        <li><strong>Dipende da</strong>: i task da fare prima (vedi <a href="#gantt">Gantt</a>).</li>
        <li><strong>Quando</strong>: data, ora, durata, inizio (se dura più giorni), scadenza, ripetizione. Sul telefono l’ora si sceglie con l’orologio o si scrive dalla tastiera; con il mouse si scrive o si prende da un elenco. La ✕ toglie l’ora.</li>
        <li><strong>Promemoria</strong>: quanti ne vuoi, ognuno come notifica o sveglia, all’orario del task, prima (10, 30 minuti, un’ora, un giorno) o a una data e un’ora precise. Un task nuovo con un’ora ha già la notifica a quell’ora: se non la vuoi, toglila con la ✕. Togliendo l’ora al task si tolgono anche gli avvisi che la seguono; quelli a un’ora precisa restano. Dalla notifica: Fatto o Tra 10 minuti.</li>
        <li><strong>Progetto, etichette, assegnati, priorità, luogo</strong>, note, allegati (foto e file), pomodoro.</li>
        <li><strong>Commenti e storico</strong> nei progetti condivisi.</li>
      </ul>
      <p>Segnando fatto un task ricorrente passa alla data successiva e i suoi sottotask ripartono da fare.</p>
    </div>
    <div>{fig("task", "Un task con tre sottotask, uno già fatto.", 420)}</div>
  </div>
</section>

<section id="progetti">
  <h2>Progetti, sottoprogetti, sezioni e Kanban</h2>
  <p>I progetti raggruppano e colorano i task. Si creano da Progetti (nell’app Naviga) › Nuovo progetto, dalla barra (<code>#nome</code>) o da un <strong>modello</strong>
  (evento, trasloco, sprint, inserimento di una persona, lancio di un prodotto). In Modelli puoi salvare un tuo progetto come modello anche senza server.</p>
  <h3>Sottoprogetti</h3>
  <p>Un progetto può stare dentro un altro, fino a 5 livelli. Nella barra <code>#bagno</code> trova il progetto per nome.
  Chi vede il progetto madre vede anche i figli; nella ricerca <code>##casa</code> trova anche i task dei sottoprogetti.
  Per spostarlo sotto un altro lo si trascina nella barra dei progetti (sul centro di un progetto ci va dentro, sopra o sotto cambia l'ordine),
  oppure da Modifica progetto › Dentro a. La freccia accanto al nome chiude e apre i sottoprogetti.</p>
  <h3>Il menu del progetto</h3>
  <p>Il ☰ accanto a ogni progetto (sul PC anche il tasto destro, sul telefono la pressione lunga) ha tutto: modifica, nuovo sottoprogetto,
  preferito, condividi, duplica, salva come modello, archivia, elimina. In Modifica progetto ci sono nome, colore, progetto padre, vista, stato (pianificato, in corso, in pausa, concluso),
  obiettivo e descrizione. I <strong>preferiti</strong> stanno in cima. <strong>Archivia</strong> nasconde il progetto e i suoi task da elenchi,
  calendario e promemoria finché non lo ripristini; <strong>Elimina</strong> lo mette nel <strong>cestino</strong> (si recupera per 30 giorni) con i task,
  le sue sezioni e i sottoprogetti. Sul PC il tasto destro funziona anche su task, sezioni, eventi, sveglie e giorni.</p>
  <h3>Sezioni</h3>
  <p>Un progetto nuovo non ha sezioni; se ne aggiungono fino a 20 con <strong>Aggiungi sezione</strong> in fondo all'Elenco, dal menu ☰ di un'altra sezione
  (sopra o sotto) o scrivendo <code>/nome</code> nella barra. Nell'<strong>Elenco</strong> in cima stanno i task senza sezione, poi le sezioni nel loro ordine,
  ognuna con il numero di task aperti e <strong>+ Aggiungi task</strong> in fondo; la data resta sulla riga, in rosso se è passata. La freccia comprime
  una sezione solo per te, su tutti i tuoi dispositivi. Si trascina l'intestazione per cambiare l'ordine (sul telefono con la pressione lunga) e un task
  su un'altra sezione per spostarlo lì: lasciato sull'intestazione di una sezione compressa entra in fondo. Il menu ☰ rinomina, aggiunge sezioni,
  imposta limite e regole, sposta la sezione con i suoi task in un altro progetto, la archivia (i suoi task diventano fatti) o la elimina con i suoi task;
  ogni azione si annulla dallo snackbar. Le sezioni archiviate si ritrovano e si ripristinano da «Sezioni archiviate» in fondo all'Elenco.
  <strong>Fatti</strong>, in fondo, mostra i task completati, ognuno in fondo alla sua sezione.</p>
  <h3>Kanban</h3>
  <p>Le colonne del Kanban sono le sezioni del progetto, nello stesso ordine, con in testa «Senza sezione» per i task che non ne hanno.
  Ogni sezione può avere un limite di task e delle <strong>regole</strong> che scattano quando un task ci entra: stato, scadenza, priorità, avviso, sottotask, etichette, assegnati.
  Una sezione può anche raccogliere da sola i task in ritardo o di oggi. Nei progetti condivisi <strong>Corsie</strong> mostra una riga per persona:
  trascinando un task nella corsia di un altro glielo passi.</p>
  {fig("kanban", "Kanban del progetto «Sito web»: il lucchetto indica un task che aspetta un altro.")}
</section>

<section id="gantt">
  <h2>Dipendenze e Gantt</h2>
  <p>Nel task, <strong>Dipende da</strong> elenca i task da fare prima. Finché sono aperti il task resta bloccato (lucchetto e «Dopo …»);
  chiudendo l’ultimo, Raptor dice chi può partire.</p>
  <p>La vista <strong>Gantt</strong> di un progetto mostra le barre dall’inizio alla scadenza e le frecce tra i task collegati (rosse se uno comincia prima che l’altro finisca).
  Si trascina una barra per spostarla, un bordo per cambiare la durata, il pallino su un altro task per collegarli; un clic su un giorno pianifica un task senza data.
  Spostando un task più avanti, quelli che ne dipendono lo seguono (con Annulla).</p>
  {fig("gantt", "Gantt: la bozza, poi i testi, poi la revisione, collegati dalle frecce.")}
</section>

<section id="calendario">
  <h2>Eventi, sveglie e calendari</h2>
  <ul>
    <li><strong>Eventi</strong>: appuntamenti che non si spuntano, con inizio e fine, luogo, colore, ripetizione e promemoria. Stanno in Oggi, Prossimi e nel mese.
      Si creano con <kbd>E</kbd>, dal pannello Nuovo o scrivendo «evento …».</li>
    <li><strong>Sveglie</strong>: ora, nome, giorni, «salta la prossima», posticipa. Suonano sull’app Android a schermo intero, anche ad app chiusa,
      senza rete e in silenzioso. Dal browser si preparano e si cambiano (<kbd>A</kbd>).</li>
    <li><strong>Link calendario</strong> (Impostazioni › Integrazioni): un indirizzo <code>.ics</code> segreto da aggiungere a Outlook o Google come calendario da Internet.</li>
  </ul>
  <h3>Eventi che si ripetono</h3>
  <p>Aprendo una volta della serie il modulo mostra quel giorno. Salvando o eliminando si sceglie: solo quella volta, da lì in poi o tutta la serie.
  Se cambi il giorno e scegli tutta la serie, le altre volte si spostano insieme. Con una ripetizione che non lo permette, come «giorni feriali», puoi spostare solo quella volta.</p>
  <h3>Calendari collegati</h3>
  <p>Impostazioni › Integrazioni: <strong>Outlook</strong>, <strong>Google</strong> o <strong>CalDAV</strong> (iCloud, Nextcloud…), in tutte e due le direzioni.
  Con <strong>Calendari…</strong> scegli quali seguire oltre al principale; di ognuno si cambia il colore e lo si nasconde. Un calendario nascosto non avvisa.
  Nel modulo dell’evento <strong>Calendario</strong> dice dove va: senza una scelta va nei calendari principali.</p>
  <p>Ogni servizio va prima attivato una volta per tutto il server. Un amministratore apre Raptor nel browser e tocca <strong>Configura</strong> accanto al servizio:
  per Google e Outlook ci sono i passi da fare sul loro sito, l’indirizzo di ritorno da copiare e i campi per le chiavi, che Raptor prova prima di salvare; CalDAV si accende e basta.
  Google vuole che Raptor si apra con un nome di dominio pubblico, non con un indirizzo IP. Poi ognuno tocca <strong>Collega</strong>: Outlook e Google dal browser, non dall’app.</p>
  <h3>Inviti</h3>
  <p>Negli eventi di un calendario che spedisce inviti si aggiungono le persone con la loro email: gli inviti e gli avvisi li manda il calendario, non Raptor.
  Se ti invitano, in cima all’evento rispondi <strong>Sì</strong>, <strong>Forse</strong> o <strong>No</strong>, ed entri nella riunione dal suo link. Per rispondere serve la rete.
  La riunione di un altro non si sposta: puoi cambiare colore, progetto e promemoria. Quella che hai rifiutato non avvisa.</p>
  <h3>Calendari .ics</h3>
  <p>Con <strong>Abbonamenti</strong> segui in sola lettura un calendario pubblicato, come le festività: si aggiorna ogni ora.
  Con <strong>Importa un file .ics</strong> gli eventi del file diventano tuoi; rifarlo non li raddoppia.</p>
</section>

<section id="insieme">
  <h2>Lavorare insieme</h2>
  <p>Con il server Raptor è multiutente: ognuno ha i suoi task e i progetti si condividono.</p>
  <h3>Condividere un progetto</h3>
  <p>Menu del progetto (☰ o tasto destro) › Condividi. Aggiungi una persona o un <strong>team</strong> e scegli il permesso:</p>
  <table><tr><th>Permesso</th><th>Cosa può fare</th></tr>{rows(ROLES)}</table>
  <p>Vale il permesso più alto. Chi è stato aggiunto può lasciare il progetto. I <strong>team</strong> (Impostazioni › Team) si creano da soli:
  chi entra dopo nel team vede subito i progetti condivisi col team, chi esce li perde.</p>
  {fig("condividi", "Condividi: due persone con lettura e scrittura, e il link senza account.", 560)}
  <h3>Assegnare</h3>
  <p>Nel task, o scrivendo <code>+nome</code> nella barra. Chi riceve il task ha una notifica. I promemoria sono personali: se ne vuole uno se lo aggiunge.
  Tutti nel progetto vedono i promemoria di un task e di chi sono; li cambia solo chi li riceve o chi li ha messi. Per i propri basta la sola lettura.
  Nella ricerca: <code>assegnata a: me</code>, <code>assegnata a: nome</code>, <code>assegnata</code>.</p>
  <h3>Commenti, menzioni e storico</h3>
  <p>Sotto gli allegati: i commenti arrivano a chi ha creato il task e a chi ci è assegnato; con <code>@nome</code> si cita un’altra persona del progetto.
  Lo storico dice chi ha cambiato cosa.</p>
  <h3>Carico di lavoro</h3>
  <p>Da un progetto condiviso, con le iniziali in testa sul PC o dal menu ☰ sul telefono, oppure da Impostazioni (nell’app: Naviga): quanti task aperti ha ognuno, divisi in ritardo, oggi, entro 7 giorni e più avanti.</p>
  <h3>Link senza account e notifiche via email</h3>
  <p><strong>Link senza account</strong> (Condividi): per chi non ha un utente, in sola lettura o con scrittura, con password e scadenza facoltative; si revoca quando vuoi.
  <strong>Notifiche via email</strong> (Impostazioni › Notifiche via email e calendari): task assegnati, commenti, menzioni, promemoria e riepilogo del mattino.</p>
</section>

<section id="blocco">
  <h2>Scrivi in blocco</h2>
  <p>Tanti task in una volta, uno per riga, scritti come nella barra; le righe rientrate sono sottotask.
  Nel browser si apre da Impostazioni › Organizza o dalla barra comandi, nell’app dal menu [+] dell’Aggiunta rapida; ovunque incollando più righe nella barra.
  Con <kbd>T</kbd>, con «Testo» nella selezione multipla o, sul telefono, con ☰ › Modifica come testo i task <strong>esistenti</strong> diventano righe da modificare a mano, tutti insieme.</p>
  <pre><code>[ ] Testi delle pagine prodotto | 2026-12-14 #Sito_web {{t-…}}
  [x] Raccogliere le foto       ← sottotask fatto
[~] Bozza della home page        ← in corso</code></pre>
  <p>A sinistra di «|» il titolo, a destra data, ripetizione, promemoria, priorità e progetto: quello che togli si toglie dal task.
  <code>[x]</code> fatto, <code>[~]</code> in corso, <code>{{id}}</code> lega la riga al task esistente (senza, è un task nuovo).
  Prima di applicare Raptor mostra cosa cambia, e c’è Annulla.</p>
  {fig("blocco", "I task del progetto «Sito web» come testo: si cambiano date, priorità e titoli in un colpo.")}
</section>

<section id="registro">
  <h2>Registro attività</h2>
  <p>Nel browser Impostazioni › Organizza › Registro attività, nell’app Naviga › Registro attività, e ovunque dal menu ☰ di una lista: ogni task, progetto, evento e sveglia creato, modificato (con il prima e il dopo), completato o eliminato,
  con l’ora e da dove (browser, telefono, email, notifica, calendario). Filtri per tipo; si scarica in CSV (Excel) o in testo.
  Il server lo tiene un anno; l’app senza server lo tiene sul telefono.</p>
  {fig("registro", "Registro attività: cosa è successo e quando.", 560)}
</section>

<section id="cerca">
  <h2>Cercare e filtrare</h2>
  <p>Dalla lente (o <kbd>/</kbd>) cerca parole in titolo e note. <code>latte fresco</code> cerca entrambe, in qualsiasi ordine.
  <code>fatti</code> trova i task completati, <code>cerca: fatti</code> cerca la parola. <code>@casa</code> è testo.</p>
  <ul>
    <li>Date: <code>oggi</code>, <code>domani</code>, <code>ieri</code>, <code>scaduta</code>, <code>7 giorni</code>, <code>-3 giorni</code>, <code>data: 2026-12-19</code>, <code>data prima: oggi</code>, <code>data dopo: ieri</code>, <code>nessuna data</code>, <code>nessun orario</code>.
      <code>da fare: domani</code> e <code>da fare prima di: domani</code> usano la Scadenza se manca la data; puoi filtrarla direttamente con <code>scadenza:</code> e <code>nessuna scadenza</code>.</li>
    <li>Organizzazione: <code>#Lavoro</code>, <code>##Lavoro</code> con i sottoprogetti, <code>/Riunioni</code>, <code>!/*</code> senza sezione, <code>%casa</code>, <code>nessuna etichetta</code>,
      da <code>p1</code> a <code>p4</code>, <code>nessuna priorità</code>, <code>sotto-attività</code>, <code>ricorrente</code>.</li>
    <li>Persone: <code>assegnata</code>, <code>!assegnata</code>, <code>assegnata a: Luca</code> (anche <code>me</code> o <code>altri</code>), <code>assegnata da: Luca</code>, <code>aggiunta da: Luca</code>,
      <code>creata: oggi</code>, <code>aggiunta prima di: oggi</code>, <code>condivisa</code>.</li>
    <li><code>in corso</code>, <code>promemoria</code> e <code>mostra tutto</code>. Combina con <code>&amp;</code>, <code>|</code>, <code>!</code> e parentesi.
      La virgola apre un elenco separato. Nei nomi <code>*</code> è un jolly e <code>\\</code> protegge spazi e simboli, come in <code>%casa\\ mia</code>.</li>
  </ul>
  <p>In <strong>Filtri ed etichette</strong> trovi i filtri rapidi e quelli personali, sincronizzati con il tuo account.
  Puoi cambiare nome, query, colore, descrizione, ordine e preferito, e scegliere Elenco, Bacheca o Calendario.
  Le vecchie ricerche salvate sul dispositivo vengono rimosse all’aggiornamento.</p>
  <p><kbd>Ctrl</kbd> <kbd>K</kbd> apre, nel browser, la barra comandi per cercare task e progetti ed eseguire azioni.</p>
</section>

<section id="android">
  <h2>App Android</h2>
  <p>Scarica <code>raptor.apk</code> dalle release <code>android-v*</code> del progetto e installalo; poi è l’app ad avvisarti quando esce una versione nuova.
  L’app parte subito, <strong>senza server</strong>: i task stanno sul telefono e i promemoria partono dal telefono.</p>
  <p>Per sincronizzare: Impostazioni › Server, indirizzo e utente/password. Con l’SSO: dal browser Impostazioni › Collega l’app Android › Crea codice, e incolla il codice nell’app.</p>
  <p>Al primo avvio l’app spiega a cosa servono le notifiche e chiede il permesso; se manca, lo richiede quando crei un promemoria. Da Impostazioni si controllano sveglie esatte, sveglia a schermo intero e posizione
  (per i promemoria per luogo). C’è anche il widget «Raptor · Oggi».</p>
  <div class="warn">Senza server i task esistono solo sul telefono: collega un server appena puoi, o almeno <a href="#copia">fai una copia</a> ogni tanto.</div>
</section>

<section id="copia">
  <h2>Copia dei tuoi dati</h2>
  <p>Impostazioni › <strong>Esporta i miei dati</strong> scarica un file <code>.zip</code> con tutto quello che vedi: task (anche fatti), progetti, sezioni, eventi, sveglie,
  i tuoi promemoria (anche quelli dei Task condivisi), i tuoi modelli e, con il server, commenti e allegati. Funziona nel browser e nell’app Android, anche senza server. Password, chiavi e collegamenti ad altri servizi
  non ci sono, ma i dati sono leggibili da chi apre il file: conservalo in un posto sicuro.</p>
  <p>Impostazioni › <strong>Ripristina da una copia</strong> rilegge quel file e mostra cosa cambierà prima di farlo. Aggiunge quello che manca; gli elementi cambiati nel frattempo,
  anche dagli altri nei progetti condivisi, tornano come nella copia solo se lo scegli. Non elimina nulla, e se si interrompe si può ripetere con lo stesso file. I progetti che vedi in sola lettura non si toccano;
  un progetto condiviso che non c’è più, o che non vedi più, torna come tuo.</p>
  <ul>
    <li><strong>Copie nuove</strong>: se un elemento della copia sul server ora è di un’altra persona, il suo resta com’è e a te ne torna uno nuovo. Alla fine Raptor dice quanti sono.</li>
    <li><strong>Commenti</strong>: tornano quelli che mancano. Un commento modificato dopo la copia resta com’è adesso: il testo di prima non torna, e alla fine Raptor dice quanti sono. Quelli tornati hanno «(dal backup)» dopo il nome, anche i tuoi.</li>
  </ul>
  <p>La copia è in formato 6 e conserva anticipi, istanti precisi, avvisi già dati e posticipi. Raptor rilegge i formati da 1 a 5 e converte i promemoria di allora. Nelle copie prima delle sezioni, le colonne del Kanban diventano sezioni e i Task senza progetto vanno in <strong>In arrivo</strong>.</p>
  <p>Nell’app senza server i modelli tornano sul telefono. Commenti e allegati restano nel file: collegato un server, ripeti il ripristino.</p>
  <h3>Se ripristini senza server e poi ne colleghi uno</h3>
  <p>Vince il lavoro più recente. Quello che sul server non c’è ancora arriva tutto. Quello che c’è già resta com’è sul server, e dal telefono arriva solo ciò che hai modificato
  dopo il ripristino. Quello che era stato eliminato resta eliminato. Se un elemento era già sul telefono quando hai ripristinato, vince la versione cambiata per ultima,
  e il ripristino conta come un cambiamento. Il server ricorda le eliminazioni per 180 giorni:
  un elemento eliminato da più tempo può tornare.</p>
  <h3>Se colleghi l’app a un altro account</h3>
  <p>Quello che c’è sul telefono passa al nuovo account. Se sul server quegli elementi sono di un’altra persona, o del tuo account di prima, gli originali restano dove sono e tu ne ricevi di nuovi, uguali.
  I progetti condivisi che il nuovo account non può vedere si tolgono dal telefono, con le modifiche non ancora inviate. Un tuo task mai inviato che stava lì resta, senza progetto. L’app ti dice quanti elementi ha copiato e quanti ha tolto.
  Se torni all’account di prima, alcuni elementi possono risultare doppi: controlla di usare l’account giusto prima di collegarti.
  Se invece colleghi un server nuovo e vuoto, i progetti condivisi arrivano lì come tuoi.</p>
</section>

<section id="tasti">
  <h2>Scorciatoie da tastiera</h2>
  <table><tr><th>Tasti</th><th>Azione</th></tr>{shortcut_rows}</table>
</section>

<section id="schermate">
  <h2>Schermate</h2>
  <p>Le schermate di questa guida sono fatte sull’app vera, con dati di esempio.</p>
  {fig("oggi-scuro", "Oggi nel tema scuro.")}
  {fig("impostazioni", "Impostazioni nel browser.", 560)}
</section>

<section id="problemi">
  <h2>Problemi frequenti</h2>
  <details><summary>Il browser dice «La connessione non è privata»</summary>
    <p>Il server usa un certificato creato da sé (self-signed). Si può proseguire con <em>Avanzate › Procedi</em>, ma le notifiche push del browser restano spente:
    serve un certificato valido (vedi <a href="#configurare">Configurare</a>).</p></details>
  <details><summary>Le notifiche nel browser non arrivano</summary>
    <p>In Impostazioni › Notifiche accendi «Notifiche su questo browser» e consenti le notifiche per il sito. Servono HTTPS e un certificato valido per il browser.
    L’app Android non ne ha bisogno.</p></details>
  <details><summary>La sveglia sul telefono non suona</summary>
    <p>Nell’app, Impostazioni › Notifiche: «Sveglie e promemoria esatti» e «Sveglia a schermo intero» devono essere attivi. Nella riga «Prova», il pulsante «Sveglia» la fa suonare dopo 10 secondi.
    Le sveglie suonano solo sul telefono, non nel browser.</p></details>
  <details><summary>Non vedo un progetto che un collega dice di avermi condiviso</summary>
    <p>Sincronizza: nel browser barra comandi › Sincronizza ora, o riapri la pagina; nell’app tira giù l’elenco. Se manca ancora, chiedi a chi l’ha condiviso di controllare il tuo nome utente nel progetto.</p></details>
  <details><summary>«+nome» resta nel titolo invece di assegnare</summary>
    <p>La persona deve vedere il progetto del task. Senza progetto condiviso, o con un nome che non corrisponde a nessuno, il testo resta nel titolo.</p></details>
  <details><summary>Ho sbagliato una modifica in blocco</summary>
    <p>Subito dopo c’è Annulla. Altrimenti il Registro attività mostra il prima e il dopo di ogni modifica.</p></details>
  <details><summary>Ho dimenticato la password</summary>
    <p>Con SSO vale la password aziendale. Per un account locale chiedi all’amministratore (Impostazioni › Utenti).
    Quando la password cambia, browser e app già collegati si scollegano, e chiavi API e link del calendario (.ics) vanno creati di nuovo.
    Se qualcuno era entrato nell’account, controlla anche i calendari collegati, i mittenti per i task via mail e l’indirizzo email: quelli restano.</p></details>
</section>

<section id="installare" class="it">
  <h2>Installare</h2>
  <p>Serve un server Linux con Docker e il plugin Compose, raggiungibile da chi usa Raptor.</p>
  <ol class="steps">
    <li><strong>Scarica il progetto</strong> sul server:
      <pre><code>git clone https://github.com/ranzaWARE/raptor.git
cd raptor</code></pre></li>
    <li><strong>Avvia l’installazione</strong>. Lo script crea <code>.env</code> con un segreto casuale, chiede IP e nome del server, avvia il container
      e attiva gli aggiornamenti automatici:
      <pre><code>./installa.sh</code></pre></li>
    <li><strong>Apri l’indirizzo</strong> che lo script stampa alla fine (es. <code>https://192.168.1.20:8443</code>) e crea l’account amministratore.</li>
    <li><strong>Aggiungi le persone</strong> da Impostazioni › Utenti (account o invito con link) oppure attiva l’SSO.</li>
  </ol>
  <p><strong>Con l’immagine pronta</strong> (Portainer, Unraid…): <code>image: ghcr.io/ranzaware/raptor:latest</code> al posto di <code>build</code>,
  le variabili di <code>.env.example</code> (almeno <code>SESSION_SECRET</code>) e un volume su <code>/app/data</code>.
  Dietro un reverse proxy che fa già HTTPS, puntalo alla porta <code>3000</code> e imposta <code>TRUST_PROXY=1</code>.</p>
</section>

<section id="configurare" class="it">
  <h2>Configurare</h2>
  <p>Tutto sta nel file <code>.env</code>, commentato riga per riga. Dopo una modifica: <code>docker compose up -d</code>.</p>
  <table><tr><th>Variabile</th><th>Cosa fa</th></tr>{"".join(f"<tr><td><code>{E(a)}</code></td><td>{b}</td></tr>" for a, b in ENV)}</table>
  <h3>Cartelle accanto a docker-compose.yml</h3>
  <table>
    <tr><td><code>certs/</code></td><td><code>server.crt</code> e <code>server.key</code>: certificato HTTPS (es. della CA interna, già fidata sui PC).
      Se mancano, al primo avvio se ne genera uno self-signed. Dopo averlo cambiato: <code>docker compose restart raptor</code>.</td></tr>
    <tr><td><code>backups/</code></td><td>Backup notturni del database e degli allegati (cambia posto con <code>BACKUP_PATH</code>).</td></tr>
    <tr><td><code>ca/</code></td><td>CA aggiuntive (<code>*.crt</code>, <code>*.pem</code>) di cui fidarsi, ad esempio quella del provider SSO.</td></tr>
  </table>
</section>

<section id="utenti" class="it">
  <h2>Utenti e accessi</h2>
  <ul>
    <li><strong>Utenti</strong> (Impostazioni › Utenti, solo amministratori): crea un account, manda un invito (link valido 7 giorni, anche via mail con <code>SMTP_*</code>),
      disattiva o elimina. Un utente eliminato perde i dati personali; i progetti che condivideva passano a un altro membro.</li>
    <li><strong>SSO</strong>: compila <code>OIDC_ISSUER</code>, <code>OIDC_CLIENT_ID</code>, <code>OIDC_CLIENT_SECRET</code> e registra sul provider il redirect
      <code>https://&lt;server&gt;:8443/auth/oidc/callback</code>. Il pulsante compare da solo nella pagina di accesso.
      <code>OIDC_AUTO_CREATE=false</code> fa entrare solo chi ha già un account.</li>
    <li><strong>Chiavi API</strong> e <strong>webhook</strong>: ogni utente crea le sue chiavi per <code>/api/v1</code>; i webhook li gestisce chi è admin del progetto. L’API legge e modifica il primo anticipo personale nei campi <code>remind</code> e <code>remind_offset</code>. Il campo <code>text</code> e l’oggetto di una mail creano i promemoria come la barra.</li>
  </ul>
</section>

<section id="backup" class="it">
  <h2>Backup</h2>
  <p>Questo è il backup di tutto il server. La copia dei dati di una persona sola è in <a href="#copia">Copia dei tuoi dati</a>.</p>
  <p>Ogni notte (<code>BACKUP_CRON</code>, di default alle 02:00) Raptor copia il database in <code>backups/raptor-AAAA-MM-GG-HH-MM-SS.db</code>
  e gli allegati in <code>backups/attachments/</code>. La copia è coerente anche mentre l’app lavora e viene verificata
  (controllo di integrità di SQLite) prima di cancellare le più vecchie: se ne tengono <code>BACKUP_KEEP</code> (30).
  Il database contiene task, progetti, eventi, sveglie, utenti, condivisioni, commenti, registro attività e impostazioni.</p>
  <pre><code>docker exec raptor node /app/backup.js     # backup subito
cat backups/backup.log                     # esito dei backup notturni</code></pre>
  <div class="warn"><strong>Tieni una copia fuori dal server</strong>: un backup sullo stesso disco non protegge da un guasto del disco.
  Metti <code>BACKUP_PATH</code> su una cartella del NAS montata sul server, oppure copia <code>backups/</code> altrove ogni giorno (rsync, il backup del server).</div>
  <p>Conviene tenere da parte anche <code>.env</code> (senza <code>SESSION_SECRET</code> tutti devono rientrare, nient’altro si perde) e <code>certs/</code>.</p>
</section>

<section id="ripristino" class="it">
  <h2>Ripristino</h2>
  <p>Dalla cartella di Raptor, con il nome del backup scelto (<code>ls backups</code>). Il database attuale non viene buttato:
  finisce in <code>prima-del-ripristino/</code> dentro il volume, così si può tornare indietro.</p>
  <pre><code>docker compose stop raptor
docker compose run --rm --no-deps --entrypoint sh raptor -c '
  set -e
  mkdir -p /app/data/prima-del-ripristino
  cp /app/data/raptor.db* /app/data/prima-del-ripristino/ 2&gt;/dev/null || true
  rm -f /app/data/raptor.db-wal /app/data/raptor.db-shm
  cp /app/backups/raptor-AAAA-MM-GG-HH-MM-SS.db /app/data/raptor.db
  mkdir -p /app/data/attachments
  for f in /app/backups/attachments/*; do
    [ -e "$f" ] || continue
    n=$(basename "$f" .gone)
    [ -e "/app/data/attachments/$n" ] || cp "$f" "/app/data/attachments/$n"
  done'
docker compose start raptor</code></pre>
  <p>Gli allegati tolti dopo il backup sono in <code>backups/attachments</code> con l’estensione <code>.gone</code>: il ciclo li rimette al loro posto.</p>
  <p>Se un allegato è stato riscritto, la versione di prima resta nella stessa cartella come file nascosto <code>.&lt;id&gt;.&lt;ora&gt;.gone</code>
  (si vede con <code>ls -lA backups/attachments</code>, e la data dice quando è stata sostituita). Il ciclo non la rimette: se serve quella, a Raptor acceso, con il nome che hai trovato:</p>
  <pre><code>docker compose exec raptor cp /app/backups/attachments/.ID.ORA.gone /app/data/attachments/ID</code></pre>
  <p><strong>Per prima cosa ricontrolla le condivisioni dei progetti</strong>: tornano quelle di allora, e chi era stato tolto vede di nuovo il progetto e quello che vi arriva dopo.</p>
  <p>Un dispositivo già collegato può mostrare ancora i dati più recenti, che sul server non ci sono. Le modifiche che non aveva ancora inviato partono da sole alla prossima sincronizzazione.
  Quelle che erano già arrivate al server dopo il backup no: chi le ha ancora sul suo dispositivo esporta i propri dati e poi usa «Ripristina da una copia» con quel file,
  <strong>prima di modificare di nuovo quegli elementi</strong>: altrimenti le modifiche fatte dopo il backup si possono perdere.
  I commenti, gli allegati e i modelli aggiunti dopo il backup non tornano nemmeno così, e quello che era stato eliminato dopo il backup va eliminato di nuovo.</p>
  <h3>Su un server nuovo</h3>
  <ol class="steps">
    <li>Installa Raptor come sopra, copiando prima il vecchio <code>.env</code> e <code>certs/</code> nella cartella.</li>
    <li>Copia il backup in <code>backups/</code> (database e cartella <code>attachments</code>) e lancia i comandi di ripristino.</li>
    <li>Se cambia l’indirizzo, aggiorna <code>PUBLIC_URL</code> e, nell’app Android, Impostazioni › Server.</li>
  </ol>
</section>

<section id="aggiornare" class="it">
  <h2>Aggiornare</h2>
  <p>Con <code>AGGIORNAMENTI_AUTOMATICI=true</code> (default) ogni ora <code>aggiorna.sh</code> controlla le release e, se ne è uscita una nuova,
  la scarica e riavvia Raptor (timer systemd se installato da root, altrimenti cron). A mano:</p>
  <pre><code>cd raptor
docker exec raptor node /app/backup.js   # un backup al volo, per sicurezza
git pull
./installa.sh                            # tiene il .env, ricostruisce e riavvia</code></pre>
  <p>Per spegnere gli aggiornamenti automatici: <code>AGGIORNAMENTI_AUTOMATICI=false</code> in <code>.env</code> e di nuovo <code>./installa.sh</code>.
  L’app Android avvisa quando esce una release <code>android-v*</code> e la scarica se tocchi «Aggiorna».</p>
  <p>Se la build non riesce, Raptor resta com’è e si ritenta all’ora dopo. Se la versione nuova non parte, tornano da soli codice, immagine e,
  se era già cambiato, il database di prima; quella release si salta finché non ne esce un’altra (per ritentarla: <code>git pull &amp;&amp; ./installa.sh</code>).
  Il database tolto resta nel volume come <code>raptor.db.scartato-&lt;release&gt;</code>. Cosa è successo si legge con
  <code>journalctl -u raptor-aggiorna</code> (o in <code>aggiorna.log</code>).</p>
  <h3>Tornare indietro a mano</h3>
  <p>Serve con l’immagine pronta (<code>ghcr.io/ranzaware/raptor</code>), dove gli aggiornamenti li fa un altro strumento. Prima di cambiare il formato del database
  Raptor ne lascia una copia nel volume, <code>raptor.db.schema-N</code>, dove <code>N</code> è la versione del formato di prima: il nome è nel log dell’avvio.
  Quello che si è scritto dopo la copia si perde.</p>
  <pre><code>docker compose stop raptor
docker compose run --rm --no-deps --entrypoint sh raptor -c '
  set -e
  ls /app/data/raptor.db.schema-*
  mkdir -p /app/data/prima-del-ripristino
  for f in /app/data/raptor.db /app/data/raptor.db-wal /app/data/raptor.db-shm; do
    if [ -e "$f" ]; then cp "$f" /app/data/prima-del-ripristino/; fi
  done
  cp /app/data/raptor.db.schema-N /app/data/raptor.db.torna
  rm -f /app/data/raptor.db-wal /app/data/raptor.db-shm
  mv /app/data/raptor.db.torna /app/data/raptor.db'
# nel compose: image: ghcr.io/ranzaware/raptor:&lt;versione di prima&gt;
docker compose up -d raptor</code></pre>
  <p>Se nel log non c’è nessuna copia, il formato non è cambiato: basta rimettere la versione di prima nel compose.
  Le copie (<code>schema-</code> e <code>scartato-</code>) non si cancellano da sole; quando la versione nuova va bene si possono togliere.</p>
</section>

<section id="it" class="it">
  <h2>Per l’IT</h2>
  <table>
    <tr><th>Cosa</th><th>Dove</th></tr>
    <tr><td>Container</td><td><code>raptor</code> (Node.js): 3000 → HTTP (porta <code>RAPTOR_HTTP_PORT</code>), 3443 → HTTPS (<code>RAPTOR_HTTPS_PORT</code>)</td></tr>
    <tr><td>Dati</td><td>volume <code>raptor_data</code>: <code>raptor.db</code> (SQLite), <code>sessions.db</code>, <code>attachments/</code></td></tr>
    <tr><td>Backup</td><td><code>./backups</code> (o <code>BACKUP_PATH</code>), log in <code>backups/backup.log</code></td></tr>
    <tr><td>Log</td><td><code>docker compose logs -f raptor</code></td></tr>
    <tr><td>Stato</td><td><code>GET /healthz</code>, usato dall’healthcheck di Docker</td></tr>
    <tr><td>Guida</td><td><code>/guida.html</code>, senza accesso; nell’app anche senza rete</td></tr>
  </table>
</section>

</main>
<footer>Raptor · licenza MIT · questa guida si genera con <code>docs/make-guide.py</code></footer>
</body>
</html>
"""

with open(OUT, "w", encoding="utf-8") as f:
    f.write(page)
print(f"{os.path.relpath(OUT, ROOT)}: {len(page) // 1024} KB")
