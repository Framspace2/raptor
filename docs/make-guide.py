#!/usr/bin/env python3
"""Genera backend/public/guida.html: la guida di Raptor in un file unico, con
le schermate incorporate. L'app la serve su /guida.html (Impostazioni › Sistema › Guida,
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


def dove(app, browser):
    """Le due righe «Nell'app» e «Nel browser»: solo dove i passi cambiano."""
    return (f'<div class="dove"><p><strong>Nell’app:</strong> {app}</p>'
            f'<p><strong>Nel browser:</strong> {browser}</p></div>')


APP = '<span class="tag">Solo nell’app</span>'
WEB = '<span class="tag">Solo nel browser</span>'
SERVER = '<span class="tag">Con un server</span>'

# L'indice: gruppi con un titolo. Le ancore non si cambiano: ci sono link salvati.
INDICE = [
    ("Usare Raptor", [
        ("Per iniziare", [("inbreve", "In breve"), ("android", "Iniziare con l’app Android"), ("accesso", "Entrare dal browser"), ("schede", "Muoversi in Raptor")]),
        ("Ogni giorno", [("scrivere", "Aggiungere un task"), ("task", "Modificare e completare un task"), ("quando", "Date, ripetizioni e promemoria"), ("oggi", "Oggi e Prossimi"), ("calendario", "Calendario, eventi e sveglie")]),
        ("Organizzare", [("progetti", "Progetti"), ("sezioni", "Sezioni e Kanban"), ("gantt", "Dipendenze e Gantt"), ("cerca", "Cercare, filtri ed etichette"), ("blocco", "Modificare più task insieme"), ("registro", "Settimana e Registro attività")]),
        ("Insieme", [("insieme", "Lavorare insieme")]),
        ("Impostazioni e dati", [("impostazioni", "Personalizzare Raptor"), ("collegare", "Collegare l’app a un server"), ("integrazioni", "Calendari esterni e integrazioni"), ("copia", "Copia dei tuoi dati")]),
        ("Aiuto", [("tasti", "Gesti e scorciatoie"), ("problemi", "Problemi frequenti")]),
    ]),
    ("Gestire un server", [
        ("", [("installare", "Installare"), ("configurare", "Configurare"), ("utenti", "Utenti e accessi"), ("backup", "Backup"), ("ripristino", "Ripristino"), ("aggiornare", "Aggiornare"), ("it", "Riferimenti tecnici")]),
    ]),
]


def indice():
    out = ""
    for parte, gruppi in INDICE:
        out += f'<h2>{parte}</h2><div class="gruppi">'
        for titolo, voci in gruppi:
            out += "<div>" + (f"<h3>{titolo}</h3>" if titolo else "") + "<ul>"
            out += "".join(f'<li><a href="#{a}">{t}</a></li>' for a, t in voci) + "</ul></div>"
        out += "</div>"
    return out


GESTI = [
    ("Scorrere un task a destra", "Lo segna fatto."),
    ("Scorrere un task a sinistra", "Lo rimanda."),
    ("Pressione lunga su un task", "Lo seleziona; trascinando lo sposta."),
    ("Pressione lunga su un progetto", "Apre il suo menu."),
    ("Trascinare il + (nell’app)", "Crea il task in quel punto della lista."),
    ("Tirare giù l’elenco (nell’app)", "Sincronizza, con un server."),
]

FILTRI = [
    ("latte fresco", "Tutte e due le parole, in qualsiasi ordine"),
    ("oggi, domani, ieri, scaduta", "Per data; <code>scaduta</code> sono i ritardi"),
    ("7 giorni, -3 giorni", "I prossimi 7 giorni, gli ultimi 3"),
    ("data: 2026-12-19, data prima: oggi, data dopo: ieri", "Un giorno preciso, prima o dopo"),
    ("nessuna data, nessun orario", "Senza data, senza ora"),
    ("scadenza: domani, nessuna scadenza", "Per Scadenza"),
    ("da fare: domani, da fare prima di: domani", "Per data o, se manca, per Scadenza"),
    ("#Lavoro, ##Lavoro", "Un progetto; con due # anche i suoi sottoprogetti"),
    ("/Riunioni, !/*", "Una sezione; i task senza sezione"),
    ("%casa, nessuna etichetta", "Per etichetta"),
    ("p1, p2, p3, p4, nessuna priorità", "Per priorità"),
    ("assegnata a: Luca, assegnata a: me, assegnata a: altri", "Per persona; <code>assegnata</code> e <code>!assegnata</code> dicono solo se c’è qualcuno"),
    ("assegnata da: Luca, aggiunta da: Luca", "Chi l’ha assegnato, chi l’ha creato"),
    ("creata: oggi, aggiunta prima di: oggi", "Per giorno di creazione"),
    ("condivisa, sotto-attività, ricorrente, promemoria, in corso", "I task di un progetto condiviso, i sottotask, quelli che si ripetono, con un promemoria, in corso"),
    ("fatti, mostra tutto", "I completati; tutti"),
    ("oggi & #Lavoro, p1 | p2, !#Casa", "Insieme, uno o l’altro, tranne. Si usano anche le parentesi"),
    ("oggi, #Lavoro", "La virgola fa due elenchi separati"),
    ("cerca: fatti", "La parola «fatti» invece del filtro"),
]
# Gli ultimi esempi contengono la virgola: lì è un operatore, non separa gli esempi.
filter_rows = "".join(
    "<tr><td>" + (f"<code>{E(a)}</code>" if a == "oggi, #Lavoro" else " ".join(f"<code>{E(x)}</code>" for x in a.split(", ")))
    + f"</td><td>{b}</td></tr>" for a, b in FILTRI)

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
    ("/fatture", "Una sezione del progetto. Se non esiste resta nel titolo; nell’app si crea dal menu che si apre scrivendo /."),
    ("+luca, +io", "Assegna il task a una persona del progetto (nome utente, nome o nome completo). <code>+io</code> sei tu. Un indirizzo email resta nel titolo."),
    ("%urgente", "Un'etichetta. Se ne possono mettere più di una."),
    ("p1, p2, p3, p4", "Priorità alta, media, bassa e nessuna."),
    ("ogni lunedì, ogni 31, il primo di ogni mese, ogni 2 settimane, giorni feriali, ogni giorno per 2 settimane", "La ripetizione. «Ogni mese» segue la data del task, «ogni 31» torna sempre al 31. Anche «per 2 settimane» da solo ripete ogni giorno: se non lo vuoi, tocca il pezzo riconosciuto."),
    ("\"tra virgolette\"", "Un titolo citato resta com'è. Una data da sola tra virgolette vale lo stesso."),
    ("!14:00, !30m prima, !30m, !14:00!", "Notifica a quell’ora, in anticipo (se il task ha un’ora) o fra 30 minuti da adesso. Il ! finale imposta una sveglia sul telefono."),
]
syntax_rows = "".join(f"<tr><td><code>{E(a)}</code></td><td>{b}</td></tr>" for a, b in SYNTAX)

ROLES = [
    ("Sola lettura", "Vede task, eventi, commenti e allegati del progetto, senza cambiarli."),
    ("Lettura e scrittura", "Aggiunge, modifica, completa e sposta i task; commenta; cambia le sezioni."),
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
.hero {{ display: flex; align-items: center; padding: 18px 0 22px; }}
.hero img {{ margin-right: 22px; width: 120px; height: auto; flex: none; image-rendering: pixelated; }}
h1 {{ font-size: 34px; line-height: 1.15; margin: 0 0 6px; letter-spacing: -.02em; }}
.lead {{ margin: 0; color: var(--muted); font-size: 17px; }}
nav {{ padding-bottom: 20px; }}
nav h2 {{ font-size: 17px; margin: 14px 0 8px; }}
nav h3 {{ font-size: 13px; color: var(--muted); margin: 0 0 4px; }}
nav ul {{ list-style: none; margin: 0; padding: 0; }}
nav a {{ display: block; padding: 5px 0; font-size: 15px; line-height: 1.35; }}
.gruppi {{ display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 16px 24px; }}
h2.gruppo {{ font-size: 16px; color: var(--muted); margin: 38px 0 -8px; }}
h2.parte {{ font-size: 28px; margin: 54px 0 4px; }} .parteP {{ color: var(--muted); }}
.tag {{ display: inline-block; font-size: 12.5px; font-weight: 600; line-height: 1.5; letter-spacing: 0; background: var(--chip); color: var(--ink); border-radius: 6px; padding: 1px 8px; vertical-align: middle; white-space: nowrap; }}
.dove {{ background: var(--code); border-radius: 10px; padding: 10px 14px; margin: 10px 0 14px; }}
.dove p {{ margin: 0 0 6px; }} .dove p:last-child {{ margin: 0; }}
section, h2.parte {{ scroll-margin-top: 12px; }}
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
.cols.largo {{ grid-template-columns: 2.4fr 1fr; }}
.phones figure {{ max-width: 300px; }}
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
  th {{ display: none; }} td {{ display: block; padding: 2px 0 10px; }} td:first-child {{ border: 0; padding: 10px 0 0; }}
  .cols {{ grid-template-columns: 1fr; }} .cols.largo {{ grid-template-columns: 1fr; }}
  .cols.largo > div:last-child figure {{ max-width: 280px; }}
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
<a id="schermate"></a>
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
  <nav aria-label="Indice">{indice()}</nav>
</div></header>

<main class="wrap">

<section id="inbreve">
  <h2>In breve</h2>
  <p>Raptor tiene i tuoi task, gli eventi e le sveglie. <strong>Oggi</strong> dice che cosa fare adesso, <strong>Prossimi</strong> che cosa arriva,
  i <strong>progetti</strong> a che punto sei. Si scrive come si parla: «domani alle 9 chiama Mario #lavoro» diventa un task con data, ora, progetto e una notifica.</p>
  <p>Si può usare in tre modi:</p>
  <ul>
    <li><strong>L’app Android da sola</strong>: funziona subito, anche senza rete. I dati stanno solo sul telefono.</li>
    <li><strong>L’app con un server</strong>: gli stessi dati anche nel browser e sugli altri dispositivi, e progetti condivisi con altre persone.</li>
    <li><strong>Il browser</strong>, sul PC o sul telefono: serve un server, tuo o di chi lo gestisce per te.</li>
  </ul>
  <p>Accanto ad alcuni titoli c’è un’etichetta: {APP}, {WEB} o {SERVER} dice dove quella cosa funziona.</p>
  {mockup()}
</section>

<section id="android">
  <h2>Iniziare con l’app Android {APP}</h2>
  <p>L’app funziona appena installata, senza account e senza server.</p>
  <ol class="steps">
    <li><strong>Scarica</strong> <code>raptor.apk</code> dalle <a href="https://github.com/ranzaWARE/raptor/releases?q=android-v&amp;expanded=true">release dell’app</a> e aprilo. La prima volta Android chiede il permesso di installare app da lì.</li>
    <li><strong>Consenti le notifiche</strong>: senza, promemoria e sveglie non avvisano. Se dici di no, Raptor lo richiede quando crei un promemoria.</li>
    <li><strong>Tocca +</strong> e scrivi il primo task: «chiamare Mario domani alle 9».</li>
  </ol>
  <p>Gli altri permessi si controllano da Impostazioni › Notifiche: sveglie esatte, sveglia a schermo intero e posizione, che serve solo ai <a href="#quando">promemoria per luogo</a>.</p>
  <p>Quando esce una versione nuova l’app te lo dice e mostra le novità. Se rimandi, l’aggiornamento resta in cima alle Impostazioni.</p>
  <div class="warn">Senza un server i dati esistono solo su questo telefono: <a href="#copia">fanne una copia</a> ogni tanto, oppure <a href="#collegare">collega un server</a>.</div>
  <h3>Widget sulla schermata Home</h3>
  <p>Tieni premuto un punto vuoto della Home, tocca Widget e cerca Raptor.</p>
  <ul>
    <li><strong>Elenco dei task</strong>: mostra Oggi, Prossimi (7 giorni), In arrivo, un progetto, un’etichetta o un filtro salvato. Tocca il nome in alto per cambiare vista, il cerchio per completare,
      il testo per aprire il task, <strong>+</strong> o il microfono per aggiungerne uno. Con la vista Oggi il task nuovo ha la data di oggi; con un progetto o un’etichetta va lì.</li>
    <li><strong>Azioni rapide</strong>: Oggi, In arrivo, Dettatura e Aggiungi task.</li>
    <li><strong>Aggiungi task</strong> e <strong>Dettatura</strong>: un pulsante solo.</li>
  </ul>
  <p>L’Elenco dei task ha le sue <strong>Impostazioni widget</strong>: aspetto chiaro, scuro o automatico, dimensione del testo, opacità, modalità compatta (senza cerchio) e icona di Raptor.
  Si aprono quando lo metti sulla Home; dopo, toccando il nome della vista › Impostazioni widget o, da Android 12, tenendo premuto il widget.</p>
  <p>Un task completato dal widget sparisce subito, anche senza rete. Se hai collegato un server, l’app lo invia da sola e controlla le modifiche fatte altrove circa ogni 15 minuti; Android può ritardare.
  Se nell’app sono rimaste modifiche da inviare, prima va riaperta. Per riaprire un task completato per sbaglio usa l’app.</p>
</section>

<section id="accesso">
  <h2>Entrare dal browser {SERVER}</h2>
  <p>Serve l’indirizzo del server, che ti dà chi lo gestisce.</p>
  <ol class="steps">
    <li><strong>Apri l’indirizzo</strong>, per esempio <code>https://raptor.esempio.local:8443</code>. Se il browser avvisa che la connessione non è privata, vedi <a href="#problemi">Problemi frequenti</a>.</li>
    <li><strong>Entra</strong> con utente e password, oppure con il pulsante SSO se c’è.</li>
    <li><strong>Hai ricevuto un invito?</strong> Apri il link e scegli nome utente e password. Vale 7 giorni.</li>
  </ol>
</section>

<section id="schede">
  <h2>Muoversi in Raptor</h2>
  <p>Oggi e Prossimi sono sempre a un tocco. Il resto cambia posto secondo lo schermo.</p>
  {dove("In basso c’è la Barra di navigazione: Oggi, Prossimi, Sveglie e <strong>Naviga</strong>. In Naviga trovi ricerca, In arrivo, filtri ed etichette, report, progetti, modelli, guida e, con l’ingranaggio in alto, le Impostazioni.",
        "Sul PC i progetti e le sveglie stanno a sinistra, le schede e le Impostazioni in alto. <kbd>Ctrl</kbd> <kbd>K</kbd> apre la <strong>Barra comandi</strong>, che cerca, crea e porta ovunque. Dal telefono, in basso ci sono Oggi, Prossimi, Sveglie e Progetti; Impostazioni e Barra comandi sono nel menu ☰.")}
  <p>Sul telefono il menu <strong>☰</strong> accanto al titolo raccoglie le azioni sulla lista che stai guardando: ordinamento, selezione, modifica come testo, Registro attività.
  Su uno schermo largo almeno 1280 px, come un tablet, l’app mostra la stessa interfaccia del PC: valgono le indicazioni per il browser.</p>
  <div class="phones">{fig("telefono-naviga", "Naviga, nell’app.")}</div>
</section>

<h2 class="gruppo">Ogni giorno</h2>

<section id="scrivere">
  <h2>Aggiungere un task</h2>
  <p>Scrivi il task in una riga, come lo diresti: Raptor riconosce data, ora, progetto e il resto, e te li mostra mentre scrivi.</p>
  {dove("Tocca <strong>+</strong>: si apre l’Aggiunta rapida. Tenendolo premuto puoi trascinarlo nel punto della lista dove deve nascere il task: in quel giorno, in quella sezione o sotto quel task.",
        "Premi <kbd>N</kbd> o il <strong>+</strong>: si apre «Nuovo task». Da qui si creano anche eventi e sveglie.")}
  <p>Se una parola riconosciuta doveva restare nel titolo, <strong>toccala</strong>: torna testo.</p>
  <div class="cols largo"><div>{fig("barra", "Nuovo task, nel browser: sotto la riga c’è ciò che Raptor ha capito.")}</div>
  <div>{fig("telefono-aggiunta", "Aggiunta rapida, nell’app.")}</div></div>
  <h3>Le parole riconosciute</h3>
  <table><tr><th>Scrivi</th><th>Che cosa fa</th></tr>{syntax_rows}</table>
  <p>Allo stesso modo si scrivono <strong>eventi</strong> e <strong>sveglie</strong>: «evento venerdì dalle 10 alle 12 riunione», «sveglia alle 6:45 giorni feriali».
  Con il <strong>microfono</strong> puoi dettare; nel browser funziona con Chrome ed Edge. Se incolli più righe si apre <a href="#blocco">Scrivi in blocco</a>.</p>
</section>

<section id="task">
  <h2>Modificare e completare un task</h2>
  <p>Tocca un task per aprirlo e cambiarlo; tocca il quadratino per segnarlo fatto. Quasi sempre il messaggio in basso ha <strong>Annulla</strong>.</p>
  <div class="cols largo"><div>{fig("task", "Un task con tre sottotask, nel browser.")}</div>
  <div>{fig("telefono-task", "Lo stesso task nell’app.")}</div></div>
  <h3>Cambiare il titolo</h3>
  <p>Nel titolo valgono le stesse parole di quando lo crei: aggiungendo «domani alle 9 #lavoro» cambi data, ora e progetto; le etichette e le persone si aggiungono a quelle che ci sono.
  Un giorno scritto toglie l’ora e la ripetizione di prima, un’ora scritta toglie la ripetizione. Le parole che c’erano già restano nel titolo. Se cambi un campo anche a mano, vale quello che hai scelto a mano.</p>
  <h3>Rimandare</h3>
  <p>Un’ora dopo, stasera, domani o lunedì, senza aprire il selettore della data.</p>
  {dove("Scorri il task verso sinistra, oppure aprilo e tocca ☰.", "Apri il task e scegli in «Rimanda»; con il tasto destro c’è solo domani o lunedì. Sul telefono si può anche scorrere il task verso sinistra.")}
  <h3>Sottotask</h3>
  <p>Dividono un task in passi, anche con una data: «domani alle 10 provare la demo». Nelle liste vedi quanti sono fatti (1/3).</p>
  <ul>
    <li>Un sottotask può averne altri, fino a 4 livelli sotto il task in cima. Completando un task si completa tutto ciò che ha sotto.</li>
    <li>La freccia accanto al task apre e chiude i sottotask, solo per te e su tutti i tuoi dispositivi. Sul telefono c’è nei progetti e in In arrivo, sul PC ovunque.</li>
    <li>Per cambiare livello, in un progetto o in In arrivo, trascina la riga verso destra o sinistra. Nel menu del task ci sono anche «Sposta sotto un task…» e «Porta su di un livello».</li>
    <li>«Rendi i sottotask task singoli» li trasforma in task indipendenti.</li>
    <li>Se scrivi solo una data, il sottotask non si crea: tocca le parole riconosciute per usarle come nome.</li>
  </ul>
  <h3>Il resto del task</h3>
  <ul>
    <li><strong>Priorità</strong>: alta, media, bassa o nessuna. A parità di ora, i più importanti stanno sopra.</li>
    <li><strong>Etichette</strong>: raggruppano task di progetti diversi. Si ritrovano in <a href="#cerca">Filtri ed etichette</a>.</li>
    <li><strong>Note</strong>, che nell’app si chiamano <strong>Descrizione</strong>, e con un server <strong>allegati</strong>: foto e file.</li>
    <li><strong>Pomodoro</strong>: 25 minuti di lavoro e 5 di pausa, con il conto alla rovescia in basso. Il tempo resta sul task.</li>
    <li><strong>Data, ripetizione e promemoria</strong>: nella <a href="#quando">prossima sezione</a>. <strong>Dipende da</strong>: in <a href="#gantt">Dipendenze e Gantt</a>. <strong>Persone e commenti</strong>: in <a href="#insieme">Lavorare insieme</a>.</li>
  </ul>
</section>

<section id="quando">
  <h2>Date, ripetizioni e promemoria</h2>
  <p>La <strong>data</strong> dice quando vuoi fare il task, la <strong>Scadenza</strong> entro quando va fatto. I promemoria ti avvisano.</p>
  <div class="cols"><div>
  <ul>
    <li><strong>Data e ora</strong>: scegli un giorno pronto, come Domani, o uno sul calendario. L’ora è facoltativa e la ✕ la toglie. Sul telefono si sceglie con l’orologio o con la tastiera; con il mouse si scrive o si prende da un elenco.</li>
    <li><strong>Durata</strong>: quanto dura il task; si vede nel <a href="#calendario">calendario a ore</a>.</li>
    <li><strong>Inizio</strong>: per un lavoro di più giorni, da usare con il <a href="#gantt">Gantt</a>.</li>
    <li><strong>Scadenza</strong>: l’ultimo giorno utile, separato dalla data.</li>
    <li><strong>Ripeti</strong>: ogni giorno, nei giorni feriali, ogni due settimane, il primo del mese… Segnando fatto il task si passa alla data successiva e i sottotask ripartono da fare.</li>
  </ul>
  <h3>Promemoria</h3>
  <p>Un task nuovo con un’ora ha già una <strong>notifica</strong> a quell’ora: se non la vuoi, toglila con la ✕. Puoi aggiungerne quanti ne servono, all’ora del task, un po’ prima o a una data e un’ora precise.
  Togliendo l’ora al task spariscono gli avvisi che la seguono; quelli a un’ora precisa restano. Dalla notifica puoi segnare il task fatto o rimandare l’avviso di 10 minuti.</p>
  <p>Un promemoria può essere anche una <strong>sveglia</strong>: suona a schermo intero, ma solo sul telefono con l’app.</p>
  </div><div>{fig("telefono-quando", "Data, ora e ripetizione, nell’app.", 300)}</div></div>
  <h3>Promemoria per luogo {APP}</h3>
  <p>L’app può avvisarti quando arrivi in un posto o quando te ne vai. Apri <strong>Luogo</strong> nel task: quando sei lì tocca <strong>+ Qui</strong> per salvarlo, poi lo ritrovi nell’elenco.
  Serve la posizione «sempre consentita». Dal browser il luogo si può scrivere, ma ad avvisare è l’app.</p>
</section>

<section id="oggi">
  <h2>Oggi e Prossimi</h2>
  <p><strong>Oggi</strong> è la giornata: la prossima sveglia, gli eventi, i task in ritardo, quello da fare <strong>Adesso</strong> e poi gli altri. «Sposta a oggi» porta a oggi tutti i ritardi.
  <strong>Prossimi</strong> mostra tutti i giorni da domani, anche quelli vuoti, e aggiunge altri giorni mentre scorri. I task senza data si trovano in Oggi, nei progetti e in In arrivo. Tocca un giorno nel calendario per vedere solo quello. Sul telefono puoi passare, in alto, dalla settimana al mese.</p>
  {fig("oggi", "Oggi sul PC: a destra il mese, dove si trascinano i task da un giorno all’altro.")}
  <div class="cols largo"><div>{fig("prossimi", "Prossimi sul PC.")}</div><div>{fig("telefono-oggi", "Oggi nell’app.")}</div></div>
  <p>Sul PC i task senza data stanno sotto il mese, nella riga «Senza data»: trascinali su un giorno per pianificarli.</p>
  <h3>Ordinare a mano</h3>
  <p>L’ordinamento <strong>Automatico</strong> segue data, ora e priorità. <strong>Trascinando</strong> un task lo metti dove vuoi e la vista passa a <strong>Manuale</strong>. Vale per Oggi, Prossimi, i progetti e i sottotask.</p>
  {dove("☰ › Ordinamento. Per i sottotask, nel menu ☰ del task.", "Sul PC, «Ordinamento» in alto. Sul telefono, ☰ › Ordinamento.")}
  <ul>
    <li>Tornando ad Automatico l’ordine a mano non si perde: ricompare rimettendo Manuale.</li>
    <li>Trascinato in un altro giorno, un task ne prende la data; in un’altra sezione, ci entra. I ritardi di Oggi non si riordinano: si portano su un giorno.</li>
    <li>In Manuale un task nuovo entra prima del primo che verrebbe dopo di lui per data, ora e priorità; gli altri restano fermi. I sottotask, in Automatico, tengono l’ordine in cui li hai messi.</li>
    <li>In un progetto condiviso l’ordine è lo stesso per tutti e chi ha la sola lettura non lo cambia. L’ordine di Oggi e Prossimi e la scelta fra Automatico e Manuale sono solo tuoi, su tutti i tuoi dispositivi.</li>
    <li>Con un server non ancora aggiornato c’è solo Automatico.</li>
  </ul>
</section>

<section id="calendario">
  <h2>Calendario, eventi e sveglie</h2>
  <p>Il calendario a ore mostra task ed eventi nella giornata. Gli <strong>eventi</strong> sono appuntamenti che non si spuntano; le <strong>sveglie</strong> suonano senza essere legate a un task.</p>
  <h3>Calendario a ore</h3>
  {dove("In Oggi e Prossimi tocca il calendario accanto al titolo; toccalo di nuovo per tornare all’elenco.",
        "In Oggi e Prossimi, sul PC, <kbd>Ctrl</kbd> <kbd>K</kbd> › «Calendario a ore»; per uscire c’è <strong>Elenco</strong>, o <strong>Agenda</strong> in Prossimi. Dal telefono, il calendario accanto al titolo.")}
  <p>In un progetto, in In arrivo e in un filtro è la vista <strong>Calendario</strong>.</p>
  {fig("calendario", "La settimana a ore di un progetto, sul PC.")}
  <ul>
    <li>Scegli giorno, 3 giorni o settimana; sul PC anche il mese. Sul telefono la settimana c’è con lo schermo in orizzontale; Oggi mostra solo il giorno.</li>
    <li>Un task alle 9:00 che dura 90 minuti occupa fino alle 10:30; senza durata ne occupa 15 nella griglia. In alto stanno task senza ora, durate in giorni e scadenze. La linea tratteggiata è una sveglia.</li>
    <li>Trascina un blocco per spostarlo, o il suo bordo in basso per cambiarne la durata; con il dito tienilo prima premuto. Di una ricorrenza si sposta solo quella volta.</li>
    <li>Clicca uno spazio libero per creare un task a quell’ora; con il dito tienilo premuto. I task senza data sono sotto «Senza data»: sul PC si trascinano su un giorno, sul telefono si toccano con <strong>Pianifica</strong>.</li>
    <li>Da <strong>Visualizza</strong> mostri le ripetizioni future e i task completati, e nascondi i calendari collegati.</li>
  </ul>
  <h3>Eventi</h3>
  <p>Hanno inizio e fine, luogo, colore, ripetizione e promemoria. Si creano scrivendo «evento …».</p>
  {dove("Anche da + › menu [+] › Evento.", "Anche con <kbd>E</kbd> o da Nuovo task › Evento.")}
  <p>Quando cambi o elimini un evento che si ripete scegli se vale per quella volta, da lì in poi o per tutta la serie. Se sposti il giorno di tutta la serie, le altre volte si spostano insieme;
  con una ripetizione che non lo permette, come «giorni feriali», si sposta solo quella volta. Se in Progetto scegli un progetto condiviso, lo vedono anche le altre persone.</p>
  <p>Per vedere qui gli eventi di Google, Outlook e altri, vedi <a href="#integrazioni">Calendari esterni e integrazioni</a>.</p>
  <h3>Sveglie</h3>
  <div class="cols"><div>
  <p>Hanno ora, nome e giorni in cui ripetersi; puoi saltare solo la prossima. Suonano <strong>sul telefono con l’app</strong>, a schermo intero, anche ad app chiusa, senza rete e in silenzioso. Quando suona puoi posticiparla.</p>
  {dove("Scheda Sveglie, poi +.", "Sul PC <kbd>A</kbd> o la barra a sinistra; dal telefono la scheda Sveglie. Il browser le prepara, ma non suona.")}
  </div><div>{fig("telefono-sveglie", "Sveglie, nell’app.", 260)}</div></div>
</section>

<h2 class="gruppo">Organizzare</h2>

<section id="progetti">
  <h2>Progetti</h2>
  <p>Un progetto raccoglie i task di uno stesso lavoro. Quelli senza progetto finiscono in <strong>In arrivo</strong>, da smistare quando vuoi.</p>
  {dove("Naviga › Nuovo progetto.", "Sul PC il + accanto a «Progetti», a sinistra; dal telefono Progetti › Nuovo progetto.")}
  <p>Si crea anche scrivendo <code>#nome</code> in un task nuovo.</p>
  <h3>Scegliere la vista</h3>
  <p>Un progetto si guarda come <strong>Elenco</strong>, <strong>Kanban</strong>, <strong>Gantt</strong> o <strong>Calendario</strong>. Uno nuovo parte da Elenco e Raptor ricorda la scelta su tutti i dispositivi.
  In un progetto condiviso la vista è la stessa per tutti e la cambia chi può scrivere; con la sola lettura la cambi solo per te, su quel dispositivo.</p>
  <h3>Sottoprogetti</h3>
  <p>Un progetto può stare dentro un altro, fino a 5 livelli: scegli «Dentro a» in Modifica progetto, oppure trascinalo sul centro di un altro. Lasciandolo sopra o sotto cambi solo l’ordine.
  Sul PC si trascina nella barra a sinistra; sul telefono prima si tocca Menu del progetto › Riordina i progetti.
  Chi vede il progetto madre vede anche i figli.</p>
  <h3>Il menu del progetto</h3>
  {dove("Dentro il progetto, ☰ › Menu del progetto; in Naviga, la pressione lunga sul progetto.", "Sul PC ☰ accanto al nome, o il tasto destro. Dal telefono ☰, o la pressione lunga sul progetto.")}
  <ul>
    <li><strong>Modifica progetto</strong>: nome, colore, progetto madre, vista, stato, obiettivo e descrizione.</li>
    <li><strong>Preferito</strong>: lo mette in cima. <strong>Duplica</strong>: ne fa una copia.</li>
    <li><strong>Archivia</strong>: lo nasconde da elenchi, calendario e promemoria finché non lo ripristini.</li>
    <li><strong>Elimina</strong>: lo sposta nel cestino con task, sezioni e sottoprogetti. Si recupera per 30 giorni.</li>
  </ul>
  <p>Archiviati e cestino, quando non sono vuoti, sono in fondo all’elenco dei progetti.</p>
  <h3>Modelli</h3>
  <p>Con <strong>Da un modello</strong> parti da un progetto già pronto: evento, trasloco, sprint, inserimento di una persona o lancio di un prodotto. Scegli il giorno di partenza e le date si adattano.
  <strong>Salva come modello</strong>, nel menu del progetto, conserva un progetto tuo; funziona anche senza server. Nella pagina dei modelli puoi farlo con <strong>Crea un modello</strong>.</p>
</section>

<section id="sezioni">
  <h2>Sezioni e Kanban</h2>
  <p>Le sezioni dividono un progetto in gruppi: nell’Elenco una sotto l’altra, nel Kanban come colonne. Un progetto nuovo non ne ha; se ne possono aggiungere fino a 20.</p>
  {fig("kanban", "Kanban di un progetto condiviso: il lucchetto indica un task che ne aspetta un altro.")}
  <ul>
    <li><strong>Aggiungere</strong>: «Aggiungi sezione» in fondo all’Elenco, il menu ☰ di un’altra sezione, o <code>/</code> nell’Aggiunta rapida.</li>
    <li><strong>Spostare</strong>: trascina l’intestazione per cambiare l’ordine, o un task per metterlo in un’altra sezione. Con il dito serve prima la pressione lunga.</li>
    <li><strong>Comprimere</strong>: la freccia chiude la sezione solo per te. Un task lasciato su una sezione chiusa ci entra in fondo.</li>
    <li><strong>Archiviare o eliminare</strong>: dal menu ☰ della sezione. Archiviandola i suoi task diventano fatti, eliminandola si eliminano con lei; in tutti e due i casi c’è Annulla. Quelle archiviate si ripristinano da «Sezioni archiviate», in fondo all’Elenco.</li>
    <li><strong>Portarla altrove</strong>: il menu ☰ la sposta con i suoi task in un altro progetto.</li>
  </ul>
  <p>I task senza sezione stanno in cima, o nella prima colonna del Kanban. <strong>Fatti</strong>, in fondo all’Elenco, mostra i completati.</p>
  <h3>Limiti e regole</h3>
  <p>Dal menu ☰ di una sezione puoi mettere un limite di task e delle regole che scattano quando un task ci entra: cambiare stato, data, priorità, avviso, sottotask, etichette o persone.
  Una sezione può anche raccogliere da sola i task in ritardo o di oggi.</p>
  <h3>Corsie {SERVER}</h3>
  <p>In un progetto condiviso, <strong>Corsie per persona</strong> dà al Kanban una riga per ciascuno: trascinando un task nella corsia di un altro glielo assegni.</p>
</section>

<section id="gantt">
  <h2>Dipendenze e Gantt</h2>
  <p>Servono quando un lavoro può cominciare solo dopo un altro.</p>
  <p>Apri un task e in <strong>Dipende da</strong> scegli quelli da fare prima. Finché sono aperti il task ha un lucchetto e la scritta «Dopo …»; quando chiudi l’ultimo, Raptor ti dice che cosa può partire.</p>
  <p>La vista <strong>Gantt</strong> del progetto mostra una barra per task, dall’inizio alla fine, e una freccia per ogni dipendenza. Una freccia è rossa se un task comincia prima che finisca quello da cui dipende.</p>
  {fig("gantt", "Gantt: prima la bozza, poi i testi, poi la revisione.")}
  <ul>
    <li>Trascina una barra per spostarla, un bordo per cambiare la durata, il pallino su un altro task per collegarli.</li>
    <li>Tocca un giorno per pianificare un task senza data.</li>
    <li>Se sposti un task più avanti, quelli che ne dipendono lo seguono. C’è Annulla.</li>
  </ul>
</section>

<section id="cerca">
  <h2>Cercare, filtri ed etichette</h2>
  <p>La ricerca trova le parole nei titoli e nelle note. I filtri raccolgono i task con le stesse caratteristiche, e si possono salvare.</p>
  {dove("La lente in alto, o Naviga › Cerca. Filtri ed etichette sono in Naviga.", "La lente in alto o <kbd>/</kbd>. «Filtri ed etichette» sul PC è fra le schede in alto, dal telefono dentro la lente; <kbd>Ctrl</kbd> <kbd>K</kbd> cerca task e progetti da ogni vista.")}
  <p>In <strong>Filtri ed etichette</strong> ci sono i filtri pronti (in ritardo, settimana, priorità alta…), le etichette e i tuoi filtri, uguali su tutti i tuoi dispositivi.
  Di un filtro tuo scegli nome, colore, descrizione e ordine, se è preferito, e se vederlo come Elenco, Bacheca o Calendario.</p>
  <h3>Che cosa scrivere in una ricerca o in un filtro</h3>
  <table><tr><th>Scrivi</th><th>Trova</th></tr>{filter_rows}</table>
  <p>Nei nomi <code>*</code> sta per qualsiasi testo e <code>\\</code> protegge spazi e simboli, come in <code>%casa\\ mia</code>.</p>
  <p>I task completati non compaiono fra i risultati: si aprono con «Cerca nei completati», o scrivendo <code>fatti</code>.</p>
</section>

<section id="blocco">
  <h2>Modificare più task insieme</h2>
  <p>Puoi scegliere più task e cambiarli con un’azione sola, oppure scriverli tutti come testo.</p>
  <h3>Selezionare</h3>
  {dove("Pressione lunga su un task, poi tocca gli altri. Oppure ☰ › Seleziona più task, e tocca quelli che vuoi.", "Sul PC <kbd>Ctrl</kbd> clic su ogni task. Dal telefono, la pressione lunga.")}
  <p>La barra che compare agisce su tutti i task scelti: li segna fatti, ne cambia data, progetto o priorità, li elimina. «Testo» li apre come testo.</p>
  <h3>Modifica come testo</h3>
  <p>I task della lista diventano righe da correggere a mano. Prima di applicare, Raptor mostra che cosa cambia; dopo c’è Annulla.</p>
  {dove("☰ › Modifica come testo.", "Sul PC <kbd>T</kbd>. Dal telefono ☰ › Modifica come testo.")}
  {fig("blocco", "I task di un progetto come testo.")}
  <pre><code>[ ] Testi delle pagine prodotto | 2026-12-14 #Sito_web {{t-…}}
  [x] Raccogliere le foto
[~] Bozza della home page</code></pre>
  <ul>
    <li>A sinistra di <code>|</code> c’è il titolo; a destra data, ripetizione, promemoria, priorità e progetto. Quello che cancelli si toglie dal task.</li>
    <li><code>[x]</code> è fatto, <code>[~]</code> è in corso. Una riga rientrata è un sottotask.</li>
    <li>Il codice fra graffe lega la riga al suo task: non toglierlo, o ne nasce uno nuovo.</li>
  </ul>
  <h3>Scrivi in blocco</h3>
  <p>Per creare tanti task nuovi: uno per riga, con le stesse parole dell’Aggiunta rapida. Si apre anche incollando più righe quando aggiungi un task.</p>
  {dove("+ › menu [+] › Scrivi in blocco.", "Impostazioni › Organizza › Scrivi in blocco, o la Barra comandi.")}
</section>

<section id="registro">
  <h2>Settimana e Registro attività</h2>
  <p><strong>La tua settimana</strong> riassume i task fatti giorno per giorno, i giorni di fila, i progetti e il tempo dei pomodori.
  Il <strong>Registro attività</strong> dice che cosa è stato creato, modificato, completato o eliminato, quando e da dove, con il prima e il dopo.</p>
  {dove("Naviga › Report. Il Registro è anche nel menu ☰ di Oggi, di Prossimi e dei progetti.", "Impostazioni › Organizza, o la Barra comandi. Sul PC <kbd>S</kbd> apre la settimana. Dal telefono il Registro è anche nel menu ☰ di Oggi, di Prossimi e dei progetti.")}
  {fig("registro", "Registro attività.", 640)}
  <p>Il Registro si filtra per tipo e si scarica in CSV, per Excel, o come testo. Con un server si conserva per un anno; senza, resta sul telefono.</p>
</section>

<h2 class="gruppo">Insieme</h2>

<section id="insieme">
  <h2>Lavorare insieme {SERVER}</h2>
  <p>Ognuno ha i suoi task; i progetti si condividono con le persone dello stesso server.</p>
  <h3>Condividere un progetto</h3>
  <p>Dal menu del progetto scegli <strong>Condividi</strong>, aggiungi una persona o un team e decidi che cosa può fare:</p>
  <table><tr><th>Permesso</th><th>Che cosa può fare</th></tr>{rows(ROLES)}</table>
  <p>Se una persona ha più permessi, vale il più alto; accanto al nome c’è scritto se le viene da un team o dal progetto padre.</p>
  <p>Chi è stato aggiunto di persona può lasciare il progetto: menu del progetto › Persone › <strong>Lascia</strong>. Chi non vede più il progetto non resta fra gli assegnati dei suoi task.</p>
  {fig("condividi", "Le persone di un progetto e i loro permessi.")}
  <h3>Team</h3>
  <p>Un team è un gruppo di persone con cui condividere in una volta sola. Chiunque ne crea uno da Impostazioni › Organizza › Team. Chi entra dopo vede subito i progetti del team, chi esce li perde, se non li vede anche da un’altra parte.</p>
  <h3>Assegnare un task</h3>
  <p>Scegli la persona nel task, o scrivi <code>+nome</code>: riceve una notifica. I promemoria sono personali: ognuno aggiunge i suoi, anche con la sola lettura. Tutti nel progetto li vedono, ma li cambia solo chi li riceve o chi li ha messi.</p>
  <h3>Commenti e storico</h3>
  <p>In fondo al task si commenta. Il commento arriva a chi ha creato il task e a chi è assegnato; con <code>@nome</code> avvisi un’altra persona del progetto. Lo storico dice chi ha cambiato che cosa.</p>
  <h3>Carico di lavoro</h3>
  <p>Quanti task aperti ha ciascuno: in ritardo, di oggi, entro 7 giorni e più avanti.</p>
  {dove("Naviga › Report › Carico di lavoro, o ☰ in un progetto condiviso.", "Impostazioni › Organizza › Carico di lavoro. In un progetto condiviso, sul PC le iniziali in alto, dal telefono ☰.")}
  <h3>Link senza account</h3>
  <p>Per chi non ha un utente: Condividi › Link crea un indirizzo in sola lettura o con scrittura, con password e scadenza facoltative. Lo revochi quando vuoi.</p>
  <h3>Notifiche via email</h3>
  <p>Impostazioni › Notifiche › Notifiche via email e calendari: task assegnati, commenti, menzioni, promemoria e il riepilogo del mattino.</p>
</section>

<h2 class="gruppo">Impostazioni e dati</h2>

<section id="impostazioni">
  <h2>Personalizzare Raptor</h2>
  <p>Avvisi e aspetto si regolano dalle Impostazioni.</p>
  {dove("Naviga › ingranaggio in alto.", "Sul PC l’ingranaggio in alto; dal telefono ☰ › Impostazioni.")}
  <h3>Notifiche</h3>
  {dove("Ogni riga dice se il permesso c’è; se manca, tocca <strong>Consenti</strong>. Con «Prova» arriva una notifica o una sveglia dopo 10 secondi.",
        "Accendi <strong>Notifiche su questo browser</strong>: arrivano anche a pagina chiusa. Va fatto su ogni browser che usi.")}
  <h3>Aspetto</h3>
  <ul>
    <li><strong>Tema</strong>: chiaro, scuro o automatico, come il dispositivo.</li>
    <li><strong>Dimensione del testo</strong>: quattro misure.</li>
    <li><strong>Raptor all’apertura</strong>: il saluto quando apri Raptor.</li>
    <li><strong>Vibrazione</strong>: per swipe, trascinamento e selezione, dove il dispositivo la prevede.</li>
    <li><strong>Barra di navigazione</strong> {APP}: scegli da 3 a 5 pulsanti, il loro ordine e la posizione del +. Naviga resta sempre.</li>
  </ul>
  <h3>Versione</h3>
  <p>In Sistema trovi la versione che stai usando e <strong>Novità</strong>, che apre le note delle versioni. Nell’app ci sono anche il controllo degli aggiornamenti e l’interruttore per quelli automatici.</p>
</section>

<section id="collegare">
  <h2>Collegare l’app a un server {APP}</h2>
  <p>Con un server ritrovi gli stessi task nel browser e sugli altri dispositivi, e puoi condividere i progetti.</p>
  <ol class="steps">
    <li>Apri <strong>Impostazioni › Account › Server</strong> e scrivi l’indirizzo, che comincia con <code>https://</code>.</li>
    <li>Scrivi <strong>utente e password</strong>. Se entri con SSO, apri Raptor nel browser, vai a Impostazioni › Integrazioni › Collega l’app Android, tocca <strong>Crea codice</strong> e incollalo nell’app.</li>
    <li>Tocca <strong>Collega</strong>. I task e i modelli che erano sul telefono passano al server.</li>
    <li>Con Android 17, se il server è nella tua stessa rete, <strong>consenti la rete locale</strong> quando Raptor lo chiede: senza, l’app non lo raggiunge. Se hai detto di no, tocca di nuovo Collega. Con il server già collegato, quando la sincronizzazione non riesce lo trovi in Impostazioni › Account.</li>
  </ol>
  <p>L’app continua a funzionare senza rete e sincronizza appena può. Per farlo subito tira giù l’elenco, o usa Impostazioni › Account › Sincronizzazione.</p>
  <h3>Scollegare</h3>
  <p>Impostazioni › Account › Server › <strong>Scollega</strong>. I task restano sul telefono; modelli, commenti e allegati restano sul server.</p>
  <h3>Passare a un altro account</h3>
  <p>Controlla che sia l’account giusto prima di collegarti: tornando a quello di prima, alcuni elementi possono risultare doppi.</p>
  <ul>
    <li>Quello che c’è sul telefono passa al nuovo account. Se sul server appartiene a un’altra persona, o al tuo account di prima, l’originale resta dov’è e tu ne ricevi una copia.</li>
    <li>I progetti condivisi che il nuovo account non vede si tolgono dal telefono, con le modifiche non ancora inviate. Un tuo task mai inviato che stava lì resta, senza progetto.</li>
    <li>Su un server nuovo e vuoto i progetti condivisi arrivano come tuoi.</li>
  </ul>
  <p>Alla fine l’app dice quanti elementi ha copiato e quanti ha tolto.</p>
</section>

<section id="integrazioni">
  <h2>Calendari esterni e integrazioni</h2>
  <p>Collegano Raptor ad altri programmi. Sono in Impostazioni › Integrazioni; senza un server c’è solo l’importazione.</p>
  <h3>Google, Outlook e CalDAV {SERVER}</h3>
  <p>Gli eventi vanno nei due sensi: quelli di fuori si vedono in Raptor e quelli creati in Raptor arrivano nel tuo calendario. CalDAV serve per iCloud, Nextcloud e simili.</p>
  <ol class="steps">
    <li>Tocca <strong>Collega</strong> accanto al servizio. Outlook e Google si collegano dal browser, non dall’app.</li>
    <li>Con <strong>Calendari…</strong> scegli quali seguire oltre al principale. Di ognuno puoi cambiare il colore o nasconderlo; un calendario nascosto non avvisa.</li>
    <li>In un evento, <strong>Calendario</strong> dice dove va. Se non scegli, va in quelli principali.</li>
  </ol>
  <p>Se il servizio non c’è, o leggi «Non attivi su questo server», chiedi a chi gestisce il server.</p>
  <h3>Inviti {SERVER}</h3>
  <p>In un evento di un calendario che spedisce inviti puoi aggiungere le persone con la loro email: invito e avvisi li manda quel calendario, non Raptor.
  Se l’invitato sei tu, in cima all’evento rispondi <strong>Sì</strong>, <strong>Forse</strong> o <strong>No</strong> ed entri nella riunione dal suo link; per rispondere serve la rete.
  La riunione di un altro non si sposta: puoi cambiarne colore, progetto e promemoria. Quella che hai rifiutato non avvisa.</p>
  <h3>Calendari .ics {SERVER}</h3>
  <ul>
    <li><strong>Abbonamenti (.ics)</strong>: segui in sola lettura un calendario pubblicato, come le festività. Si aggiorna ogni ora.</li>
    <li><strong>Importa un file .ics</strong>: gli eventi del file diventano tuoi, senza gli invitati. Rifarlo non li raddoppia.</li>
    <li><strong>Link calendario</strong>: al contrario, un indirizzo segreto da aggiungere in un altro programma come calendario da Internet. Contiene gli eventi e i task con una data. Un nuovo link annulla quello di prima.</li>
  </ul>
  <h3>Task via email {SERVER}</h3>
  <p>Se il server ha una casella dedicata, scrivi o inoltra una mail da uno dei tuoi indirizzi: l’oggetto diventa il task, letto come nell’Aggiunta rapida, il testo diventa la nota e gli allegati restano sul task. In Impostazioni › Integrazioni › Task via email aggiungi i tuoi indirizzi.</p>
  <h3>Importare da Todoist</h3>
  <p>Impostazioni › Integrazioni › Importa da Todoist legge i file CSV esportati dai progetti; con un server può importare anche tutto l’account.
  Il progetto importato si apre in ordine Manuale: i task che c’erano già restano prima, quelli importati seguono con l’ordine del file.</p>
  <h3>Chiavi API e webhook {SERVER}</h3>
  <p>Per script e automazioni. Le <strong>chiavi API</strong> si creano da Impostazioni › Integrazioni › Chiavi API, in sola lettura o in scrittura, e si vedono una volta sola.
  I <strong>webhook</strong>, in Condividi › Webhook, chiamano un indirizzo quando cambia un task del progetto; li gestisce chi è admin del progetto.</p>
</section>

<section id="copia">
  <h2>Copia dei tuoi dati</h2>
  <p>Una copia ti protegge se perdi il telefono o cancelli qualcosa per sbaglio, e serve per portare i dati altrove. Si fa da Impostazioni › I tuoi dati, anche senza server.</p>
  <h3>Esportare</h3>
  <p>Impostazioni › I tuoi dati › <strong>Esporta i miei dati</strong> crea un file <code>.zip</code> con task, anche fatti, progetti, sezioni, eventi, sveglie, promemoria e modelli; con un server, anche commenti e allegati.
  Password, chiavi e collegamenti ad altri servizi non ci sono. Chi apre il file può leggere tutto: conservalo in un posto sicuro, fuori dal telefono.</p>
  <h3>Ripristinare</h3>
  <p>Impostazioni › I tuoi dati › <strong>Ripristina da una copia</strong> legge il file e mostra che cosa cambierà prima di farlo. Aggiunge quello che manca e non elimina nulla. Se si interrompe, ripetilo con lo stesso file.</p>
  <ul>
    <li><strong>Elementi cambiati nel frattempo</strong>, anche da altri: tornano come nella copia solo se lo scegli.</li>
    <li><strong>Progetti condivisi</strong>: quelli in sola lettura non si toccano; uno che non c’è più, o che non vedi più, torna come tuo.</li>
    <li><strong>Elementi che ora sono di un’altra persona</strong>: il suo resta com’è e tu ne ricevi uno nuovo.</li>
    <li><strong>Commenti</strong>: tornano quelli che mancano, con «(dal backup)» dopo il nome. Uno modificato dopo la copia resta com’è adesso.</li>
    <li><strong>Commenti e allegati nell’app senza server</strong>: restano nel file. Quando colleghi un server, ripeti il ripristino.</li>
    <li><strong>Copie vecchie</strong>: Raptor legge i formati da 1 a 6. In quelle precedenti alle sezioni le colonne del Kanban diventano sezioni, e i task senza progetto vanno in In arrivo.</li>
  </ul>
  <h3>Ripristinare e poi collegare un server</h3>
  <p>Vince il lavoro più recente:</p>
  <ul>
    <li>quello che sul server non c’è ancora arriva tutto;</li>
    <li>quello che c’è già resta com’è, salvo ciò che hai modificato sul telefono dopo il ripristino. Se un elemento era già sul telefono quando hai ripristinato, vince la versione cambiata per ultima, e il ripristino conta come un cambiamento;</li>
    <li>quello eliminato sul server resta eliminato. Il server lo ricorda per 180 giorni: ciò che è stato eliminato prima può tornare.</li>
  </ul>
</section>

<h2 class="gruppo">Aiuto</h2>

<section id="tasti">
  <h2>Gesti e scorciatoie</h2>
  <p>I gesti funzionano con il dito, nell’app e nel browser del telefono; i tasti con una tastiera, nel browser.</p>
  <h3>Con il dito</h3>
  <table><tr><th>Gesto</th><th>Che cosa fa</th></tr>{rows(GESTI)}</table>
  <h3>Con la tastiera {WEB}</h3>
  <table><tr><th>Tasti</th><th>Azione</th></tr>{shortcut_rows}</table>
  <p>Sul PC il tasto destro apre le azioni di task, sezioni, progetti, eventi, sveglie e giorni.</p>
</section>

<section id="problemi">
  <h2>Problemi frequenti</h2>
  <p>Tocca una domanda per leggere la risposta.</p>
  <h3>Nell’app</h3>
  <details><summary>La sveglia non suona</summary>
    <p>In Impostazioni › Notifiche, «Sveglie e promemoria esatti» e «Sveglia a schermo intero» devono essere consentiti. Con Prova › Sveglia suona dopo 10 secondi. Le sveglie suonano solo sul telefono, non nel browser.</p></details>
  <details><summary>I promemoria non arrivano</summary>
    <p>In Impostazioni › Notifiche controlla che le notifiche siano consentite, poi prova con Prova › Notifica.</p></details>
  <h3>Nel browser</h3>
  <details><summary>Il browser dice «La connessione non è privata»</summary>
    <p>Il server usa un certificato creato da sé. Puoi proseguire con <em>Avanzate › Procedi</em>, ma le notifiche del browser restano spente: serve un certificato valido, che installa chi gestisce il server (vedi <a href="#configurare">Configurare</a>).</p></details>
  <details><summary>Le notifiche nel browser non arrivano</summary>
    <p>In Impostazioni › Notifiche accendi «Notifiche su questo browser» e consentile per il sito. Servono HTTPS e un certificato valido. L’app Android non ne ha bisogno.</p></details>
  <details><summary>Ho dimenticato la password</summary>
    <p>Con SSO vale la password del tuo provider. Per un account locale chiedi a chi gestisce il server (vedi <a href="#utenti">Utenti e accessi</a>).
    Quando la password cambia, browser e app collegati si scollegano, e le chiavi API e il link del calendario vanno creati di nuovo.
    Se qualcuno era entrato nel tuo account, controlla anche i calendari collegati, gli indirizzi per i task via email e il tuo: quelli restano.</p></details>
  <h3>Con altre persone</h3>
  <details><summary>Non vedo un progetto che mi hanno condiviso</summary>
    <p>Sincronizza: nell’app tira giù l’elenco, nel browser riapri la pagina. Se manca ancora, chiedi a chi l’ha condiviso di controllare il tuo nome utente.</p></details>
  <details><summary>«+nome» resta nel titolo invece di assegnare</summary>
    <p>La persona deve vedere il progetto del task. Se il progetto non è condiviso, o il nome non corrisponde a nessuno, il testo resta nel titolo.</p></details>
  <details><summary>Ho sbagliato una modifica a tanti task</summary>
    <p>Subito dopo c’è Annulla. Più tardi, il <a href="#registro">Registro attività</a> mostra il prima e il dopo di ogni modifica.</p></details>
</section>

<h2 class="parte" id="server">Gestire un server</h2>
<p class="parteP">Da qui in poi la guida è per chi installa Raptor e lo tiene acceso.</p>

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
    <li><strong>Apri l’indirizzo</strong> che lo script stampa alla fine (es. <code>https://192.168.1.20:8443</code>). Al primo avvio la pagina chiede di creare l’account amministratore.</li>
    <li><strong>Aggiungi le persone</strong> da Impostazioni › Sistema › Utenti (account o invito con link) oppure attiva l’SSO.</li>
  </ol>
  <p><strong>Con l’immagine pronta</strong> (Portainer, Unraid…): <code>image: ghcr.io/ranzaware/raptor:latest</code> al posto di <code>build</code>,
  le variabili di <code>.env.example</code> (almeno <code>SESSION_SECRET</code>) e un volume su <code>/app/data</code>.
  Dietro un reverse proxy che fa già HTTPS, puntalo alla porta <code>3000</code> e imposta <code>TRUST_PROXY=1</code>.</p>
</section>

<section id="configurare" class="it">
  <h2>Configurare</h2>
  <p>Le scelte del server stanno nel file <code>.env</code>, commentato riga per riga. Dopo una modifica: <code>docker compose up -d</code>.</p>
  <table><tr><th>Variabile</th><th>Cosa fa</th></tr>{"".join(f"<tr><td><code>{E(a)}</code></td><td>{b}</td></tr>" for a, b in ENV)}</table>
  <h3>Attivare Google, Outlook e CalDAV</h3>
  <p>Si fa una volta per tutto il server. Un amministratore apre Raptor nel browser, va in Impostazioni › Integrazioni e tocca <strong>Configura</strong> accanto al servizio.
  Per Google e Outlook ci sono i passi da fare sul loro sito, l’indirizzo di ritorno da copiare e i campi per le chiavi, che Raptor prova prima di salvare; CalDAV si accende e basta.
  Google vuole che Raptor si apra con un nome di dominio pubblico, non con un indirizzo IP. Poi ognuno collega il suo account.</p>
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
  <p>Chi può entrare si decide in Raptor, con account e inviti, oppure con l’SSO che hai già.</p>
  <ul>
    <li><strong>Utenti</strong> (Impostazioni › Sistema › Utenti, solo nel browser e solo amministratori): crea un account, manda un invito (link valido 7 giorni, anche via mail con <code>SMTP_*</code>),
      disattiva o elimina. Un utente eliminato perde i dati personali; i progetti che condivideva passano a un altro membro.</li>
    <li><strong>SSO</strong>: compila <code>OIDC_ISSUER</code>, <code>OIDC_CLIENT_ID</code>, <code>OIDC_CLIENT_SECRET</code> e registra sul provider il redirect
      <code>https://&lt;server&gt;:8443/auth/oidc/callback</code>. Il pulsante compare da solo nella pagina di accesso.
      <code>OIDC_AUTO_CREATE=false</code> fa entrare solo chi ha già un account.</li>
    <li><strong>Password dimenticata</strong>: un amministratore ne imposta una nuova da Impostazioni › Sistema › Utenti. Browser e app di quella persona si scollegano.</li>
    <li><strong>Statistiche e log</strong> (in Impostazioni › Sistema, solo nel browser e solo amministratori): chi usa Raptor e quanto, tempi ed errori del server, e se la configurazione basta. Si scarica in un file <code>.zip</code> di CSV, anche anonimo.</li>
    <li><strong>Chiavi API</strong> e <strong>webhook</strong>: ogni utente crea le sue chiavi per <code>/api/v1</code>; i webhook li gestisce chi è admin del progetto. L’API legge e modifica il primo anticipo personale nei campi <code>remind</code> e <code>remind_offset</code>. Il campo <code>text</code> e l’oggetto di una mail creano i promemoria come la barra.</li>
  </ul>
</section>

<section id="backup" class="it">
  <h2>Backup</h2>
  <p>Raptor copia ogni notte tutto il server. La copia dei dati di una persona sola è in <a href="#copia">Copia dei tuoi dati</a>.</p>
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
  <p>Riporta il server a un backup. Si fa dalla cartella di Raptor, con il nome del backup scelto (<code>ls backups</code>). Il database attuale non viene buttato:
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
    <li>Se cambia l’indirizzo, aggiorna <code>PUBLIC_URL</code> e, nell’app Android, Impostazioni › Account › Server.</li>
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
  <h2>Riferimenti tecnici</h2>
  <p>Porte, volumi e log, per chi deve integrare o controllare il server.</p>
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
