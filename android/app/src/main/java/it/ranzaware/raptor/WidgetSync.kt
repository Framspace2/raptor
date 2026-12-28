package it.ranzaware.raptor

import android.content.Context
import org.json.JSONObject
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter

/**
 * I widget ad app chiusa (ADR 0022), dentro il controllo delle sveglie: prima si mandano le spunte in
 * coda, poi si chiedono gli elenchi. Con modifiche della pagina ancora da inviare non si fa niente:
 * il server non le conosce, e un suo elenco le nasconderebbe. Un server che non conosce i widget
 * risponde 404 e le spunte aspettano l'apertura dell'app.
 */
object WidgetSync {
    private val clock = DateTimeFormatter.ofPattern("HH:mm")

    fun run(ctx: Context) {
        // Il server per ultimo: cambiando account scope ed elenchi cambiano prima di lui, quindi un
        // token vecchio non può accompagnare quelli nuovi.
        val scope = Widget.scope(ctx)
        val previous = Widget.raw(ctx) ?: return
        val server = AlarmSync.server(ctx) ?: return
        val data = JSONObject(previous)
        val actions = Reminders.widgetActions(ctx, scope)
        if (Widget.ids(ctx).isEmpty() && actions.isEmpty()) return
        if (!data.optBoolean("clean")) return
        for (a in actions.filterNot { it.optBoolean("confirmed") }) {
            if (scope != Widget.scope(ctx) || server != AlarmSync.server(ctx) || previous != Widget.raw(ctx)) return
            val body = JSONObject().put("task", a.getString("task")).put("occurrence", a.getString("occurrence"))
                .put("at", a.getLong("at")).put("day", a.getString("day"))
            val result = request(ctx, server, "/api/widget", body) ?: return
            if (JSONObject(result).optInt("version") != 1) return
            Reminders.confirmWidgetAction(ctx, a.getString("key"))
        }
        val asked = System.currentTimeMillis()
        val now = LocalDateTime.now()
        val snapshot = request(ctx, server, "/api/widget?day=" + now.toLocalDate() + "&time=" + now.format(clock)) ?: return
        if (JSONObject(snapshot).optInt("version") == 1) Widget.saveRemote(ctx, scope, previous, snapshot, asked)
    }

    private fun request(ctx: Context, cfg: String, path: String, body: JSONObject? = null): String? {
        val c = AlarmSync.connection(ctx, cfg, path)
        c.instanceFollowRedirects = false
        try {
            if (body != null) {
                c.requestMethod = "POST"
                c.doOutput = true
                c.setRequestProperty("Content-Type", "application/json")
                c.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            }
            return when (c.responseCode) {
                200 -> c.inputStream.bufferedReader().use { it.readText() }
                429, in 500..599 -> throw java.io.IOException("Risposta temporanea del server: " + c.responseCode)
                else -> {
                    // 404: un server che non conosce i widget. Gli altri rifiuti non passano riprovando.
                    if (c.responseCode != 404) android.util.Log.w("Raptor", "widget: il server risponde " + c.responseCode)
                    null
                }
            }
        } finally {
            c.disconnect()
        }
    }
}
