---
name: note-di-versione
description: Scrive le note di una release di Raptor o alza a mano la versione base. Da usare quando si prepara una release del server o dell'app Android, si tocca docs/note-di-versione/ o serve un numero di versione preciso.
---

# Note di versione

## Che numero esce
`.github/scripts/prossima-versione.sh` legge i titoli delle PR: con `feat` o `!` esce la minore successiva, altrimenti la patch. Server (`v*`) e app (`android-v*`) hanno numeri separati.

La versione base si alza a mano solo per una maggiore o per un numero preciso, e vale solo se è più alta di quella calcolata:
- server: `version` in `backend/package.json` e nei due punti in testa a `backend/package-lock.json`;
- app: il valore di riserva di `versionName` in `android/app/build.gradle.kts`.

## Dove stanno le note
In `docs/note-di-versione/<tag>.md` (`v0.3.0.md` per il server, `android-v0.3.0.md` per l'app), nella PR che pubblica la release. Se il file non c'è, lo script divide da solo i titoli delle PR per tipo, senza introduzione.

## Formato
Le sezioni vuote si tolgono. L'ultima nota pubblicata è l'esempio da seguire.

```markdown
Due o tre frasi per chi usa Raptor: che cosa porta la versione e che cosa bisogna fare per aggiornare.

## Da fare per chi gestisce un server
- **Argomento:** che cosa fare, e che cosa succede se non lo si fa.

## Da sapere prima di aggiornare
- **Argomento:** che cosa cambia per chi usa Raptor senza che debba fare niente.

## Cosa cambia

### Modifiche incompatibili
- feat(server)!: cosa cambia

### Novità
- feat(web): cosa cambia

### Correzioni
- fix(android): cosa cambia

### Comportamenti diversi
- Che cosa fa adesso Raptor, e che cosa faceva prima.

<riga finale, diversa per server e app>

**Elenco completo**: https://github.com/ranzaWARE/raptor/compare/<tag precedente>...<tag>
```

Riga finale:
- server: ``App Android: [release android-vX.Y.Z](https://github.com/ranzaWARE/raptor/releases/tag/android-vX.Y.Z).``
- app: ``Scarica `raptor.apk` qui sotto e installalo sul telefono: Raptor ti avviserà quando sarà disponibile un aggiornamento.``

## Voci
- Una voce per ogni cambiamento che chi usa Raptor può notare, scritta per quella persona. Una PR può dare più voci.
- Niente autore né numero della PR: li copre l'elenco completo.
- `refactor`, `test` e `chore` senza effetti per chi usa Raptor restano fuori.
