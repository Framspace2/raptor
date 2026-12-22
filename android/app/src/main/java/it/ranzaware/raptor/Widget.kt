package it.ranzaware.raptor

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.view.View
import android.widget.RemoteViews
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Widget «Oggi» sulla schermata Home: i prossimi task di oggi e i ritardi,
 * con un + per scriverne uno nuovo. L'interfaccia passa l'elenco già pronto
 * (setWidget) ogni volta che i task cambiano.
 */
class TodayWidget : AppWidgetProvider() {
    override fun onUpdate(ctx: Context, mgr: AppWidgetManager, ids: IntArray) = Widget.updateAll(ctx)
}

object Widget {
    const val ACTION_COMPOSE = "it.ranzaware.raptor.COMPOSE"
    private const val PREFS = "raptor"
    private const val KEY = "widget"
    private val ROWS = intArrayOf(R.id.w_1, R.id.w_2, R.id.w_3, R.id.w_4, R.id.w_5)

    fun save(ctx: Context, json: String) {
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, json).apply()
        updateAll(ctx)
    }

    fun updateAll(ctx: Context) {
        val mgr = AppWidgetManager.getInstance(ctx)
        val ids = mgr.getAppWidgetIds(ComponentName(ctx, TodayWidget::class.java))
        if (ids.isEmpty()) return
        val v = views(ctx)
        for (id in ids) mgr.updateAppWidget(id, v)
    }

    private fun views(ctx: Context): RemoteViews {
        val v = RemoteViews(ctx.packageName, R.layout.widget_today)
        val data = try {
            JSONObject(ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, "{}") ?: "{}")
        } catch (e: Exception) { JSONObject() }
        val today = SimpleDateFormat("yyyy-MM-dd", Locale.ITALY).format(Date())
        // Un elenco per ognuno dei prossimi giorni: dopo mezzanotte vale quello
        // nuovo anche se l'app resta chiusa.
        val days = data.optJSONArray("days") ?: JSONArray().put(data)
        val day = (0 until days.length()).map { days.getJSONObject(it) }.find { it.optString("date") == today }
        val fresh = day != null
        val items = day?.optJSONArray("items")
        val n = items?.length() ?: 0
        v.setTextViewText(R.id.w_count, if (day != null) day.optInt("count").toString() else "")
        for ((i, rid) in ROWS.withIndex()) {
            if (i < n) {
                val it = items!!.getJSONObject(i)
                val time = it.optString("time")
                v.setTextViewText(rid, (if (time.isNotEmpty()) "$time  " else "") + it.optString("title"))
                v.setTextColor(rid, if (it.optBoolean("late")) 0xFFFF8A80.toInt() else 0xFFFFFFFF.toInt())
                v.setViewVisibility(rid, View.VISIBLE)
            } else v.setViewVisibility(rid, View.GONE)
        }
        v.setViewVisibility(R.id.w_empty, if (n == 0) View.VISIBLE else View.GONE)
        v.setTextViewText(R.id.w_empty, if (fresh) "Niente per oggi. Raptor dorme." else "Apri Raptor per aggiornare")
        val open = PendingIntent.getActivity(ctx, 1, Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val compose = PendingIntent.getActivity(ctx, 2, Intent(ctx, MainActivity::class.java).setAction(ACTION_COMPOSE).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        v.setOnClickPendingIntent(R.id.w_root, open)
        v.setOnClickPendingIntent(R.id.w_add, compose)
        return v
    }
}
