package it.ranzaware.raptor

import android.app.Activity
import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Parcel
import android.util.TypedValue
import android.view.View
import android.widget.RemoteViews
import android.widget.RemoteViewsService
import androidx.annotation.RequiresApi
import org.json.JSONObject
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.util.UUID

// Il nome del componente resta quello del widget Oggi già sulla Home.
class TodayWidget : AppWidgetProvider() {
    override fun onUpdate(ctx: Context, mgr: AppWidgetManager, ids: IntArray) = Widget.updateAll(ctx)
    override fun onDeleted(ctx: Context, ids: IntArray) {
        for (id in ids) Widget.removeSettings(ctx, id)
    }
    override fun onRestored(ctx: Context, old: IntArray, new: IntArray) {
        // Prima si leggono tutte: un numero nuovo può essere quello vecchio di un altro widget.
        val saved = old.map { Widget.settings(ctx, it) }
        for (id in old) Widget.removeSettings(ctx, id)
        for ((id, s) in new.zip(saved)) Widget.saveSettings(ctx, id, s)
    }
    override fun onDisabled(ctx: Context) = Widget.cancelMidnight(ctx)
    override fun onReceive(ctx: Context, intent: Intent) {
        if (intent.action == Widget.MIDNIGHT) Widget.updateAll(ctx) else super.onReceive(ctx, intent)
    }
}

class QuickWidget : WidgetShortcut(R.layout.widget_quick)
class AddWidget : WidgetShortcut(R.layout.widget_add)
class VoiceWidget : WidgetShortcut(R.layout.widget_voice)

abstract class WidgetShortcut(private val layout: Int) : AppWidgetProvider() {
    override fun onUpdate(ctx: Context, mgr: AppWidgetManager, ids: IntArray) {
        for (id in ids) mgr.updateAppWidget(id, Widget.shortcut(ctx, layout))
    }
}

data class WidgetSettings(
    val view: String = "today", val theme: Int = 0, val text: Int = 1, val opacity: Int = 100,
    val compact: Boolean = false, val icon: Boolean = true,
) {
    fun json() = JSONObject().put("view", view).put("theme", theme).put("text", text)
        .put("opacity", opacity).put("compact", compact).put("icon", icon)

    fun dark(ctx: Context) = theme == 2 || theme == 0 &&
        ctx.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES

    val size get() = listOf(12f, 14f, 17f)[text.coerceIn(0, 2)]
}

object Widget {
    const val ACTION_COMPOSE = "it.ranzaware.raptor.COMPOSE"
    const val MIDNIGHT = "it.ranzaware.raptor.WIDGET_DAY"
    const val ROW = "it.ranzaware.raptor.WIDGET_ROW"
    private const val LIST_BYTES = 300_000
    private const val KEY = "widget"
    private const val SCOPE = "widget_scope"
    private const val SYNCED = "widget_synced"
    private fun prefs(ctx: Context) = ctx.getSharedPreferences("raptor", Context.MODE_PRIVATE)
    private fun json(raw: String?) = runCatching { JSONObject(raw ?: "{}") }.getOrElse { JSONObject() }
    fun data(ctx: Context) = json(raw(ctx))
    fun raw(ctx: Context) = prefs(ctx).getString(KEY, null)
    /** Cambia con il server o l'account: le spunte di prima non valgono più. */
    fun scope(ctx: Context) = prefs(ctx).getString(SCOPE, "") ?: ""

    @Synchronized
    fun newScope(ctx: Context) {
        prefs(ctx).edit().remove(KEY).remove(SYNCED).putString(SCOPE, UUID.randomUUID().toString()).apply()
        updateAll(ctx)
    }

    fun settings(ctx: Context, id: Int): WidgetSettings {
        val s = json(prefs(ctx).getString("widget_settings_$id", null))
        return WidgetSettings(s.optString("view", "today"), s.optInt("theme"), s.optInt("text", 1),
            s.optInt("opacity", 100), s.optBoolean("compact"), s.optBoolean("icon", true))
    }

    fun saveSettings(ctx: Context, id: Int, s: WidgetSettings) {
        prefs(ctx).edit().putString("widget_settings_$id", s.json().toString()).apply()
    }

    fun removeSettings(ctx: Context, id: Int) {
        prefs(ctx).edit().remove("widget_settings_$id").apply()
    }

    /**
     * I dati preparati dalla pagina, che ha parlato col server all'ora synced. Se WidgetSync l'ha
     * fatto dopo, e la pagina non ha modifiche sue da inviare, i suoi sono più vecchi: si aspetta
     * il suo prossimo sync.
     */
    @Synchronized
    fun save(ctx: Context, json: String, synced: Long) {
        val last = prefs(ctx).getLong(SYNCED, 0)
        if (json(json).optBoolean("clean") && synced < last && last <= System.currentTimeMillis()) return
        write(ctx, json, maxOf(synced, last))
    }

    /** Gli elenchi del server, chiesti all'ora asked; si scartano se intanto quelli di prima sono cambiati. */
    @Synchronized
    fun saveRemote(ctx: Context, scope: String, previous: String, json: String, asked: Long) {
        if (scope == scope(ctx) && previous == raw(ctx)) write(ctx, json, asked)
    }

    private fun write(ctx: Context, json: String, synced: Long) {
        val same = raw(ctx) == json
        prefs(ctx).edit().putString(KEY, json).putLong(SYNCED, synced).apply()
        if (!same) updateAll(ctx)
    }

    fun ids(ctx: Context) = AppWidgetManager.getInstance(ctx).getAppWidgetIds(ComponentName(ctx, TodayWidget::class.java))

    /** Gli elenchi. Gli altri tre widget non mostrano dati: li disegna WidgetShortcut quando lo chiede Android. */
    @Synchronized
    fun updateAll(ctx: Context) {
        val ids = ids(ctx)
        if (ids.isEmpty()) return
        val mgr = AppWidgetManager.getInstance(ctx)
        for (id in ids) update(ctx, mgr, id)
        scheduleMidnight(ctx)
    }

    private fun midnight(ctx: Context) = PendingIntent.getBroadcast(ctx, 0,
        Intent(ctx, TodayWidget::class.java).setAction(MIDNIGHT), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    fun cancelMidnight(ctx: Context) {
        ctx.getSystemService(AlarmManager::class.java).cancel(midnight(ctx))
    }

    private fun scheduleMidnight(ctx: Context) {
        val at = LocalDate.now().plusDays(1).atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli()
        val alarm = ctx.getSystemService(AlarmManager::class.java)
        val pending = midnight(ctx)
        if (Reminders.canExact(ctx)) {
            try {
                alarm.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pending)
                return
            } catch (_: SecurityException) {
                // Il permesso può essere stato revocato nel frattempo.
            }
        }
        alarm.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pending)
    }

    fun openIntent(ctx: Context, command: String = "", value: String = "") =
        Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            .apply {
                if (command.isNotEmpty()) setAction(ACTION_COMPOSE)
                    .setData(Uri.Builder().scheme("raptor-widget").authority(command).appendPath(value).build())
            }

    private fun pendingOpen(ctx: Context, command: String = "", value: String = "") =
        PendingIntent.getActivity(ctx, 0, openIntent(ctx, command, value), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    fun shortcut(ctx: Context, layout: Int): RemoteViews {
        val v = RemoteViews(ctx.packageName, layout)
        if (layout != R.layout.widget_voice) v.setOnClickPendingIntent(R.id.w_add, pendingOpen(ctx, "add"))
        if (layout != R.layout.widget_add) v.setOnClickPendingIntent(R.id.w_mic, pendingOpen(ctx, "voice"))
        if (layout == R.layout.widget_quick) {
            v.setOnClickPendingIntent(R.id.w_today, pendingOpen(ctx, "today"))
            v.setOnClickPendingIntent(R.id.w_inbox, pendingOpen(ctx, "inbox"))
        }
        return v
    }

    fun settingsIntent(ctx: Context, id: Int, activity: Class<out Activity> = WidgetSettingsActivity::class.java) =
        Intent(ctx, activity).setData(Uri.parse("raptor-widget://settings/$id")).putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id)

    /** Le viste che si possono scegliere, con il nome da mostrare. */
    fun choices(data: JSONObject): Map<String, String> {
        val choices = linkedMapOf("today" to "Oggi", "inbox" to "In arrivo", "upcoming" to "Prossimi")
        val views = data.optJSONObject("views") ?: return choices
        for (key in views.keys()) if (key !in choices) {
            val kind = when (key.substringBefore(':')) { "project" -> "Progetto"; "label" -> "Etichetta"; else -> "Filtro" }
            choices[key] = "$kind · " + views.getJSONObject(key).getString("name")
        }
        return choices
    }

    /**
     * Un colore del widget. Con l'aspetto Automatico da Android 12 li porta tutti e due e segue il
     * telefono da solo; prima cambia quando il widget si ridisegna.
     */
    fun paint(v: RemoteViews, id: Int, method: String, s: WidgetSettings, dark: Boolean, color: (Boolean) -> Int) {
        if (s.theme == 0 && Build.VERSION.SDK_INT >= 31) v.setColorInt(id, method, color(false), color(true))
        else v.setInt(id, method, color(dark))
    }

    fun update(ctx: Context, mgr: AppWidgetManager, id: Int) {
        val s = settings(ctx, id)
        val data = data(ctx)
        val view = data.optJSONObject("views")?.optJSONObject(s.view)
        val dark = s.dark(ctx)
        val v = RemoteViews(ctx.packageName, R.layout.widget_today)
        paint(v, R.id.w_surface, "setColorFilter", s, dark) { WidgetRules.surface(it, 100) }
        v.setInt(R.id.w_surface, "setAlpha", (s.opacity * 255 + 50) / 100)
        for (r in listOf(R.id.w_title, R.id.w_empty)) paint(v, r, "setTextColor", s, dark, ::ink)
        v.setTextViewText(R.id.w_title, (view?.optString("name") ?: if (s.view == "today") "Oggi" else "Elenco dei task") + " ▾")
        v.setTextViewTextSize(R.id.w_title, TypedValue.COMPLEX_UNIT_SP, s.size + 2)
        val missing = data.has("views") && view == null
        v.setTextViewText(R.id.w_empty, when {
            missing -> "Questa vista non c’è più. Tocca per sceglierne un’altra."
            WidgetRules.dayIndex(data, LocalDate.now()) == null -> "Apri Raptor per aggiornare"
            else -> "Nessun task"
        })
        paint(v, R.id.w_mic, "setColorFilter", s, dark, ::ink)
        v.setViewVisibility(R.id.w_icon, if (s.icon) View.VISIBLE else View.GONE)
        v.setOnClickPendingIntent(R.id.w_icon, pendingOpen(ctx))
        val choose = PendingIntent.getActivity(ctx, id, settingsIntent(ctx, id, WidgetViewActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK), // non le impostazioni lasciate aperte
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        v.setOnClickPendingIntent(R.id.w_title, choose)
        v.setOnClickPendingIntent(R.id.w_empty, if (missing) choose else pendingOpen(ctx))
        val addView = if (missing) "" else s.view
        v.setOnClickPendingIntent(R.id.w_add, pendingOpen(ctx, "add", addView))
        v.setOnClickPendingIntent(R.id.w_mic, pendingOpen(ctx, "voice", addView))
        // Da Android 12 le righe partono con il widget. Con il servizio, sugli Android recenti
        // l'avviso «le righe sono cambiate» può rimettere titolo e pulsanti di prima.
        val service = Build.VERSION.SDK_INT < 31
        if (service) v.setRemoteAdapter(R.id.w_list, Intent(ctx, WidgetListService::class.java)
            .setData(Uri.parse("raptor-widget://list/$id")).putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id))
        else v.setRemoteAdapter(R.id.w_list, listItems(ctx, s, rows(ctx, data, s.view)))
        v.setEmptyView(R.id.w_list, R.id.w_empty)
        v.setPendingIntentTemplate(R.id.w_list, PendingIntent.getActivity(ctx, id,
            Intent(ctx, WidgetClickActivity::class.java).setAction(ROW).putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_MULTIPLE_TASK), // due tocchi di fila contano tutti e due
            (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0) or PendingIntent.FLAG_UPDATE_CURRENT))
        mgr.updateAppWidget(id, v)
        if (service) mgr.notifyAppWidgetViewDataChanged(id, R.id.w_list)
    }

    /** Le righe da spedire con il widget. Android rifiuta un invio troppo grande: oltre LIST_BYTES si dice quante ne mancano. */
    @RequiresApi(31)
    private fun listItems(ctx: Context, s: WidgetSettings, rows: List<JSONObject>): RemoteViews.RemoteCollectionItems {
        val items = RemoteViews.RemoteCollectionItems.Builder().setViewTypeCount(2)
        val size = Parcel.obtain()
        try {
            for ((i, r) in rows.withIndex()) {
                val row = row(ctx, s, r)
                row.writeToParcel(size, 0)
                if (size.dataSize() > LIST_BYTES) {
                    val left = rows.drop(i).count { it.has("id") }
                    items.addItem(i.toLong(), row(ctx, s, JSONObject().put("heading", "Altri $left: apri Raptor")))
                    break
                }
                items.addItem(i.toLong(), row)
            }
        } finally {
            size.recycle()
        }
        return items.build()
    }

    fun rows(ctx: Context, data: JSONObject, view: String) =
        WidgetRules.rows(data, view, LocalDateTime.now(), Reminders.widgetActions(ctx, scope(ctx)))

    /** Il cerchio di un task: la stessa strada di «Fatto» su una notifica, con la volta toccata. */
    @Synchronized
    fun complete(ctx: Context, id: Int, task: String, occurrence: String) {
        if (id !in ids(ctx) || occurrence.isEmpty()) return
        val data = data(ctx)
        val row = rows(ctx, data, settings(ctx, id).view).find { it.optString("id") == task && it.optString("occurrence") == occurrence } ?: return
        val day = LocalDate.now()
        val action = JSONObject().put("widget", true).put("scope", scope(ctx)).put("key", UUID.randomUUID().toString())
            .put("type", "done").put("task", task).put("occurrence", occurrence).put("updated", row.optLong("updated"))
            .put("next", WidgetRules.next(data, task, day)).put("at", System.currentTimeMillis()).put("day", day.toString())
        ActionReceiver.complete(ctx, Reminders.Item("widget:$task", 0, "", "", false, task = task), action)
        updateAll(ctx)
        AlarmSync.now(ctx)
    }

    /** Una riga della lista: un task, un evento o un titolo. */
    fun row(ctx: Context, s: WidgetSettings, r: JSONObject): RemoteViews {
        val dark = s.dark(ctx)
        val heading = r.has("heading")
        val v = RemoteViews(ctx.packageName, if (heading) R.layout.widget_heading else R.layout.widget_row)
        v.setTextViewText(R.id.w_row_title, r.optString(if (heading) "heading" else "title"))
        paint(v, R.id.w_row_title, "setTextColor", s, dark, if (r.optBoolean("empty")) ::muted else ::ink)
        v.setTextViewTextSize(R.id.w_row_title, TypedValue.COMPLEX_UNIT_SP, s.size)
        if (heading) return v
        val count = r.optInt("reminders")
        val detail = listOf(r.optString("detail"), if (count > 0) "$count promemoria" else "")
            .filter(String::isNotEmpty).joinToString(" · ")
        v.setTextViewText(R.id.w_row_detail, detail)
        paint(v, R.id.w_row_detail, "setTextColor", s, dark, if (r.optBoolean("late")) ::late else ::muted)
        v.setTextViewTextSize(R.id.w_row_detail, TypedValue.COMPLEX_UNIT_SP, s.size - 2)
        v.setViewVisibility(R.id.w_row_detail, if (detail.isEmpty()) View.GONE else View.VISIBLE)
        paint(v, R.id.w_done, "setTextColor", s, dark) { color(r.optString("priority"), muted(it)) }
        v.setInt(R.id.w_priority, "setBackgroundColor", color(r.optString("priority"), 0))
        v.setViewVisibility(R.id.w_done, when {
            s.compact -> View.GONE
            r.has("occurrence") -> View.VISIBLE
            else -> View.INVISIBLE // eventi e sola lettura: niente cerchio, ma i titoli restano in colonna
        })
        v.setViewVisibility(R.id.w_priority, if (s.compact && r.has("priority")) View.VISIBLE else View.GONE)
        val density = ctx.resources.displayMetrics.density
        val pad = (if (s.compact) 2 * density else 4 * density).toInt()
        v.setViewPadding(R.id.w_row, (r.optInt("depth") * 12 * density).toInt(), pad, 0, pad)
        val project = r.optString("project")
        v.setTextViewText(R.id.w_project, project)
        paint(v, R.id.w_project, "setTextColor", s, dark, ::muted)
        paint(v, R.id.w_project_color, "setBackgroundColor", s, dark) { color(r.optString("color"), muted(it)) }
        v.setViewVisibility(R.id.w_project_color, if (project.isEmpty()) View.GONE else View.VISIBLE)
        val task = r.optString("id")
        if (task.isNotEmpty()) {
            val open = Intent().putExtra("command", if (r.optBoolean("event")) "event" else "task").putExtra("value", task)
            v.setOnClickFillInIntent(R.id.w_row, open)
            v.setOnClickFillInIntent(R.id.w_row_text, open)
            v.setOnClickFillInIntent(R.id.w_done, Intent().putExtra("command", "done").putExtra("value", task)
                .putExtra("occurrence", r.optString("occurrence")))
        }
        return v
    }

    fun ink(dark: Boolean) = if (dark) 0xffe0e4ea.toInt() else 0xff111827.toInt()
    fun muted(dark: Boolean) = if (dark) 0xff99a2af.toInt() else 0xff5d6472.toInt()
    fun late(dark: Boolean) = if (dark) 0xffff8a80.toInt() else 0xffb91c1c.toInt()
    fun color(value: String, fallback: Int) = runCatching { android.graphics.Color.parseColor(value) }.getOrDefault(fallback)
}

/** Le righe dell'Elenco dei task prima di Android 12. */
class WidgetListService : RemoteViewsService() {
    override fun onGetViewFactory(intent: Intent): RemoteViewsFactory = object : RemoteViewsFactory {
        private val id = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, -1)
        private var items = emptyList<JSONObject>()
        private var s = WidgetSettings()
        override fun onCreate() = Unit
        override fun onDestroy() { items = emptyList() }
        override fun onDataSetChanged() {
            s = Widget.settings(this@WidgetListService, id)
            items = Widget.rows(this@WidgetListService, Widget.data(this@WidgetListService), s.view)
        }
        override fun getCount() = items.size
        override fun getLoadingView(): RemoteViews? = null
        override fun getViewTypeCount() = 2
        override fun getItemId(position: Int) = position.toLong()
        override fun hasStableIds() = false
        override fun getViewAt(position: Int): RemoteViews? {
            return Widget.row(this@WidgetListService, s, items.getOrNull(position) ?: return null)
        }
    }
}

/** Il tocco su una riga: Android ammette un solo destinatario per tutte, quindi si smista qui, senza mostrare niente. */
class WidgetClickActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val value = intent.getStringExtra("value").orEmpty()
        when (val command = intent.getStringExtra("command")) {
            "done" -> Widget.complete(this, intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, -1),
                value, intent.getStringExtra("occurrence").orEmpty())
            "task", "event" -> startActivity(Widget.openIntent(this, command, value))
        }
        finish()
    }
}
