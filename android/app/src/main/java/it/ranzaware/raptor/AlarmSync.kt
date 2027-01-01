package it.ranzaware.raptor

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.SystemClock
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import org.json.JSONArray
import org.json.JSONObject
import java.net.URL
import java.security.KeyStore
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.time.ZoneId
import java.util.concurrent.TimeUnit
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLPeerUnverifiedException
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager

/**
 * Le sveglie create dal PC devono suonare anche se l'app sul telefono non
 * viene aperta: ogni 15 minuti (e all'avvio del telefono) si chiedono al
 * server le sveglie e si programmano con AlarmManager, senza l'interfaccia.
 * Il giro parte da un allarme esatto: un lavoro di WorkManager che usa la rete
 * può aspettare altri 31 minuti, perché Android ne fa partire diversi insieme.
 * Il lavoro periodico resta di riserva, e riprova quando la rete torna.
 */
object AlarmSync {
    private const val PREFS = "raptor"
    private const val KEY_SERVER = "server"
    private const val WORK = "sveglie"
    private const val KEY_DONE = "sveglieFatte"
    private const val EVERY = 15 * 60_000L
    private const val RECENT = 10 * 60_000L
    private const val NOW = "subito"

    /** Server e token collegati nell'app (da store.js), o null se scollegato. */
    fun setServer(ctx: Context, json: String?) {
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val cfg = try { if (json.isNullOrBlank() || json == "null") null else JSONObject(json) } catch (e: Exception) { null }
        val wm = WorkManager.getInstance(ctx)
        val next = cfg?.takeIf { it.optString("url").isNotEmpty() && it.optString("token").isNotEmpty() }
            ?.let { JSONObject().put("url", it.getString("url")).put("token", it.getString("token")).toString() }
        if (next != p.getString(KEY_SERVER, null)) Widget.newScope(ctx)
        if (next == null) {
            p.edit().remove(KEY_SERVER).apply()
            wm.cancelUniqueWork(WORK)
            tick(ctx)
            return
        }
        p.edit().putString(KEY_SERVER, next).apply()
        schedule(ctx)
    }

    fun schedule(ctx: Context, policy: ExistingPeriodicWorkPolicy = ExistingPeriodicWorkPolicy.KEEP) {
        val net = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
        WorkManager.getInstance(ctx).enqueueUniquePeriodicWork(WORK, policy,
            PeriodicWorkRequestBuilder<Job>(15, TimeUnit.MINUTES).setConstraints(net).build())
        tick(ctx)
    }

    /** Programma il prossimo giro; senza server o senza allarmi esatti lo toglie e resta il lavoro periodico. */
    fun tick(ctx: Context) {
        val am = ctx.getSystemService(AlarmManager::class.java)
        val pi = PendingIntent.getBroadcast(ctx, 0, Intent(ctx, SyncReceiver::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        if (server(ctx) == null || !Reminders.canExact(ctx)) return am.cancel(pi)
        val at = SystemClock.elapsedRealtime() + EVERY
        try {
            // Prima di Android 12, a telefono addormentato, passa un solo allarme per app ogni 9 minuti:
            // quel posto resta ai promemoria, e il giro aspetta che il telefono si svegli.
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) am.setExact(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, pi)
            else am.setExactAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, pi)
        } catch (_: SecurityException) { /* permesso tolto proprio adesso: resta il lavoro periodico */ }
    }

    /**
     * Sveglie e widget, uno alla volta: l'allarme e il lavoro periodico possono partire insieme.
     * Il lavoro periodico (always = false) non ripete un giro appena fatto.
     */
    @Synchronized
    fun sync(ctx: Context, always: Boolean = true) {
        if (!always && recent(ctx)) return
        run(ctx)
        WidgetSync.run(ctx)
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putLong(KEY_DONE, SystemClock.elapsedRealtime()).apply()
    }

    /** Dopo un riavvio il conto riparte da zero. */
    private fun recent(ctx: Context) = SystemClock.elapsedRealtime() -
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getLong(KEY_DONE, Long.MAX_VALUE) in 0 until RECENT

    /**
     * Subito, una volta (dopo un riavvio). Con CANCEL_AND_REENQUEUE riparte da capo anche il giro
     * periodico: dopo molti errori WorkManager lo tiene fermo fino a 5 ore.
     */
    fun now(ctx: Context, policy: ExistingPeriodicWorkPolicy = ExistingPeriodicWorkPolicy.KEEP) {
        if (ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_SERVER, null) == null) return
        val net = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
        WorkManager.getInstance(ctx).enqueueUniqueWork("$WORK-ora", ExistingWorkPolicy.REPLACE,
            OneTimeWorkRequestBuilder<Job>().addTag(NOW).setConstraints(net).build())
        schedule(ctx, policy)
    }

    class Job(ctx: Context, params: WorkerParameters) : Worker(ctx, params) {
        override fun doWork(): Result = try { sync(applicationContext, NOW in tags); Result.success() } catch (e: Exception) {
            android.util.Log.w("Raptor", "sync sveglie", e)
            Result.retry()
        }
    }

    private fun run(ctx: Context) {
        // Se intanto l'interfaccia ha passato il suo elenco, la risposta può
        // essere più vecchia: si richiede.
        repeat(3) {
            val seen = Reminders.changes()
            val asked = System.currentTimeMillis()
            val clocks = fetch(ctx) ?: return
            if (Reminders.setClocks(ctx, clocks, asked, seen)) return
        }
    }

    private fun fetch(ctx: Context): List<Reminders.Item>? {
        val cfg = server(ctx) ?: return null
        val c = connection(ctx, cfg, "/api/alarms")
        val body = try {
            if (c.responseCode != 200) return null
            c.inputStream.bufferedReader().use { it.readText() }
        } finally { c.disconnect() }
        val arr = JSONObject(body).optJSONArray("alarms") ?: JSONArray()
        val now = System.currentTimeMillis()
        return (0 until arr.length()).mapNotNull { i -> item(arr.getJSONObject(i), now) }
    }

    fun server(ctx: Context): String? =
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_SERVER, null)

    fun connection(ctx: Context, raw: String, path: String): java.net.HttpURLConnection {
        val cfg = JSONObject(raw)
        val url = URL(cfg.getString("url").trimEnd('/') + path)
        val c = url.openConnection() as java.net.HttpURLConnection
        if (c is HttpsURLConnection) pinned(ctx, url)?.let { (factory, ok) -> c.sslSocketFactory = factory; c.hostnameVerifier = ok }
        c.setRequestProperty("Authorization", "Bearer " + cfg.getString("token"))
        c.setRequestProperty("Accept", "application/json")
        c.connectTimeout = 15000
        c.readTimeout = 15000
        return c
    }

    /** La prossima volta di una sveglia del server, o null se spenta. */
    private fun item(a: JSONObject, now: Long): Reminders.Item? {
        if (a.optInt("deleted") == 1 || a.optInt("enabled", 1) == 0) return null
        val text = { k: String -> if (a.isNull(k)) "" else a.optString(k) }
        val zone = ZoneId.systemDefault()
        val at = Rules.next(text("time"), text("days"), text("date"), text("skip"), now, zone) ?: return null
        return Reminders.Item("al:" + a.getString("id"), at, text("label").ifEmpty { "Sveglia" }, Rules.alarmBody(text("time"), text("days")), true,
            "clock", text("time"), text("days"), text("skip"), a.optInt("snooze", 10).coerceIn(1, 60), Rules.stamp(at, zone))
    }

    /**
     * Server con certificato self-signed: vale l'impronta accettata nell'app
     * (MainActivity.trustOnFirstUse, preferenze "certs"). Senza impronta si
     * usano solo le CA del telefono.
     */
    private fun pinned(ctx: Context, url: URL): Pair<javax.net.ssl.SSLSocketFactory, javax.net.ssl.HostnameVerifier>? {
        val host = "${url.host}:${if (url.port == -1) 443 else url.port}"
        val fp = ctx.getSharedPreferences("certs", Context.MODE_PRIVATE).getString(host, null) ?: return null
        val tmf = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply { init(null as KeyStore?) }
        val system = tmf.trustManagers.filterIsInstance<X509TrustManager>().first()
        val sha = { cert: X509Certificate -> MessageDigest.getInstance("SHA-256").digest(cert.encoded).joinToString("") { "%02X".format(it) } }
        val tm = object : X509TrustManager {
            override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) = system.checkClientTrusted(chain, authType)
            override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
                try { system.checkServerTrusted(chain, authType) } catch (e: CertificateException) {
                    if (chain.isEmpty() || sha(chain[0]) != fp) throw e
                }
            }
            override fun getAcceptedIssuers(): Array<X509Certificate> = system.acceptedIssuers
        }
        val ssl = SSLContext.getInstance("TLS").apply { init(null, arrayOf(tm), null) }
        val default = HttpsURLConnection.getDefaultHostnameVerifier()
        // Il certificato accettato a mano vale anche se il nome non coincide (es. IP), pure quando
        // il telefono ne riconosce la CA: conta l'impronta, non come è andato il controllo sopra.
        return ssl.socketFactory to javax.net.ssl.HostnameVerifier { h, s ->
            default.verify(h, s) || (try { s.peerCertificates.firstOrNull() as? X509Certificate } catch (e: SSLPeerUnverifiedException) { null })?.let(sha) == fp
        }
    }
}

/** L'allarme ogni 15 minuti: programma il prossimo, poi chiede al server. */
class SyncReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        val app = ctx.applicationContext
        AlarmSync.tick(app)
        if (AlarmSync.server(app) == null) return
        val result = goAsync()
        Thread {
            val work = Thread {
                try { AlarmSync.sync(app) } catch (e: Exception) { android.util.Log.w("Raptor", "sync sveglie", e) }
            }
            work.start()
            // Android chiude l'app se un broadcast resta aperto troppo: un server che non risponde si lascia al giro dopo.
            work.join(25_000)
            result.finish()
        }.start()
    }
}
