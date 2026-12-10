---
documentLanguage: it
---

# Glossario

Un termine per voce: definizione, confine, un'ambiguità risolta. Si scrive qui nel momento in cui un termine si fissa. Il vocabolario di questo file vale per spec, issue, testi dell'interfaccia e nomi nel codice. Una voce solo se Raptor fissa un confine o un nome diverso dall'uso comune.

## Task
- Definizione: cosa da fare, che si segna fatta; può avere data, ora, progetto, priorità, sottotask, dipendenze e un promemoria.
- Confine: è da spuntare, non è un Evento (non si spunta) né una Sveglia (non ha titolo da completare).
- Evita: «attività», «todo», «compito» come nome dell'entità. Restano come sono il valore di stato `status: 'todo'` e il «Registro attività» (il log delle modifiche, non un Task).
- Ambiguità risolta: un sottotask è un Task con `parent_id`; i cicli su `parent_id` sono vietati dal server.

## Evento
- Definizione: appuntamento del calendario con inizio e fine (o tutto il giorno), luogo, colore, ripetizione e promemoria.
- Confine: compare in Oggi, Prossimi e nel calendario, ma non si segna fatto; non è un Task con un orario.
- Evita: «appuntamento» come nome di entità nel codice.
- Ambiguità risolta: un Evento si può condividere con un progetto condiviso; una Sveglia resta sempre personale.

## Sveglia
- Definizione: allarme a un'ora, con nome e giorni, senza Task collegato; suona a schermo intero solo nell'app Android.
- Confine: è un oggetto a sé; «sveglia» come tipo di promemoria di un Task è un'altra cosa (il promemoria del Task suona come sveglia).
- Evita: «allarme» nei testi dell'interfaccia.
- Ambiguità risolta: dal browser le Sveglie si creano e si modificano, ma non suonano.

## <term>
- Definizione:
- Confine: (è X, non Y)
- Evita: (sinonimi che Raptor non usa)
- Ambiguità risolta:
