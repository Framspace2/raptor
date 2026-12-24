# 0001 · Sottotask fino a 4 livelli

## Stato
Accettata, dicembre 2026. Decisioni A2 (#68) e A3 (#105), spec #116; si applica con i ticket #117 (regole e dati), #118 (albero in lista) e #119 (rientro).

## Contesto
Un sottotask era un task con `parent_id` su un livello solo: l'app non offriva il sottotask di un sottotask, e completamento, cambio di progetto ed eliminazione guardavano solo ai figli diretti. Il server invece accettava `parent_id` qualsiasi (sync, API v1, import), controllando solo i giri: nei DB già installati possono quindi esserci catene di ogni lunghezza.

Server e app si aggiornano da soli in momenti diversi: un APK vecchio parla con un server nuovo e viceversa, e i dati già salvati non si riscrivono a posteriori. Le regole sui task stanno in `backend/public/js/model.js`, condiviso da browser, app Android (anche senza server) e server.

## Decisione
- **Limite.** Fino a 4 livelli sotto la radice (`R → L1 → L2 → L3 → L4`), niente giri. Gli helper stanno in `model.js` (`level`, `descendants`, `canNest`, `reopenAncestors`, `settleProject`, `treeFixes`, `repairTree`, `byLevel`) e li usano `store.js`, `server.js`, `api-v1.js` e `db.js`.
- **Chi fa rispettare il limite.** Lo store (anche offline) rifiuta giri e quinto livello e appiattisce a L4 i discendenti di un ramo spostato sotto un nodo profondo. L'API v1 risponde `400` senza scrivere. Il sync non rifiuta mai: dopo `breakTaskLoops`, una passata sugli alberi toccati dall'invio appiattisce a L4, sotto l'antenato L3, chi è più in fondo, e porta tutti i discendenti nel `project_id` della radice; le righe corrette prendono un `rev` nuovo e tengono il loro `updated_at`. Ovunque un task cancellato non conta: i suoi figli sono radici, come nell'app.
- **Cascate.** Completare un task chiude tutti i discendenti (un ricorrente chiude senza avanzare); un ricorrente che avanza li riapre tutti; riaprire un task riapre i suoi antenati chiusi. Eliminare un task elimina tutto il ramo; anche `DELETE /api/v1/tasks/:id` diventa ricorsivo (salta i discendenti in sola lettura) e toglie le dipendenze (`deps`) verso i task eliminati. Le stesse riaperture valgono per `PATCH`/`POST …/done` dell'API v1 e per «fatto» dalle notifiche. Cambiare progetto alla radice lo cambia a tutto l'albero; cambiarlo a un sottotask lo stacca come radice con i suoi discendenti.
- **Riparazione dei dati salvati.** La voce 3 di `MIGRATIONS` spezza i giri già presenti (perde il padre chi chiude il giro) e appiattisce a L4 le catene più lunghe, senza eliminare task; la logica è copiata nella voce, non presa da `model.js`. Le righe corrette prendono `rev` e `updated_at` nuovi, così ogni dispositivo le riceve al sync successivo. La stessa voce aggiunge l'indice `tasks(parent_id)` per visitare gli alberi.
- **Stato «compresso» (ticket #118).** Comprimere un sottotask in lista è personale e sincronizzato: una tabella `task_collapsed(user_id, task_id, collapsed, updated_at, rev)` con chiave `(user_id, task_id)`, valida anche per chi ha sola lettura. «Riaperto» resta come riga con `collapsed = 0`, così arriva agli altri dispositivi; vince l'ultima scrittura per `updated_at`. `/api/sync` porta `collapsed` in entrambe le direzioni: un server vecchio lo ignora, e un client nuovo tiene lo stato solo in locale finché non lo riceve. L'ha creata #118 con la voce 4 di `MIGRATIONS`; questo ADR ne fissa la forma.
- **Forma di `tasks` e `/api/v1` invariata.** Le colonne di `tasks` e il payload di `/api/v1` non cambiano; `/api/sync` ottiene in più `collapsed`, in entrambe le direzioni, ignorato da server e client vecchi (vedi la voce «compresso» qui sopra).

## Conseguenze
- **APK o pagina vecchi con server nuovo.** Funzionano: mostrano un livello solo, e quello che scrivono passa dalla passata del sync, che rimette l'albero nelle regole. Un APK vecchio che cancella o completa un padre tocca solo i figli diretti: i nipoti restano aperti o vivi finché un client nuovo non agisce sul ramo.
- **APK nuovo con server vecchio.** Lo store applica le regole da solo; il server vecchio accetta gli alberi così come arrivano. Non c'è appiattimento lato server finché il server non si aggiorna, e alla migrazione 3 i dati si riparano.
- **Chi usa l'API v1.** `DELETE` su un padre ora elimina anche i discendenti; `POST`/`PATCH` con un `parent_id` oltre L4 ricevono `400`; `PATCH` del `project_id` di un sottotask lo stacca dal padre. Sono cambi di comportamento visibili agli script.
- **Correzioni silenziose.** L'appiattimento del sync non produce conflitti né errori: il client riceve la riga corretta e il registro attività la riporta.
- **Costo.** La passata del sync è lineare negli alberi toccati (radici memorizzate, ogni albero visitato una volta), anche con le catene lunghe dei dati vecchi.
- **Annullare.** La migrazione 3 non si annulla: i `parent_id` originali delle catene appiattite non si conservano.
