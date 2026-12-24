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
    /** Due volte di una sveglia più vicine di così sono la stessa, con l'orologio corretto. */
    private const val SAME_MS = 60 * 60_000L
    /** Quanto può tardare Android a consegnare una sveglia già scattata. */
    private const val DELIVERY_MS = 60_000L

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
     * rung: quelli suonati da poco. Se l'orologio torna indietro, o si viaggia
     * verso ovest, la stessa ora non suona due volte.
     * off: sveglie («al:…») ed eventi («ev:…») spenti o eliminati, che non
     * tornano nemmeno se erano posticipati.
     */
    fun plan(before: List<Reminders.Item>, items: List<Reminders.Item>, now: Long, zone: ZoneId,
             rung: List<Reminders.Item> = emptyList(), off: Set<String> = emptySet()): Plan {
        val here = { i: Reminders.Item -> instant(i.local, zone)?.let { i.copy(at = it) } ?: i }
        val waiting = before.map(here).associateBy { it.id }
        val last = rung.associateBy { it.id }
        // Sveglie ed eventi posticipati: l'interfaccia non li conosce, restano.
        val snoozed = before.filter { b -> b.isSnoozed && off.none { b.id == it + Reminders.SNOOZED || b.id.startsWith("$it:") } }
        val all = (items + snoozed).map(here).distinctBy { it.id }
        val later = mutableListOf<Reminders.Item>()
        val missed = mutableListOf<Reminders.Item>()
        for (i in all) {
            val old = waiting[i.id]
            val done = last[i.id]
            if (i.repeats) {
                val following = { after: Long -> next(i.time, i.days, "", i.skip, after, zone) }
                // Quella volta c'è ancora, con l'ora, i giorni e i salti di adesso?
                if (old != null && old.at <= now && old.at > now - MISSED_MS && following(old.at - 1) == old.at) missed += old
                var at = following(now)
                // Spostata di mezz'ora dopo aver suonato, invece, è un'altra: suona.
                if (at != null && done != null && done.time == i.time && kotlin.math.abs(at - done.at) < SAME_MS) at = following(at)
                at?.let { later += i.copy(at = it, local = stamp(it, zone)) }
            } else {
                if (done != null && i.local.isNotEmpty() && i.local == done.local) continue
                if (i.at > now) later += i
                else if (old != null && old.at <= now && old.at > now - MISSED_MS && !i.isTransient) missed += old
            }
        }
        // «Una volta» appena scattata, mentre arriva un elenco nuovo che non l'ha
        // più perché l'ora è passata: è ancora in archivio, quindi deve suonare.
        val ids = all.map { it.id }.toSet()
        missed += waiting.values.filter { it.kind == "clock" && !it.repeats && !it.isSnoozed && it.id !in ids && it.id !in off && it.at <= now && it.at > now - DELIVERY_MS }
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
