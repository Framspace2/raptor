package it.ranzaware.raptor

import android.app.AlarmManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.UserManager
import org.json.JSONArray
import org.json.JSONObject

/** Scatta all'orario del promemoria. */
class ReminderReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        val item = Reminders.Item.from(intent) ?: return
        if (Reminders.fired(ctx, item)) Reminders.show(ctx, item)
    }
}

/** Pulsanti della notifica e della sveglia: Fatto, Posticipa, Spegni. */
class ActionReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        val item = Reminders.Item.from(intent) ?: return
        Reminders.cancelNotification(ctx, item.id)
        val action = { type: String -> JSONObject().put("type", type).put("id", item.id).put("task", item.task).put("reminders", JSONArray(item.reminders)).put("rang", item.at) }
        when (intent.action) {
            Reminders.ACTION_DONE -> {
                complete(ctx, item, action("done"))
                return
            }
            Reminders.ACTION_SNOOZE -> {
                val at = System.currentTimeMillis() + item.snooze * 60_000L
                if (!item.isTask) {
                    // Sveglia o evento: suona di nuovo tra poco, con un id a parte
                    // per non togliere la prossima volta già programmata.
                    val id = if (item.isSnoozed) item.id else item.id + Reminders.SNOOZED
                    Reminders.add(ctx, item.copy(id = id, at = at, local = ""))
                    return
                }
                Reminders.snooze(ctx, item, at)
                Reminders.queueAction(ctx, action("snooze").put("at", at))
            }
            else -> return
        }
        MainActivity.notifyActions()
    }

    companion object {
        fun complete(ctx: Context, item: Reminders.Item, action: JSONObject) {
            Reminders.queueAction(ctx, action)
            Reminders.done(ctx, item)
            AlarmActivity.close { Rules.ends(item, it) }
            MainActivity.notifyActions()
        }
    }
}

/**
 * Dopo un riavvio, un aggiornamento dell'app o un cambio d'ora. È aperto alle
 * altre app: vale solo per i messaggi del sistema, che le altre non possono
 * mandare. LOCKED_BOOT_COMPLETED arriva prima dello sblocco: lì si leggono solo
 * i promemoria; il resto parte con BOOT_COMPLETED, a telefono sbloccato.
 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        if (intent.action !in ACTIONS) return
        Reminders.rescheduleAll(ctx)
        if (!ctx.getSystemService(UserManager::class.java).isUserUnlocked) return
        AlarmSync.now(ctx)
        Places.registerAll(ctx)
        Widget.updateAll(ctx)
    }

    private companion object {
        val ACTIONS = setOf(Intent.ACTION_LOCKED_BOOT_COMPLETED, Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED,
            Intent.ACTION_TIME_CHANGED, Intent.ACTION_TIMEZONE_CHANGED, AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED)
    }
}
