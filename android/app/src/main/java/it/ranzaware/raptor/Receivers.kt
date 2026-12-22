package it.ranzaware.raptor

import android.app.AlarmManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.UserManager
import org.json.JSONObject
import java.time.ZoneId

/** Scatta all'orario del promemoria. */
class ReminderReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        val item = Reminders.Item.from(intent) ?: return
        Reminders.remove(ctx, item.id)
        Reminders.show(ctx, item)
        // Sveglia che si ripete: si programma subito la prossima volta.
        if (item.kind == "clock" && !item.isSnoozed) {
            val zone = ZoneId.systemDefault()
            if (item.days.isNotEmpty()) Rules.next(item.time, item.days, "", item.skip, maxOf(System.currentTimeMillis(), item.at) + 1000, zone)
                ?.let { Reminders.add(ctx, item.copy(at = it, local = Rules.stamp(it, zone))) }
        }
    }
}

/** Pulsanti della notifica e della sveglia: Fatto, Posticipa, Spegni. */
class ActionReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        val item = Reminders.Item.from(intent) ?: return
        Reminders.cancelNotification(ctx, item.id)
        when (intent.action) {
            Reminders.ACTION_DONE -> {
                Reminders.remove(ctx, item.id)
                Reminders.queueAction(ctx, JSONObject().put("type", "done").put("id", item.id))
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
                Reminders.add(ctx, item.copy(at = at, local = ""))
                Reminders.queueAction(ctx, JSONObject().put("type", "snooze").put("id", item.id).put("at", at))
            }
            else -> return
        }
        MainActivity.notifyActions()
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
