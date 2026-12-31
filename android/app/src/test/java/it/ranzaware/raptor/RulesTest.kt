package it.ranzaware.raptor

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.time.ZoneId

class RulesTest {
    private val rome = ZoneId.of("Europe/Rome")
    private val ny = ZoneId.of("America/New_York")
    private val now = ms("2026-12-10T09:30")
    private fun ms(s: String, z: ZoneId = rome) = Rules.instant(s, z)!!
    @Test fun `il testo di un avviso è quello del giorno in cui si mostra, anche posticipato o salvato`() {
        val json = JSONObject("""{"id": "r", "at": 1, "body": "10 dic alle 23:55", "dated": {"2026-12-09": "Domani alle 23:55", "2026-12-10": "Oggi alle 23:55"}}""")
        val item = Rules.snoozed(emptyList(), Reminders.Item.from(Reminders.Item.from(json).toJson()), 2)
        val testo = { giorno: String -> item.text(java.time.LocalDate.parse(giorno)) }
        assertEquals(listOf("10 dic alle 23:55", "Domani alle 23:55", "Oggi alle 23:55", "10 dic alle 23:55"),
            listOf("2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11").map(testo))
        // Salvato da una versione precedente: resta il suo.
        assertEquals("Vecchio", Reminders.Item.from(JSONObject("""{"id": "r", "at": 1, "body": "Vecchio"}""")).text())
    }

    private fun task(at: String, id: String = "t") = Reminders.Item(id, ms(at), "Task", "", false, local = at)
    private fun clock(at: String, id: String = "al:a", days: String = "1234567") =
        Reminders.Item(id, ms(at), "Sveglia", "", true, "clock", at.takeLast(5), days, local = at)
    private fun list(o: JSONObject, k: String) = o.getJSONArray(k).let { a -> (0 until a.length()).map { a.getJSONObject(it) } }
    private fun ids(l: List<Reminders.Item>) = l.map { it.id }

    @Test
    fun `casi comuni con model_js`() {
        val casi = JSONObject(File("../../backend/tests/casi-sveglie.json").readText())
        for (o in list(casi, "next")) {
            val at = Rules.next(o.getString("time"), o.getString("days"), o.optString("date"), o.optString("skip"), ms(o.getString("after")), rome)
            assertEquals(o.getString("caso"), if (o.isNull("next")) null else o.getString("next"), at?.let { Rules.stamp(it, rome) })
        }
        for (o in list(casi, "body")) {
            assertEquals(o.getString("body"), Rules.alarmBody(o.getString("time"), o.getString("days")))
        }
    }

    @Test
    fun `al cambio di fuso resta l'ora locale, un posticipo resta l'istante`() {
        val list = listOf(task("2026-12-11T09:00"), task("2026-12-11T10:00", "p").copy(local = ""), clock("2026-12-11T07:00"))
        val later = Rules.plan(list, list, now, ny).later.associateBy { it.id }
        assertEquals(ms("2026-12-11T09:00", ny), later["t"]!!.at)
        assertEquals(ms("2026-12-11T10:00"), later["p"]!!.at)
        // A New York sono le 3:30 del 10: la sveglia delle 7 è oggi.
        assertEquals("2026-12-10T07:00", later["al:a"]!!.local)
    }

    @Test
    fun `dopo un riavvio si avvisa di quelli persi nelle ultime 24 ore`() {
        val list = listOf(task("2026-12-10T09:00"), task("2026-12-09T09:00", "vecchio"), clock("2026-12-10T07:00"),
            clock("2026-12-10T08:00", "al:una", ""), task("2026-12-10T09:00", "pomodoro"))
        val p = Rules.plan(list, list, now, rome)
        assertEquals(listOf("t", "al:a", "al:una"), ids(p.missed))
        assertEquals(listOf("al:a"), ids(p.later))
        assertEquals("2026-12-11T07:00", p.later[0].local)
    }

    @Test
    fun `dall'interfaccia non torna quello che ha già suonato, né chi nasce passato`() {
        val past = task("2026-12-10T09:00")
        assertEquals(0, Rules.plan(emptyList(), listOf(past), now, rome).missed.size)
        // Era alle 11, l'utente lo sposta alle 9: niente avviso.
        assertEquals(0, Rules.plan(listOf(task("2026-12-10T11:00")), listOf(past), now, rome).missed.size)
        // Tolto o fatto: non è più nell'elenco.
        assertEquals(0, Rules.plan(listOf(past), emptyList(), now, rome).missed.size)
        // Sveglia con l'ora cambiata: quella vecchia non conta più.
        val p = Rules.plan(listOf(clock("2026-12-10T07:00")), listOf(clock("2026-12-11T08:00")), now, rome)
        assertEquals(0, p.missed.size)
        assertEquals("2026-12-11T08:00", p.later[0].local)
    }

    @Test
    fun `i posticipati restano anche se l'interfaccia non li conosce`() {
        val s = clock("2026-12-10T09:40", "al:a" + Reminders.SNOOZED).copy(local = "")
        val p = Rules.plan(listOf(s), emptyList(), now, rome)
        assertEquals(listOf(s), p.later)
    }

    @Test
    fun `il server non copre le modifiche non ancora inviate`() {
        val local = listOf(task("2026-12-11T09:00"), clock("2026-12-11T07:00", "al:nuova"), clock("2026-12-11T07:00", "al:tolta"))
        val server = listOf(clock("2026-12-11T06:00", "al:spenta"), clock("2026-12-11T06:00", "al:altra"))
        assertEquals(listOf("t", "al:nuova", "al:altra"), ids(Rules.merge(local, server, setOf("al:nuova", "al:spenta"))))
    }

    @Test
    fun `aprire l'app senza rete non toglie le sveglie arrivate dal PC`() {
        // L'interfaccia ha una copia più vecchia: per lei «spenta» è accesa e «pc» non c'è.
        val ui = listOf(clock("2026-12-11T07:00", "al:spenta"), clock("2026-12-11T08:00", "al:mia"))
        val archive = listOf(clock("2026-12-11T06:00", "al:pc"), clock("2026-12-11T09:00", "al:mia"))
        val m = Rules.merge(ui, archive, setOf("al:mia"))
        assertEquals(listOf("al:mia", "al:pc"), ids(m))
        assertEquals("08:00", m[0].time)
    }

    @Test
    fun `spegnere una sveglia o eliminare un evento toglie anche il posticipo`() {
        val z = { id: String -> clock("2026-12-10T09:40", id + Reminders.SNOOZED).copy(local = "") }
        val before = listOf(z("al:a"), z("al:b"), z("ev:x:2026-12-10"), z("ev:xy:2026-12-10"))
        val p = Rules.plan(before, emptyList(), now, rome, off = setOf("al:a", "ev:x"))
        assertEquals(listOf("al:b#posticipa", "ev:xy:2026-12-10#posticipa"), ids(p.later))
    }

    @Test
    fun `la stessa ora non suona due volte se l'orologio torna indietro o cambia il fuso`() {
        val rang = listOf(clock("2026-12-10T09:30"), task("2026-12-10T09:00"))
        val back = ms("2026-12-10T09:29")
        assertEquals("2026-12-11T09:30", Rules.plan(rang, listOf(rang[0]), back, rome, rang).later[0].local)
        // A Roma sono le 9:30, a New York le 3:30: le 9 di là sono future.
        assertEquals(0, Rules.plan(emptyList(), listOf(rang[1]), now, ny, rang).later.size)
        // Una sveglia invece suona anche alle 9:30 di New York.
        assertEquals("2026-12-10T09:30", Rules.plan(emptyList(), listOf(rang[0]), now, ny, rang).later[0].local)
    }

    @Test
    fun `una volta saltata o tolta dai giorni non è persa`() {
        val old = clock("2026-12-10T07:00")
        val next = clock("2026-12-11T07:00")
        assertEquals(1, Rules.plan(listOf(old), listOf(next), now, rome).missed.size)
        assertEquals(0, Rules.plan(listOf(old), listOf(next.copy(skip = "2026-12-10")), now, rome).missed.size)
        assertEquals(0, Rules.plan(listOf(old), listOf(next.copy(days = "567")), now, rome).missed.size)
    }

    @Test
    fun `l'archivio di prima si legge ancora`() {
        val old = JSONObject("""{"id":"t","at":5,"title":"T","body":"","alarm":false,"kind":"task","time":"","days":"","skip":"","snooze":10}""")
        val i = Reminders.Item.from(old)
        assertEquals("", i.local)
        assertEquals(i.copy(local = "2026-12-10T09:00"), Reminders.Item.from(i.copy(local = "2026-12-10T09:00").toJson()))
    }

    @Test
    fun `una sveglia spostata di mezz'ora dopo aver suonato suona ancora`() {
        val rang = clock("2026-12-10T07:00")
        val n = ms("2026-12-10T07:05")
        val p = Rules.plan(listOf(clock("2026-12-11T07:00")), listOf(clock("2026-12-10T07:30")), n, rome, listOf(rang))
        assertEquals("2026-12-10T07:30", p.later[0].local)
    }

    @Test
    fun `una volta sola, con l'elenco nuovo arrivato un attimo dopo l'ora`() {
        val once = clock("2026-12-10T07:00").copy(days = "")
        val p = Rules.plan(listOf(once), emptyList(), once.at + 200, rome)
        assertEquals(listOf(once), p.missed)
        assertEquals(0, Rules.plan(listOf(once), emptyList(), once.at + 200, rome, off = setOf(once.id)).missed.size)
        assertEquals(0, Rules.plan(emptyList(), emptyList(), once.at + 200, rome, listOf(once)).missed.size)
    }

    // ── Più avvisi per task (#266) ───────────────────────────────
    private fun of(task: String, id: String, at: String, vararg with: String) =
        task(at, id).copy(task = task, reminders = listOf(id, *with))
    /** Come lo salvava la 0.6.1: l'id è quello del task e non c'è altro. */
    private fun saved061(at: String, id: String = "t", local: String = at) = Reminders.Item.from(JSONObject(
        """{"id":"$id","at":${ms(at)},"title":"T","body":"","alarm":false,"kind":"task","time":"","days":"","skip":"","snooze":10,"local":"$local"}"""))

    @Test
    fun `due avvisi dello stesso task sono due, da programmare e persi`() {
        val list = listOf(of("t", "a", "2026-12-10T09:00"), of("t", "b", "2026-12-10T09:20"), of("t", "c", "2026-12-10T10:00"), of("t", "d", "2026-12-10T11:00"))
        val p = Rules.plan(list, list, now, rome)
        assertEquals(listOf("a", "b"), ids(p.missed))
        assertEquals(listOf("c", "d"), ids(p.later))
        // Tolto uno, l'altro resta.
        assertEquals(listOf("d"), ids(Rules.plan(list, listOf(list[3]), now, rome).later))
    }

    @Test
    fun `l'avviso salva e rilegge task, promemoria e chi resta`() {
        val i = of("t", "a", "2026-12-10T10:00", "b").copy(stays = true)
        assertEquals(i, Reminders.Item.from(i.toJson()))
        assertEquals("", Reminders.Item.from(clock("2026-12-10T10:00").toJson()).task)
    }

    @Test
    fun `un avviso della 0_6_1 porta il task e resta programmato finché non si apre l'app`() {
        val old = saved061("2026-12-10T10:00")
        assertEquals("t", old.task)
        val p = Rules.plan(listOf(old), listOf(old), now, rome)
        assertEquals(listOf(old), p.later)
        assertEquals(0, p.missed.size)
    }

    @Test
    fun `un avviso della 0_6_1 perso o in arrivo suona una volta, con l'id del promemoria`() {
        val old = saved061("2026-12-10T09:00")
        val new = listOf(of("t", "a", "2026-12-10T09:00"), of("t", "b", "2026-12-10T10:00"))
        val p = Rules.plan(listOf(old), new, now, rome)
        assertEquals(listOf(old.copy(id = "a", reminders = listOf("a"))), p.missed)
        assertEquals(listOf("b"), ids(p.later))
        // Già suonato: non è più in archivio.
        assertEquals(0, Rules.plan(emptyList(), new, now, rome).missed.size)
        // Posticipato dalla 0.6.1: vale l'istante.
        val z = saved061("2026-12-10T09:10", local = "")
        assertEquals(listOf("a"), ids(Rules.plan(listOf(z), listOf(of("t", "a", "2026-12-10T09:10").copy(local = "")), now, rome).missed))
        // Stessa ora, un altro task: non è lui.
        assertEquals(0, Rules.plan(listOf(old), listOf(of("u", "x", "2026-12-10T09:00")), now, rome).missed.size)
    }

    @Test
    fun `scaduto e non ancora consegnato mentre un sync cambia gli id, suona una volta sola`() {
        val x = of("t", "f", "2026-12-10T09:30")
        val y = of("t", "y", "2026-12-10T10:00")
        // Id nuovo, e id scambiato: «f» passa all'altro promemoria del task.
        assertEquals(listOf("u"), ids(Rules.plan(listOf(x), listOf(of("t", "u", "2026-12-10T09:30")), now + 200, rome).missed))
        val swapped = listOf(of("t", "u", "2026-12-10T09:30"), of("t", "f", "2026-12-10T10:00"))
        for (before in listOf(listOf(x, y), listOf(y, x))) {
            val p = Rules.plan(before, swapped, now + 200, rome)
            assertEquals(listOf("u" to x.at), p.missed.map { it.id to it.at })
            assertEquals(listOf("f" to y.at), p.later.map { it.id to it.at })
            // Persi tutti e due: ognuno alla sua ora.
            assertEquals(listOf("u" to x.at, "f" to y.at), Rules.plan(before, swapped, y.at + 1, rome).missed.map { it.id to it.at })
            // Il primo aveva già suonato: non torna.
            assertEquals(0, Rules.plan(listOf(y), swapped, now + 200, rome, listOf(x)).missed.size)
        }
    }

    @Test
    fun `con l'orologio indietro non risuona nemmeno se l'avviso ha cambiato id`() {
        val back = ms("2026-12-10T08:59")
        for (rang in listOf(saved061("2026-12-10T09:00"), of("t", "a", "2026-12-10T09:00", "b"))) {
            val p = Rules.plan(emptyList(), listOf(of("t", "b", "2026-12-10T09:00"), of("t", "c", "2026-12-10T09:30")), back, rome, listOf(rang))
            assertEquals(listOf("c"), ids(p.later))
        }
    }

    @Test
    fun `Fatto spegne gli altri avvisi del task, non l'istante preciso di un ricorrente né gli altri task`() {
        val a = of("t", "a", "2026-12-10T09:00")
        val list = listOf(a, of("t", "b", "2026-12-10T10:00"), of("t", "c", "2026-12-10T11:00").copy(stays = true), of("u", "d", "2026-12-10T10:00"), clock("2026-12-11T07:00"))
        assertEquals(listOf("c", "d", "al:a"), ids(list.filterNot { Rules.ends(a, it) }))
        // Dalla notifica della 0.6.1, e da quella dell'istante preciso.
        assertEquals(listOf("c", "d", "al:a"), ids(list.filterNot { Rules.ends(saved061("2026-12-10T08:00"), it) }))
        assertEquals(listOf("d", "al:a"), ids(list.filterNot { Rules.ends(list[2], it) }))
        assertEquals(4, list.filterNot { Rules.ends(list[4], it) }.size)
    }

    @Test
    fun `posticipare da una notifica vecchia non toglie la volta nuova`() {
        val old = of("t", "a", "2026-12-10T09:00")
        val next = of("t", "a", "2026-12-10T12:00")
        val s = Rules.snoozed(listOf(next), old, now + 600_000)
        assertTrue(s.id != "a" && s.task == "t" && s.at == now + 600_000 && s.reminders.isEmpty())
        // L'interfaccia, che ha preso il posticipo, gli dà un id suo: suona una volta sola.
        val ui = s.copy(id = "b", reminders = listOf("b"))
        assertEquals(listOf("b", "a"), Rules.plan(listOf(next, s), listOf(ui, next), now, rome).later.map { it.id })
        // Senza una volta nuova, o già posticipato, prende il posto di prima.
        assertEquals("a", Rules.snoozed(emptyList(), old, now + 600_000).id)
        assertEquals("a", Rules.snoozed(listOf(old.copy(at = now, local = "")), old, now + 600_000).id)
    }
}
