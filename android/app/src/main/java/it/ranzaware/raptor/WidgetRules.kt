package it.ranzaware.raptor

import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.Locale

/**
 * Le righe dei widget, dai dati preparati da model.js (widgetData): qui si sceglie solo che cosa
 * vale adesso, cioè il giorno, l'ora e le spunte che i dati non hanno ancora.
 */
object WidgetRules {
    private val stamp = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm")
    private val dayName = DateTimeFormatter.ofPattern("EEEE, d MMM", Locale.ITALY)

    fun objects(array: JSONArray?) = if (array == null) emptyList() else (0 until array.length()).mapNotNull(array::optJSONObject)

    /** Quale dei giorni preparati è oggi, o null se i dati sono troppo vecchi. */
    fun dayIndex(data: JSONObject, today: LocalDate): Int? {
        val days = data.optJSONArray("days") ?: return null
        val first = runCatching { LocalDate.parse(days.getJSONObject(0).getString("date")) }.getOrNull() ?: return null
        return ChronoUnit.DAYS.between(first, today).takeIf { it in 0 until days.length().toLong() }?.toInt()
    }

    /** Dove passa un ricorrente spuntato oggi; vuoto se il task si chiude. */
    fun next(data: JSONObject, task: String, today: LocalDate): String =
        dayIndex(data, today)?.let { data.optJSONObject("tasks")?.optJSONObject(task)?.optJSONArray("next")?.optString(it) }.orEmpty()

    fun surface(dark: Boolean, opacity: Int): Int {
        val alpha = (opacity.coerceIn(0, 100) * 255 + 50) / 100
        return (alpha shl 24) or if (dark) 0x23272e else 0xffffff
    }

    /** actions: le spunte del widget ancora in coda (Reminders.widgetActions). */
    fun rows(data: JSONObject, view: String, now: LocalDateTime, actions: List<JSONObject>): List<JSONObject> {
        val today = now.toLocalDate()
        val ix = dayIndex(data, today) ?: return emptyList()
        val clock = now.format(stamp)
        val days = objects(data.optJSONArray("days"))
        val tasks = data.optJSONObject("tasks") ?: JSONObject()
        val dates = data.optJSONObject("dates") ?: JSONObject()
        // Spuntati qui, con la volta che i dati mostrano ancora: dove passano, o vuoto se si chiudono.
        val done = actions.filter { tasks.optJSONObject(it.optString("task"))?.optString("occurrence") == it.optString("occurrence") }
            .associate { it.optString("task") to it.optString("next") }

        fun row(item: JSONObject, day: LocalDate?): JSONObject? {
            val r = JSONObject(item.toString())
            if (r.has("heading")) return r
            if (r.optBoolean("event") && r.optString("end") < clock) return null
            val id = r.optString("id")
            // Un evento, o una riga salvata dalla 0.8.0 (senza id): c'è già tutto.
            if (r.optBoolean("event") || id.isEmpty()) return r.put("detail", r.optString("time"))
            val task = tasks.optJSONObject(id) ?: return null
            val parents = task.optJSONArray("parents") ?: JSONArray()
            if (done[id] == "" || (0 until parents.length()).any { done[parents.optString(it)] == "" }) return null
            for (key in task.keys()) r.put(key, task.get(key))
            done[id]?.let {
                r.put("due", it).put("late", it + task.optString("late").drop(10).ifEmpty { "T23:59" }).remove("occurrence")
            }
            val due = r.optString("due")
            val date = if (due.isEmpty() || due == day?.toString()) "" else dates.optJSONArray(due)?.optString(ix).orEmpty()
            val late = r.optString("late")
            return r.put("detail", listOf(date, r.optString("time")).filter(String::isNotEmpty).joinToString(" · "))
                .put("late", late.isNotEmpty() && clock > late)
        }

        val selected = data.optJSONObject("views")?.optJSONObject(view)
        val rows = when {
            view == "today" -> objects(days[ix].optJSONArray("items"))
                .filter { (done[it.optString("id")] ?: "") <= today.toString() }.mapNotNull { row(it, today) }
            view == "upcoming" -> days.drop(ix).flatMapIndexed { i, d ->
                val day = today.plusDays(i.toLong())
                val name = day.format(dayName).replaceFirstChar { it.titlecase(Locale.ITALY) }
                val here = objects(d.optJSONArray("upcoming")).filter { done[it.optString("id")].isNullOrEmpty() } +
                    done.filterValues { it == day.toString() }.keys.map { JSONObject().put("id", it) }
                listOf(JSONObject().put("heading", name + when (i) { 0 -> " · Oggi"; 1 -> " · Domani"; else -> "" })) + here.mapNotNull { row(it, day) }
            }
            // Se un ricorrente passato alla volta dopo sta ancora nel filtro lo dirà l'elenco nuovo.
            selected?.has("days") == true -> objects(selected.optJSONArray("days")?.optJSONArray(ix))
                .filter { it.optString("id") !in done }.mapNotNull { row(it, null) }
            else -> objects(selected?.optJSONArray("items")).mapNotNull { row(it, null) }
        }
        rows.forEachIndexed { i, r -> if (r.has("heading") && rows.getOrNull(i + 1)?.has("heading") != false) r.put("empty", true) }
        return rows
    }
}
