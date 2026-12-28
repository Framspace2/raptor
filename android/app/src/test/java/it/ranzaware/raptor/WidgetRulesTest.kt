package it.ranzaware.raptor

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.time.LocalDate
import java.time.LocalDateTime

/** I dati hanno la forma di widgetData in model.js (provata in backend/tests/widget.test.js). */
class WidgetRulesTest {
    private val sabato = LocalDate.of(2026, 12, 26)
    private val dati = JSONObject("""{
      "version": 1, "clean": true,
      "tasks": {
        "mario": {"title": "Chiama Mario", "project": "Lavoro", "color": "#b15a3c", "due": "2026-12-26", "time": "18:00", "late": "2026-12-26T18:00", "occurrence": "m1"},
        "bolletta": {"title": "Pagare bolletta", "due": "2026-12-25", "time": "", "late": "2026-12-25T23:59", "occurrence": "b1"},
        "piante": {"title": "Acqua alle piante", "due": "2026-12-26", "time": "", "late": "2026-12-26T23:59", "occurrence": "p1", "next": ["2026-12-27", "2026-12-28", "2026-12-29"]},
        "report": {"title": "Report", "due": "2026-12-27", "time": "10:00", "late": "2026-12-27T10:00", "occurrence": "r1"},
        "figlio": {"title": "Bozza", "parents": ["report"], "occurrence": "f1"},
        "altrui": {"title": "Solo da leggere"}
      },
      "dates": {"2026-12-25": ["Ieri", "25 dic", "25 dic"], "2026-12-26": ["Oggi", "Ieri", "26 dic"], "2026-12-27": ["Domani", "Oggi", "Ieri"]},
      "days": [
        {"date": "2026-12-26", "items": [{"id": "bolletta"}, {"id": "e", "event": true, "title": "◷ Pranzo", "time": "13:00", "end": "2026-12-26T14:00"}, {"id": "mario"}, {"id": "piante"}],
          "upcoming": [{"id": "mario"}, {"id": "piante"}]},
        {"date": "2026-12-27", "items": [{"id": "bolletta"}, {"id": "mario"}, {"id": "piante"}, {"id": "report"}], "upcoming": [{"id": "report"}]},
        {"date": "2026-12-28", "items": [{"id": "bolletta"}, {"id": "mario"}, {"id": "piante"}, {"id": "report"}], "upcoming": []}
      ],
      "views": {
        "today": {"name": "Oggi"}, "upcoming": {"name": "Prossimi"},
        "project:p": {"name": "Lavoro", "items": [{"id": "report"}, {"id": "figlio", "depth": 1}, {"heading": "Vuota"}, {"heading": "Dopo"}, {"id": "altrui"}]},
        "filter:f": {"name": "Oggi", "days": [[{"id": "mario"}, {"id": "piante"}], [{"id": "report"}], []]}
      }
    }""")
    private fun righe(vista: String, quando: String = "2026-12-26T12:00", vararg spunte: JSONObject) =
        WidgetRules.rows(dati, vista, LocalDateTime.parse(quando), spunte.toList())
    private fun testo(r: JSONObject) = if (r.has("heading")) "# " + r.getString("heading") else
        listOf(r.getString("title"), r.getString("detail")).filter(String::isNotEmpty).joinToString(" | ")
    private fun spunta(task: String, volta: String, next: String = "") = JSONObject().put("task", task).put("occurrence", volta).put("next", next)

    @Test fun `Oggi mostra solo l'ora dei task di oggi, e i ritardi con il giorno`() {
        val r = righe("today")
        assertEquals(listOf("Pagare bolletta | Ieri", "◷ Pranzo | 13:00", "Chiama Mario | 18:00", "Acqua alle piante"), r.map(::testo))
        assertEquals(listOf(true, false, false, false), r.map { it.optBoolean("late") })
        assertEquals("Lavoro", r[2].getString("project"))
    }

    @Test fun `ora e giorno contano anche senza aprire l'app`() {
        // Alle 18:01 «Chiama Mario» è in ritardo e il pranzo è finito.
        val sera = righe("today", "2026-12-26T18:01")
        assertEquals(listOf("Pagare bolletta", "Chiama Mario", "Acqua alle piante"), sera.map { it.getString("title") })
        assertTrue(sera[1].getBoolean("late"))
        // Dopo mezzanotte.
        assertEquals(listOf("Pagare bolletta | 25 dic", "Chiama Mario | Ieri · 18:00", "Acqua alle piante | Ieri", "Report | 10:00"), righe("today", "2026-12-27T00:00").map(::testo))
        // Dati troppo vecchi, o di un giorno che deve ancora venire.
        assertEquals(emptyList<JSONObject>(), righe("today", "2026-12-29T00:00"))
        assertNull(WidgetRules.dayIndex(dati, sabato.minusDays(1)))
    }

    @Test fun `Prossimi ha un'intestazione per giorno, anche per quelli vuoti`() {
        val r = righe("upcoming")
        assertEquals(listOf("# Sabato, 26 dic · Oggi", "Chiama Mario | 18:00", "Acqua alle piante", "# Domenica, 27 dic · Domani", "Report | 10:00", "# Lunedì, 28 dic"), r.map(::testo))
        assertEquals(listOf(5), r.indices.filter { r[it].optBoolean("empty") })
    }

    @Test fun `un progetto ha sezioni, sottotask e il giorno di ogni task`() {
        val r = righe("project:p")
        assertEquals(listOf("Report | Domani · 10:00", "Bozza", "# Vuota", "# Dopo", "Solo da leggere"), r.map(::testo))
        assertEquals(1, r[1].getInt("depth"))
        assertTrue(r[2].getBoolean("empty"))
        assertFalse(r[3].has("empty"))
        assertFalse("senza occurrence non c'è il cerchio", r[4].has("occurrence"))
        assertEquals("Report | Oggi · 10:00", testo(righe("project:p", "2026-12-27T08:00")[0]))
    }

    @Test fun `una spunta toglie subito la riga, e i sottotask di chi si chiude`() {
        assertFalse(righe("today", spunte = arrayOf(spunta("mario", "m1"))).any { it.getString("title") == "Chiama Mario" })
        assertEquals(listOf("# Vuota", "# Dopo", "Solo da leggere"), righe("project:p", spunte = arrayOf(spunta("report", "r1"))).map(::testo))
        // Riaperto altrove dopo la spunta: i dati nuovi hanno un'altra volta, e vincono.
        assertEquals(4, righe("today", spunte = arrayOf(spunta("mario", "m0"))).size)
    }

    @Test fun `un ricorrente spuntato sparisce da Oggi, è domani in Prossimi e torna in Oggi il giorno dopo`() {
        val next = WidgetRules.next(dati, "piante", sabato)
        assertEquals("2026-12-27", next)
        assertEquals("2026-12-28", WidgetRules.next(dati, "piante", sabato.plusDays(1)))
        assertEquals("", WidgetRules.next(dati, "mario", sabato))
        val s = spunta("piante", "p1", next)
        assertFalse(righe("today", spunte = arrayOf(s)).any { it.getString("title") == "Acqua alle piante" })
        val prossimi = righe("upcoming", spunte = arrayOf(s))
        assertEquals(listOf("# Domenica, 27 dic · Domani", "Report | 10:00", "Acqua alle piante"), prossimi.map(::testo).subList(2, 5))
        assertFalse("la volta dopo si spunta solo con i dati nuovi", prossimi[4].has("occurrence"))
        val domani = righe("today", "2026-12-27T09:00", s).last { it.getString("title") == "Acqua alle piante" }
        assertEquals("", domani.getString("detail"))
        assertFalse(domani.getBoolean("late"))
        assertEquals(listOf("Chiama Mario"), righe("filter:f", spunte = arrayOf(s)).map { it.getString("title") })
    }

    @Test fun `i dati salvati dalla versione prima si vedono finché non si apre l'app`() {
        val vecchi = JSONObject("""{"days": [{"date": "2026-12-26", "count": 1, "items": [{"title": "Uno", "time": "09:00", "late": true}]}]}""")
        val r = WidgetRules.rows(vecchi, "today", sabato.atTime(12, 0), emptyList())
        assertEquals("Uno | 09:00", testo(r.single()))
        assertTrue(r[0].getBoolean("late"))
        assertFalse(r[0].has("occurrence"))
    }

    @Test fun `opacità della superficie`() {
        assertEquals(0x0023272e, WidgetRules.surface(true, 0))
        assertEquals(0xb323272e.toInt(), WidgetRules.surface(true, 70))
        assertEquals(0xffffffff.toInt(), WidgetRules.surface(false, 100))
    }
}
