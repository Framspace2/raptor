package it.ranzaware.raptor

import android.app.Dialog
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import android.util.Log
import android.widget.Toast
import androidx.core.content.IntentCompat
import org.json.JSONArray
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * Aggiornamento dell'app dalle release di GitHub (tag android-v*, file
 * raptor.apk firmato). Si controlla all'avvio, al massimo ogni 6 ore; la
 * versione nuova viene proposta con le note prima del download. Solo per
 * l'APK firmato: la debug ha una firma diversa a ogni build.
 */
object Updater {
    private const val RELEASES = "https://api.github.com/repos/ranzaWARE/raptor/releases"
    private const val PER_PAGE = 100
    private const val MAX_PAGES = 10
    private const val TAG_PREFIX = "android-v"
    private const val APK = "raptor.apk"
    private const val EVERY = 6 * 3600_000L
    private const val WAIT_INSTALL = 10 * 60_000L
    const val ACTION_STATUS = "it.ranzaware.raptor.UPDATE_STATUS"

    data class ReleaseNotes(val version: String, val text: String)
    data class Release(
        val version: String, val url: String, val size: Long, val sha256: String?,
        val notes: List<ReleaseNotes>
    )

    private var running = false
    private var release: Release? = null
    private var prompt: Dialog? = null

    private fun prefs(ctx: Context) = ctx.getSharedPreferences("update", Context.MODE_PRIVATE)

    val enabled: Boolean get() = !BuildConfig.DEBUG

    fun availableVersion(ctx: Context): String = prefs(ctx).getString("availableVersion", "").orEmpty()
        .takeIf { enabled && newer(it, BuildConfig.VERSION_NAME) > 0 }.orEmpty()

    fun automatic(ctx: Context): Boolean = prefs(ctx).getBoolean("automatic", true)

    fun setAutomatic(activity: MainActivity, enabled: Boolean) {
        prefs(activity).edit().putBoolean("automatic", enabled).apply()
        if (enabled) check(activity)
    }

    enum class Request { AUTOMATIC, MANUAL, DETAILS }

    fun check(activity: MainActivity, request: Request = Request.AUTOMATIC) {
        if (!enabled || prompt != null) return
        val p = prefs(activity)
        val installVersion = p.getString("installVersion", null)
        if (installVersion != null && newer(BuildConfig.VERSION_NAME, installVersion) >= 0) {
            p.edit().remove("installAt").remove("installVersion").remove("availableVersion").apply()
            release = null
            activity.js("window.raptorUpdateStatus && window.raptorUpdateStatus()")
        }
        val openDetails = request != Request.AUTOMATIC
        if (!openDetails && !automatic(activity)) return
        val now = System.currentTimeMillis()
        if (running || (!openDetails && now - p.getLong("installAt", 0) < WAIT_INSTALL)) {
            if (openDetails) toast(activity, "Aggiornamento in corso…")
            return
        }
        // Solo il riquadro riusa la release corrente. Il controllo manuale
        // cerca anche una versione successiva a quella già trovata.
        if (request == Request.DETAILS) {
            release?.let { showUpdate(activity, it); return }
        } else if (!openDetails && now - p.getLong("checkedAt", 0) < EVERY) {
            return
        }
        running = true
        Thread {
            val result = runCatching { latest() }
            activity.runOnUiThread {
                running = false
                val rel = result.getOrElse {
                    updateError(activity, openDetails, it)
                    return@runOnUiThread
                }?.takeIf { newer(it.version, BuildConfig.VERSION_NAME) > 0 }
                release = rel
                p.edit().putString("availableVersion", rel?.version).apply()
                if (activity.isFinishing || activity.isDestroyed) return@runOnUiThread
                // Solo ora: senza rete, o con l'app chiusa prima della risposta, si riprova alla prossima apertura.
                p.edit().putLong("checkedAt", now).apply()
                activity.js("window.raptorUpdateStatus && window.raptorUpdateStatus()")
                when {
                    openDetails && rel != null -> showUpdate(activity, rel)
                    openDetails -> toast(activity, "Raptor è aggiornato")
                    rel != null && automatic(activity) && newer(rel.version, p.getString("skipped", "").orEmpty()) > 0 ->
                        offerUpdate(activity, rel)
                }
            }
        }.start()
    }

    private fun offerUpdate(activity: MainActivity, rel: Release) {
        val offer = UpdateOfferDialog(
            activity, rel,
            onLater = { prefs(activity).edit().putString("skipped", rel.version).apply() },
            onDetails = { showUpdate(activity, rel) },
            onUpdate = { applyUpdate(activity, rel) }
        )
        showPrompt(activity, offer)
    }

    private fun showUpdate(activity: MainActivity, rel: Release) {
        showPrompt(activity, UpdateDialog(activity, rel) { applyUpdate(activity, rel) })
    }

    private fun showPrompt(activity: MainActivity, dialog: Dialog) {
        prompt = dialog
        dialog.setOwnerActivity(activity)
        dialog.setOnDismissListener { if (prompt === dialog) prompt = null }
        dialog.show()
    }

    fun dismissPrompt(activity: MainActivity) {
        prompt?.takeIf { it.ownerActivity === activity }?.dismiss()
    }

    private fun applyUpdate(activity: MainActivity, rel: Release) {
        running = true
        val ctx = activity.applicationContext
        toast(activity, "Preparo Raptor ${rel.version}…")
        Thread {
            try {
                val cached = cachedApk(ctx, rel.version)
                install(ctx, cached ?: download(ctx, rel))
            } catch (e: Exception) {
                updateError(activity, true, e)
            } finally {
                activity.runOnUiThread { running = false }
            }
        }.start()
    }

    private fun updateError(activity: MainActivity, show: Boolean, error: Throwable) {
        Log.w("Raptor", "aggiornamento", error)
        if (show) toast(activity, "Aggiornamento non riuscito: ${error.message}")
    }

    private fun toast(activity: MainActivity, text: String) =
        activity.runOnUiThread { Toast.makeText(activity, text, Toast.LENGTH_SHORT).show() }

    /** La release Android più recente con raptor.apk. */
    fun latest(): Release? {
        var best: Release? = null
        val notes = mutableListOf<ReleaseNotes>()
        // Le release del server stanno nello stesso elenco e possono riempire
        // le prime pagine: si va avanti fino a una android-v* già superata.
        for (page in 1..MAX_PAGES) {
            val list = try { releases(page) } catch (e: Exception) {
                if (best == null) throw e
                break // basta quella già trovata
            }
            var reachedInstalled = false
            for (i in 0 until list.length()) {
                val r = list.getJSONObject(i)
                val tag = r.optString("tag_name")
                if (r.optBoolean("draft") || r.optBoolean("prerelease") || !tag.startsWith(TAG_PREFIX)) continue
                val version = tag.removePrefix(TAG_PREFIX)
                if (newer(version, BuildConfig.VERSION_NAME) <= 0) { reachedInstalled = true; continue }
                notes.add(ReleaseNotes(version, cleanNotes((r.opt("body") as? String).orEmpty())))
                val assets = r.optJSONArray("assets") ?: continue
                for (j in 0 until assets.length()) {
                    val a = assets.getJSONObject(j)
                    if (a.optString("name") != APK) continue
                    val digest = a.optString("digest").takeIf { it.startsWith("sha256:") }?.substring(7)
                    val rel = Release(
                        version, a.getString("browser_download_url"), a.optLong("size"), digest, emptyList()
                    )
                    if (best == null || newer(rel.version, best.version) > 0) best = rel
                }
            }
            if (reachedInstalled || list.length() < PER_PAGE) break
        }
        return best?.let { rel ->
            rel.copy(notes = notes.filter { newer(it.version, rel.version) <= 0 }
                .sortedWith { a, b -> newer(b.version, a.version) })
        }
    }

    private fun releases(page: Int): JSONArray {
        val c = URL("$RELEASES?per_page=$PER_PAGE&page=$page").openConnection() as HttpURLConnection
        c.connectTimeout = 15_000
        c.readTimeout = 15_000
        c.setRequestProperty("Accept", "application/vnd.github+json")
        c.setRequestProperty("User-Agent", "Raptor-Android")
        val body = try {
            if (c.responseCode != 200) error("HTTP ${c.responseCode}")
            c.inputStream.bufferedReader().use { it.readText() }
        } finally { c.disconnect() }
        return JSONArray(body)
    }

    private fun cleanNotes(notes: String): String = notes.lineSequence().filterNot { line ->
        line.trimStart().startsWith("Scarica `raptor.apk` qui sotto e installalo sul telefono") ||
            line.trimStart().startsWith("`raptor-debug.apk` serve per le prove.")
    }.joinToString("\n").trim()

    /** > 0 se a è più nuova di b (1.2.10 > 1.2.9). */
    fun newer(a: String, b: String): Int {
        val x = a.split('.', '-').map { it.toIntOrNull() ?: 0 }
        val y = b.split('.', '-').map { it.toIntOrNull() ?: 0 }
        for (i in 0 until maxOf(x.size, y.size)) {
            val d = x.getOrElse(i) { 0 } - y.getOrElse(i) { 0 }
            if (d != 0) return d
        }
        return 0
    }

    private fun dir(ctx: Context) = File(ctx.cacheDir, "update").apply { mkdirs() }

    /** Riutilizza solo l'APK della versione proposta. */
    private fun cachedApk(ctx: Context, version: String): File? {
        val apk = File(dir(ctx), "raptor-$version.apk")
        dir(ctx).listFiles()?.filter { it != apk }?.forEach { it.delete() }
        return apk.takeIf { it.isFile }
    }

    private fun download(ctx: Context, rel: Release): File {
        val part = File(dir(ctx), "download.part")
        val md = MessageDigest.getInstance("SHA-256")
        val c = URL(rel.url).openConnection() as HttpURLConnection
        c.connectTimeout = 15_000
        c.readTimeout = 60_000
        c.setRequestProperty("User-Agent", "Raptor-Android")
        try {
            if (c.responseCode != 200) error("HTTP ${c.responseCode}")
            c.inputStream.use { input ->
                part.outputStream().use { out ->
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        md.update(buf, 0, n)
                        out.write(buf, 0, n)
                    }
                }
            }
        } finally { c.disconnect() }
        val hex = md.digest().joinToString("") { "%02x".format(it) }
        if ((rel.size > 0 && part.length() != rel.size) || (rel.sha256 != null && !rel.sha256.equals(hex, true))) {
            part.delete()
            error("file scaricato non valido")
        }
        val apk = File(dir(ctx), "raptor-${rel.version}.apk")
        if (!part.renameTo(apk)) error("impossibile salvare l'aggiornamento")
        return apk
    }

    /** Installa sopra la versione attuale. Android chiede conferma se serve. */
    private fun install(ctx: Context, apk: File) {
        val version = apk.name.removePrefix("raptor-").removeSuffix(".apk")
        val installer = ctx.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        params.setAppPackageName(ctx.packageName)
        if (Build.VERSION.SDK_INT >= 31) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        val id = installer.createSession(params)
        // Una sessione lasciata a metà resta sul telefono con la sua copia dell'APK.
        try { installer.openSession(id).use { s ->
            s.openWrite(APK, 0, apk.length()).use { out ->
                apk.inputStream().use { it.copyTo(out) }
                s.fsync(out)
            }
            val intent = Intent(ctx, UpdateReceiver::class.java).setAction(ACTION_STATUS)
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
            prefs(ctx).edit()
                .putLong("installAt", System.currentTimeMillis())
                .putString("installVersion", version)
                .apply()
            s.commit(PendingIntent.getBroadcast(ctx, id, intent, flags).intentSender)
        } } catch (e: Exception) {
            prefs(ctx).edit().remove("installAt").remove("installVersion").apply()
            try { installer.abandonSession(id) } catch (_: Exception) {}
            throw e
        }
    }

    fun onStatus(ctx: Context, intent: Intent) {
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        when (status) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                val confirm = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent::class.java) ?: return
                confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                try { ctx.startActivity(confirm) } catch (e: Exception) {
                    // Il dettaglio resta disponibile nelle impostazioni se Android blocca la conferma.
                    prefs(ctx).edit().remove("installAt").remove("installVersion").apply()
                }
            }
            PackageInstaller.STATUS_SUCCESS -> Unit
            PackageInstaller.STATUS_FAILURE_ABORTED ->
                prefs(ctx).edit().remove("installAt").remove("installVersion").apply()
            else -> {
                Log.w("Raptor", "aggiornamento: $status ${intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)}")
                // Firma diversa o file rovinato: si scarica di nuovo al prossimo controllo.
                dir(ctx).listFiles()?.forEach { it.delete() }
                prefs(ctx).edit().remove("installAt").remove("installVersion").apply()
                Toast.makeText(ctx, "Installazione dell’aggiornamento non riuscita", Toast.LENGTH_LONG).show()
            }
        }
    }
}

/** Esito dell'installazione dell'aggiornamento. */
class UpdateReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        if (intent.action == Updater.ACTION_STATUS) Updater.onStatus(ctx, intent)
    }
}
