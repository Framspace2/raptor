package it.ranzaware.raptor

import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId

/**
 * Regole delle sveglie e dei promemoria, senza niente di Android: si provano
 * con i test JVM (src/test). Quelle delle sveglie sono le stesse di
 * backend/public/js/model.js (nextAlarm, daysLabel, alarmBody), perché devono
 * valere anche a interfaccia chiusa: i casi comuni ai due stanno in
 * backend/tests/casi-sveglie.json. Chi cambia una regola aggiunge lì il caso.
 */
object Rules {
    private val TIME = Regex("^\\d\\d:\\d\\d$")
    private val DOW = arrayOf("", "lun", "mar", "mer", "gio", "ven", "sab", "dom")

    /** Un promemoria più vecchio di così, trovato in ritardo, non si mostra. */
    const val MISSED_MS = 24 * 60 * 60_000L
    /** Fino a qui una sveglia in ritardo suona ancora; dopo, avviso senza suono. */
    const val RING_MS = 10 * 60_000L

    /** Istante di un'ora locale «2026-12-10T09:00» nel fuso dato, o null. */
    fun instant(local: String, zone: ZoneId): Long? = try {
        LocalDateTime.parse(local).atZone(zone).toInstant().toEpochMilli()
    } catch (e: Exception) { null }

    fun stamp(at: Long, zone: ZoneId): String =
        LocalDateTime.ofInstant(Instant.ofEpochMilli(at), zone).withSecond(0).withNano(0).toString()

    /** Prossima volta di una sveglia accesa dopo «after»; date serve se non si ripete. */
    fun next(time: String, days: String, date: String, skip: String, after: Long, zone: ZoneId): Long? {
        if (!TIME.matches(time)) return null
        val hm = try { LocalTime.parse(time) } catch (e: Exception) { return null }
        val at = { d: LocalDate -> d.atTime(hm).atZone(zone).toInstant().toEpochMilli() }
        if (days.isEmpty()) {
            val d = try { LocalDate.parse(date) } catch (e: Exception) { return null }
            return at(d).takeIf { it > after }
        }
        val skipped = skip.split(',').toSet()
        var d = Instant.ofEpochMilli(after).atZone(zone).toLocalDate()
        if (at(d) <= after) d = d.plusDays(1)
        repeat(60) {
            if (days.contains(d.dayOfWeek.value.toString()) && d.toString() !in skipped) return at(d)
            d = d.plusDays(1)
        }
        return null
    }

    fun daysLabel(days: String): String = when (val s = days.filter { it in '1'..'7' }.toSortedSet().joinToString("")) {
        "" -> "Una volta"
        "1234567" -> "Ogni giorno"
        "12345" -> "Giorni feriali"
        "67" -> "Fine settimana"
        else -> s.map { DOW[it - '0'] }.joinToString(" ")
    }

    fun alarmBody(time: String, days: String) = "Sveglia delle $time · ${daysLabel(days).lowercase()}"

    /** later: da programmare. missed: dovevano già suonare e non l'hanno fatto. */
    class Plan(val later: List<Reminders.Item>, val missed: List<Reminders.Item>)

    /**
     * Da «before» (l'archivio: quello che non ha ancora suonato) a «items»
     * (l'elenco nuovo). Un'ora locale si rilegge nel fuso di adesso. Un
     * promemoria passato conta come perso solo se era già in archivio: se non
     * c'è, ha già suonato oppure è nato con l'ora passata.
     */
    fun plan(before: List<Reminders.Item>, items: List<Reminders.Item>, now: Long, zone: ZoneId): Plan {
        val here = { i: Reminders.Item -> instant(i.local, zone)?.let { i.copy(at = it) } ?: i }
        val waiting = before.map(here).associateBy { it.id }
        // Sveglie ed eventi posticipati: l'interfaccia non li conosce, restano.
        val all = (items + before.filter { it.isSnoozed }).map(here).distinctBy { it.id }
        val later = mutableListOf<Reminders.Item>()
        val missed = mutableListOf<Reminders.Item>()
        for (i in all) {
            val old = waiting[i.id]
            val repeats = i.kind == "clock" && !i.isSnoozed && i.days.isNotEmpty()
            if (old != null && old.at <= now && old.at > now - MISSED_MS && !i.isTransient && (if (repeats) i.time == old.time else i.at <= now)) missed += old
            if (repeats) next(i.time, i.days, "", i.skip, now, zone)?.let { later += i.copy(at = it, local = stamp(it, zone)) }
            else if (i.at > now) later += i
        }
        return Plan(later, missed)
    }

    /**
     * Le sveglie del server al posto di quelle in archivio, tranne quelle con
     * modifiche del telefono non ancora inviate («al:…» in dirty): per loro
     * vale il telefono, anche quando lì la sveglia è spenta e quindi non c'è.
     */
    fun merge(local: List<Reminders.Item>, server: List<Reminders.Item>, dirty: Set<String>): List<Reminders.Item> =
        local.filter { it.kind != "clock" || it.isSnoozed || it.id in dirty } + server.filter { it.id !in dirty }
}
