package it.ranzaware.raptor

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.UserManager
import android.provider.Settings
import androidx.core.app.NotificationCompat
import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalDate
import java.time.ZoneId

/**
 * Promemoria sul telefono: l'interfaccia passa l'elenco completo dei
 * promemoria (setReminders) e qui si programmano con AlarmManager.
 * Partono all'orario anche ad app chiusa e senza rete; l'elenco resta nelle
 * preferenze per riprogrammarlo dopo un riavvio.
 */
object Reminders {
    const val CH_NOTIFY = "promemoria"
    const val CH_ALARM = "sveglia"
    const val ACTION_DONE = "it.ranzaware.raptor.DONE"
    const val ACTION_SNOOZE = "it.ranzaware.raptor.SNOOZE"
    const val ACTION_DISMISS = "it.ranzaware.raptor.DISMISS"
    const val SNOOZE_MIN = 10

    private const val PREFS = "raptor"
    private const val KEY_LIST = "reminders"
    private const val KEY_ACTIONS = "actions"
    private const val KEY_DIRTY = "dirtyAlarms"
    private const val KEY_RUNG = "rung"
    private const val KEY_CLOCKS_AT = "clocksAt"
    private const val KEY_MOVED = "moved"
    private const val STORE = "promemoria"
    private const val EXTRA_ITEM = "raptor.item"

    /**
     * kind: "task" (promemoria di un task), "event" (evento del calendario) o
     * "clock" (sveglia). Una sveglia che si ripete porta con sé ora, giorni
     * (1 lunedì … 7 domenica) e il giorno da saltare: dopo che ha suonato,
     * la successiva si programma qui, anche se l'interfaccia resta chiusa.
     * local: l'ora locale di «at» («2026-12-10T09:00»), da rileggere se cambia il
     * fuso; vuota se conta l'istante (posticipati, pomodoro).
     * task: il task dell'avviso, che può averne più d'uno; reminders: i suoi promemoria
     * che suonano insieme, e id è uno di loro. Fino alla 0.6.1 l'id era quello del task,
     * e lo è ancora negli avvisi per luogo.
     * stays: «Fatto» su un altro avviso del task non lo spegne (istante preciso di un
     * ricorrente, task in sola lettura).
     * dated: il testo per giorno («2026-12-10» → «Oggi alle 17:00»), da scegliere quando si
     * mostra l'avviso; negli altri giorni vale body, con la data.
     */
    data class Item(
        val id: String, val at: Long, val title: String, val body: String, val alarm: Boolean,
        val kind: String = "task", val time: String = "", val days: String = "", val skip: String = "", val snooze: Int = SNOOZE_MIN,
        val local: String = "", val task: String = if (kind == "task") id else "", val reminders: List<String> = emptyList(), val stays: Boolean = false,
        val dated: Map<String, String> = emptyMap(),
    ) {
        val isTask get() = kind == "task"
        val isSnoozed get() = id.endsWith(SNOOZED)
        val repeats get() = kind == "clock" && !isSnoozed && days.isNotEmpty()
        fun text(today: LocalDate = LocalDate.now()) = dated[today.toString()] ?: body
        /** Fine del pomodoro e prove: passato il momento non servono più. */
        val isTransient get() = id == "pomodoro" || id.startsWith("test-")

        fun toJson(): JSONObject = JSONObject().put("id", id).put("at", at).put("title", title).put("body", body).put("alarm", alarm)
            .put("kind", kind).put("time", time).put("days", days).put("skip", skip).put("snooze", snooze).put("local", local)
            .put("task", task).put("reminders", JSONArray(reminders)).put("stays", stays).put("dated", JSONObject(dated))
        fun putInto(i: Intent): Intent = i.putExtra("id", id).putExtra("at", at).putExtra("title", title).putExtra("body", body).putExtra("alarm", alarm)
            .putExtra("kind", kind).putExtra("time", time).putExtra("days", days).putExtra("skip", skip).putExtra("snooze", snooze).putExtra("local", local)
            .putExtra("task", task).putExtra("reminders", reminders.toTypedArray()).putExtra("stays", stays).putExtra("dated", JSONObject(dated).toString())

        companion object {
            fun from(o: JSONObject) = Item(o.getString("id"), o.getLong("at"), o.optString("title", "Task"), o.optString("body", ""), o.optBoolean("alarm"),
                o.optString("kind", "task").ifEmpty { "task" }, o.optString("time", ""), o.optString("days", ""), o.optString("skip", ""),
                o.optInt("snooze", SNOOZE_MIN).coerceIn(1, 60), o.optString("local", "")).withTask(o.optString("task", ""),
                o.optJSONArray("reminders")?.let { a -> (0 until a.length()).map { a.getString(it) } }, o.optBoolean("stays")).copy(dated = texts(o.optJSONObject("dated")))
            fun from(i: Intent): Item? {
                val id = i.getStringExtra("id") ?: return null
                return Item(id, i.getLongExtra("at", 0L), i.getStringExtra("title") ?: "Task", i.getStringExtra("body") ?: "", i.getBooleanExtra("alarm", false),
                    i.getStringExtra("kind") ?: "task", i.getStringExtra("time") ?: "", i.getStringExtra("days") ?: "", i.getStringExtra("skip") ?: "",
                    i.getIntExtra("snooze", SNOOZE_MIN), i.getStringExtra("local") ?: "").withTask(i.getStringExtra("task") ?: "",
                    i.getStringArrayExtra("reminders")?.toList(), i.getBooleanExtra("stays", false)).copy(dated = texts(i.getStringExtra("dated")?.let(::JSONObject)))
            }
            private fun texts(o: JSONObject?) = o?.keys()?.asSequence()?.associateWith { o.getString(it) } ?: emptyMap()
            /** Senza task (salvato dalla 0.6.1) resta quello ricavato dall'id. */
            private fun Item.withTask(task: String, reminders: List<String>?, stays: Boolean) =
                copy(task = task.ifEmpty { this.task }, reminders = reminders ?: emptyList(), stays = stays)
        }
    }

    const val SNOOZED = "#posticipa"

    /**
     * L'archivio sta nello storage che si legge anche prima del primo sblocco:
     * dopo un riavvio notturno la sveglia deve suonare lo stesso. Lì ci sono
     * solo i promemoria e le azioni, mai il token del server. Prima stava
     * nelle preferenze normali: si porta qui appena si possono leggere.
     */
    private fun prefs(ctx: Context): SharedPreferences {
        val p = ctx.createDeviceProtectedStorageContext().getSharedPreferences(STORE, Context.MODE_PRIVATE)
        if (!p.getBoolean(KEY_MOVED, false) && ctx.getSystemService(UserManager::class.java).isUserUnlocked) {
            val old = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val e = p.edit().putBoolean(KEY_MOVED, true)
            for (k in listOf(KEY_LIST, KEY_ACTIONS)) old.getString(k, null)?.let { if (!p.contains(k)) e.putString(k, it) }
            // Prima si scrive di là, poi si toglie di qua.
            if (e.commit()) old.edit().remove(KEY_LIST).remove(KEY_ACTIONS).apply()
        }
        return p
    }

    fun parse(json: String): List<Item> {
        val arr = JSONArray(json)
        return (0 until arr.length()).map { Item.from(arr.getJSONObject(it)) }
    }

    fun load(ctx: Context) = read(ctx, KEY_LIST)

    private fun read(ctx: Context, key: String): List<Item> = try {
        parse(prefs(ctx).getString(key, "[]") ?: "[]")
    } catch (e: Exception) {
        emptyList()
    }

    private fun save(ctx: Context, items: List<Item>, key: String = KEY_LIST) {
        val arr = JSONArray()
        items.forEach { arr.put(it.toJson()) }
        prefs(ctx).edit().putString(key, arr.toString()).apply()
    }

    /** Sostituisce tutti i promemoria programmati con questi. */
    @Synchronized
    fun setAll(ctx: Context, items: List<Item>, off: Set<String> = emptySet()) {
        val am = ctx.getSystemService(AlarmManager::class.java)
        val before = load(ctx)
        for (old in before) {
            pending(ctx, old, PendingIntent.FLAG_NO_CREATE)?.let { am.cancel(it); it.cancel() }
        }
        val now = System.currentTimeMillis()
        val plan = Rules.plan(before, items, now, ZoneId.systemDefault(), read(ctx, KEY_RUNG), off)
        save(ctx, plan.later)
        plan.later.forEach { schedule(ctx, it) }
        // Telefono spento o app fermata all'ora giusta: si avvisa adesso.
        rung(ctx, plan.missed)
        plan.missed.forEach { show(ctx, it, quiet = now - it.at > Rules.RING_MS) }
    }

    /** Dopo un riavvio o un cambio d'ora o di fuso: di nuovo tutti. */
    @Synchronized
    fun rescheduleAll(ctx: Context) {
        // Appena aggiornata e non ancora sbloccata: l'elenco è ancora in quello
        // di prima, che non si legge. Scrivendo adesso si perderebbe.
        if (!prefs(ctx).getBoolean(KEY_MOVED, false)) return
        setAll(ctx, load(ctx))
    }

    private fun rung(ctx: Context, items: List<Item>) {
        if (items.isEmpty()) return
        val ids = items.map { it.id }.toSet()
        val old = System.currentTimeMillis() - 2 * Rules.MISSED_MS
        save(ctx, read(ctx, KEY_RUNG).filter { it.at > old && it.id !in ids } + items, KEY_RUNG)
    }

    /**
     * È l'ora di «item»: esce dall'archivio, e se si ripete si programma la
     * volta dopo. False se intanto è stato tolto, spostato o già mostrato.
     */
    @Synchronized
    fun fired(ctx: Context, item: Item): Boolean {
        val list = load(ctx)
        if (list.none { it.id == item.id && it.at == item.at }) return false
        save(ctx, list.filter { it.id != item.id })
        rung(ctx, listOf(item))
        val zone = ZoneId.systemDefault()
        if (item.repeats) Rules.next(item.time, item.days, "", item.skip, maxOf(System.currentTimeMillis(), item.at) + 1000, zone)
            ?.let { add(ctx, item.copy(at = it, local = Rules.stamp(it, zone))) }
        return true
    }

    // ── Sveglie con modifiche non ancora inviate al server ────────────
    // changes conta gli elenchi arrivati dall'interfaccia: AlarmSync butta la
    // risposta del server se ne è arrivato uno mentre la aspettava.
    @Volatile private var changes = 0
    fun changes() = changes

    /**
     * L'elenco dell'interfaccia. dirty: sveglie ancora da inviare («al:…»); off:
     * vedi Rules.plan; synced: quando l'interfaccia ha parlato col server. Se
     * AlarmSync l'ha fatto dopo, per le sveglie non cambiate qui vale l'archivio.
     */
    @Synchronized
    fun setFromUi(ctx: Context, items: List<Item>, dirty: Set<String>, off: Set<String>, synced: Long) {
        changes++
        prefs(ctx).edit().putString(KEY_DIRTY, JSONArray(dirty.toList()).toString()).apply()
        val older = prefs(ctx).getLong(KEY_CLOCKS_AT, 0L) > synced
        setAll(ctx, if (older) Rules.merge(items, load(ctx).filter { it.kind == "clock" && !it.isSnoozed }, dirty) else items, off)
    }

    /** Le sveglie del server, chieste all'ora asked; false se intanto l'interfaccia ne ha passate altre. */
    @Synchronized
    fun setClocks(ctx: Context, clocks: List<Item>, asked: Long, seen: Int): Boolean {
        if (seen != changes) return false
        val arr = try { JSONArray(prefs(ctx).getString(KEY_DIRTY, "[]")) } catch (e: Exception) { JSONArray() }
        val dirty = (0 until arr.length()).map { arr.getString(it) }.toSet()
        prefs(ctx).edit().putLong(KEY_CLOCKS_AT, asked).apply()
        setAll(ctx, Rules.merge(load(ctx), clocks, dirty))
        return true
    }

    @Synchronized
    fun add(ctx: Context, item: Item) {
        val list = load(ctx).filter { it.id != item.id } + item
        save(ctx, list)
        schedule(ctx, item)
    }

    /** «Posticipa» sull'avviso di un task. */
    @Synchronized
    fun snooze(ctx: Context, item: Item, at: Long) = add(ctx, Rules.snoozed(load(ctx), item, at))

    /** «Fatto»: con lui tacciono gli altri avvisi del task, in attesa o già a schermo. */
    @Synchronized
    fun done(ctx: Context, item: Item) {
        val (off, rest) = load(ctx).partition { Rules.ends(item, it) }
        val am = ctx.getSystemService(AlarmManager::class.java)
        for (o in off) pending(ctx, o, PendingIntent.FLAG_NO_CREATE)?.let { am.cancel(it); it.cancel() }
        save(ctx, rest)
        val nm = ctx.getSystemService(NotificationManager::class.java)
        for (n in nm.activeNotifications) {
            val shown = n.notification.extras.getString(EXTRA_ITEM)?.let { Item.from(JSONObject(it)) } ?: continue
            if (Rules.ends(item, shown)) nm.cancel(n.id)
        }
    }

    fun canExact(ctx: Context): Boolean {
        val am = ctx.getSystemService(AlarmManager::class.java)
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms()
    }

    private fun schedule(ctx: Context, item: Item) {
        val am = ctx.getSystemService(AlarmManager::class.java)
        val pi = pending(ctx, item, PendingIntent.FLAG_UPDATE_CURRENT) ?: return
        if (!canExact(ctx)) {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, item.at, pi)
            return
        }
        if (item.alarm) {
            val show = PendingIntent.getActivity(ctx, 0, Intent(ctx, MainActivity::class.java),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            am.setAlarmClock(AlarmManager.AlarmClockInfo(item.at, show), pi)
        } else {
            am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, item.at, pi)
        }
    }

    private fun uri(id: String): Uri = Uri.parse("raptor://reminder/" + Uri.encode(id))

    private fun pending(ctx: Context, item: Item, flag: Int): PendingIntent? {
        val i = item.putInto(Intent(ctx, ReminderReceiver::class.java).setData(uri(item.id)))
        return PendingIntent.getBroadcast(ctx, 0, i, flag or PendingIntent.FLAG_IMMUTABLE)
    }

    private fun actionIntent(ctx: Context, action: String, item: Item): PendingIntent {
        val i = item.putInto(Intent(ctx, ActionReceiver::class.java).setAction(action).setData(uri(item.id)))
        return PendingIntent.getBroadcast(ctx, 0, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    fun notificationId(id: String) = id.hashCode()

    fun ensureChannels(ctx: Context) {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        if (nm.getNotificationChannel(CH_NOTIFY) == null) {
            nm.createNotificationChannel(NotificationChannel(CH_NOTIFY, "Promemoria", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "Promemoria dei task"
                enableVibration(true)
            })
        }
        if (nm.getNotificationChannel(CH_ALARM) == null) {
            val sound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM) ?: Settings.System.DEFAULT_ALARM_ALERT_URI
            nm.createNotificationChannel(NotificationChannel(CH_ALARM, "Sveglie", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "Sveglie e promemoria a sveglia: suonano anche in silenzioso"
                setSound(sound, AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ALARM)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build())
                enableVibration(true)
                vibrationPattern = longArrayOf(0, 800, 400, 800, 400, 800)
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
                setBypassDnd(true)
            })
        }
    }

    /** Il promemoria è arrivato: notifica normale o sveglia. */
    fun show(ctx: Context, item: Item, quiet: Boolean = false) {
        // quiet: una sveglia arrivata tardi si mostra come avviso, senza suonare.
        val ring = item.alarm && !quiet
        ensureChannels(ctx)
        val nid = notificationId(item.id)
        val open = PendingIntent.getActivity(ctx, nid,
            Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val b = NotificationCompat.Builder(ctx, if (ring) CH_ALARM else CH_NOTIFY)
            .setSmallIcon(R.drawable.ic_stat)
            .setColor(0xFFF5A000.toInt())
            .setContentTitle(item.title)
            .setContentText(item.text())
            .setWhen(item.at)
            .setShowWhen(true)
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setContentIntent(open)
            .addExtras(Bundle().apply { putString(EXTRA_ITEM, item.toJson().toString()) })
        // La fine di un pomodoro non è un task: niente Fatto / Posticipa.
        // Eventi e sveglie non si spuntano: solo Posticipa.
        if (item.id != "pomodoro") {
            if (item.isTask) b.addAction(0, "Fatto", actionIntent(ctx, ACTION_DONE, item))
            b.addAction(0, "Tra ${item.snooze} min", actionIntent(ctx, ACTION_SNOOZE, item))
        }
        if (ring) {
            val full = PendingIntent.getActivity(ctx, nid,
                item.putInto(Intent(ctx, AlarmActivity::class.java).setData(uri(item.id))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_USER_ACTION)),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            b.setCategory(NotificationCompat.CATEGORY_ALARM)
                .setFullScreenIntent(full, true)
                .setContentIntent(full)
                .setOngoing(true)
                .setAutoCancel(false)
                .setTimeoutAfter(10 * 60 * 1000L)
                .addAction(0, "Spegni", actionIntent(ctx, ACTION_DISMISS, item))
        } else {
            b.setCategory(NotificationCompat.CATEGORY_REMINDER)
        }
        val n = b.build()
        // La sveglia suona finché non la spegni (o per 10 minuti)
        if (ring) n.flags = n.flags or Notification.FLAG_INSISTENT
        ctx.getSystemService(NotificationManager::class.java).notify(nid, n)
    }

    fun cancelNotification(ctx: Context, id: String) {
        ctx.getSystemService(NotificationManager::class.java).cancel(notificationId(id))
    }

    // ── Azioni da passare all'interfaccia (Fatto, Posticipa) ──────────
    private fun actions(ctx: Context): List<JSONObject> = WidgetRules.objects(
        runCatching { JSONArray(prefs(ctx).getString(KEY_ACTIONS, "[]")) }.getOrNull()
    )

    private fun saveActions(ctx: Context, actions: List<JSONObject>) {
        prefs(ctx).edit().putString(KEY_ACTIONS, JSONArray(actions).toString()).commit()
    }

    /** Le spunte dei widget per il server e l'account di adesso. */
    @Synchronized
    fun widgetActions(ctx: Context, scope: String) =
        actions(ctx).filter { it.optBoolean("widget") && it.optString("scope") == scope }

    /** Il server l'ha ricevuta: resta in coda finché anche la pagina ha i dati nuovi. */
    @Synchronized
    fun confirmWidgetAction(ctx: Context, key: String) {
        val actions = actions(ctx)
        actions.find { it.optString("key") == key }?.put("confirmed", true)
        saveActions(ctx, actions)
    }

    @Synchronized
    fun queueAction(ctx: Context, action: JSONObject) = saveActions(ctx, actions(ctx) + action)

    /** Quelle delle notifiche escono dalla coda; quelle dei widget quando la pagina lo dice (ackWidgetActions). */
    @Synchronized
    fun takeActions(ctx: Context, widget: Boolean): String {
        val all = actions(ctx)
        val scope = Widget.scope(ctx)
        val keep = all.filter { it.optBoolean("widget") && it.optString("scope") == scope }
        if (keep.size != all.size) saveActions(ctx, keep)
        return JSONArray(all.filterNot { it.optBoolean("widget") } + if (widget) keep else emptyList()).toString()
    }

    @Synchronized
    fun ackWidgetActions(ctx: Context, keys: Set<String>) {
        saveActions(ctx, actions(ctx).filterNot { it.optBoolean("widget") && it.optString("key") in keys })
    }
}
