package it.ranzaware.raptor

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.File
import java.time.ZoneId

class RulesTest {
    private val rome = ZoneId.of("Europe/Rome")
    private val ny = ZoneId.of("America/New_York")
    private val now = ms("2026-12-10T09:30")
    private fun ms(s: String, z: ZoneId = rome) = Rules.instant(s, z)!!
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
}
