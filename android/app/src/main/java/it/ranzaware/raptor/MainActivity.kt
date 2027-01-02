package it.ranzaware.raptor

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlertDialog
import android.app.NotificationManager
import android.app.UiModeManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.DocumentsContract
import android.provider.Settings
import android.speech.RecognizerIntent
import android.util.Base64
import android.location.LocationManager
import android.view.View
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.SslErrorHandler
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.addCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.Lifecycle
import androidx.webkit.WebViewAssetLoader
import androidx.work.ExistingPeriodicWorkPolicy
import org.json.JSONArray
import org.json.JSONObject
import java.io.OutputStream
import java.lang.ref.WeakReference
import java.security.MessageDigest

/**
 * L'interfaccia di Raptor è dentro l'app (assets/web, copiata da
 * backend/public) e i task stanno sul telefono: si usa senza rete e senza
 * server. Collegando un server dalle impostazioni, si sincronizzano.
 */
class MainActivity : ComponentActivity() {

    companion object {
        const val ORIGIN = "https://appassets.androidplatform.net"
        private var current: WeakReference<MainActivity>? = null

        /** Un'azione dalla notifica: se l'app è aperta la applica subito. */
        fun notifyActions() {
            current?.get()?.let { a -> a.runOnUiThread { a.js("window.RaptorStore && RaptorStore.takeNativeActions()") } }
        }
    }

    private lateinit var web: WebView
    @Volatile internal var pageClosing = false
        private set
    // La legge anche il ponte con la pagina, da un altro thread (permissionStatus).
    private val pendingSsl = java.util.concurrent.ConcurrentHashMap<String, MutableList<SslErrorHandler>>()

    // Scelta di file dalla pagina (allegati, import da Todoist)
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    /** Chiude la domanda della pagina ancora aperta, rispondendo «Annulla». */
    private var closeAsk: (() -> Unit)? = null
    private val pickFiles = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        val callback = fileCallback
        fileCallback = null
        if (!pageClosing) callback?.onReceiveValue(chosen(r.resultCode, r.data))
        // Scelta o annullata: la pagina può chiedere quello che aveva rimandato.
        js("window.raptorFileChiuso && raptorFileChiuso()")
    }

    /** I file scelti: parseResult legge solo il primo, gli altri stanno in clipData. */
    private fun chosen(code: Int, data: Intent?): Array<Uri>? {
        val clip = data?.clipData?.takeIf { code == RESULT_OK && it.itemCount > 0 } ?: return WebChromeClient.FileChooserParams.parseResult(code, data)
        return (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri }.toTypedArray()
    }

    // Salvataggio di un file creato dalla pagina (copia dei dati): si sceglie
    // dove, poi la pagina lo manda a pezzi con saveChunk.
    private var saveUri: Uri? = null
    private var saveOut: OutputStream? = null
    private val pickSave = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        if (pageClosing) return@registerForActivityResult
        val uri = if (r.resultCode == RESULT_OK) r.data?.data else null
        val out = uri?.let {
            synchronized(this) {
                saveUri = it
                saveOut = try { contentResolver.openOutputStream(it, "wt") } catch (e: Exception) { android.util.Log.w("Raptor", "saveFile", e); null }
                saveOut
            }
        }
        val ok = out != null
        if (uri != null && !ok) endSave(false)
        val answer = if (ok) "ok" else if (uri == null) "cancel" else "error"
        // Se nel frattempo la pagina è ripartita non c'è più nessuno che scrive: via il file vuoto.
        evaluate("window.raptorSave ? (raptorSave('$answer'), true) : false") {
            if (out != null && it != "true") synchronized(this) {
                if (saveOut === out) endSave(false)
            }
        }
    }

    fun startSave(name: String, mime: String) {
        val i = Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType(mime.ifEmpty { "application/octet-stream" }).putExtra(Intent.EXTRA_TITLE, name)
        try { pickSave.launch(i) } catch (e: ActivityNotFoundException) { js("window.raptorSave && raptorSave('error')") }
    }

    @Synchronized
    fun writeSave(data: ByteArray): Boolean {
        if (pageClosing) return false
        val out = saveOut ?: return false
        return try { out.write(data); true } catch (e: Exception) { android.util.Log.w("Raptor", "saveFile", e); false }
    }

    /** Chiude il file; se qualcosa è andato storto lo cancella, così non resta una copia a metà. */
    @Synchronized
    fun endSave(ok: Boolean): Boolean {
        val closed = try { saveOut?.close(); saveOut != null } catch (e: Exception) { false }
        val done = ok && closed && !pageClosing
        if (!done) saveUri?.let { try { DocumentsContract.deleteDocument(contentResolver, it) } catch (_: Exception) {} }
        saveOut = null
        saveUri = null
        return done
    }

    // Dettatura con il riconoscimento vocale di sistema (italiano)
    private val speech = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        val text = r.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()
        js("window.raptorVoice && raptorVoice(" + JSONObject.quote(text ?: "") + ")")
    }

    // Posizione: prima «mentre usi l'app», poi «sempre» per gli avvisi ad app chiusa
    private val askLocation = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        if (Places.hasForeground(this) && !Places.hasBackground(this)) askBackground.launch(Manifest.permission.ACCESS_BACKGROUND_LOCATION)
        Places.registerAll(this)
        refreshUi()
    }
    private val askBackground = registerForActivityResult(ActivityResultContracts.RequestPermission()) {
        Places.registerAll(this)
        refreshUi()
    }

    // Il comando del widget da cui si è aperta, finché la pagina non lo prende
    @Volatile private var pendingWidget: String? = null

    @Synchronized
    fun takeWidgetCommand(): String {
        val command = pendingWidget
        pendingWidget = null
        return command ?: ""
    }

    private fun widgetCommand(intent: Intent?): String? {
        if (intent?.action != Widget.ACTION_COMPOSE) return null
        val uri = intent.data
        return JSONObject().put("command", uri?.authority ?: "add")
            .put("value", uri?.lastPathSegment ?: if (uri == null) "today" else "").toString()
    }

    private var askedAt = 0L
    private val askNotifications = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        // Negato senza che la richiesta sia comparsa (risposta immediata): vale come rifiuto definitivo.
        // Succede se il permesso, negato due volte, è stato riattivato e poi tolto dalle impostazioni.
        if (canAskNotifications() && !granted && SystemClock.elapsedRealtime() - askedAt < 500)
            getSharedPreferences("permissions", MODE_PRIVATE).edit().putBoolean("notificationsDenied", true).apply()
        refreshUi()
    }
    private val askLocalNetwork = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (canAskLocalNetwork() && !granted && SystemClock.elapsedRealtime() - askedAt < 500)
            getSharedPreferences("permissions", MODE_PRIVATE).edit().putBoolean("localNetworkDenied", true).apply()
        localNetworkChanged()
        refreshUi()
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        current = WeakReference(this)
        Reminders.ensureChannels(this)
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)

        web = WebView(this)
        web.setBackgroundColor(Color.TRANSPARENT)
        val root = FrameLayout(this)
        root.addView(web, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        setContentView(root)
        // Dopo setContentView: splash e sfondo all'avvio restano quelli del manifest.
        applyDialogTheme()
        // Lo sfondo d'avvio è chiaro anche col tema dell'app scuro: icone scure finché la pagina non applica il suo.
        WindowInsetsControllerCompat(window, window.decorView).apply {
            isAppearanceLightStatusBars = true
            isAppearanceLightNavigationBars = true
        }
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val b = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime())
            v.setPadding(b.left, b.top, b.right, b.bottom)
            WindowInsetsCompat.CONSUMED
        }

        val assets = WebViewAssetLoader.AssetsPathHandler(this)
        val loader = WebViewAssetLoader.Builder()
            .addPathHandler("/") { path -> assets.handle("web/" + path.ifEmpty { "index.html" }) }
            .build()

        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
        }
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                loader.shouldInterceptRequest(request.url)?.apply {
                    // RaptorNative si vede da ogni frame: la pagina non ne può incorporare nessuno (#197).
                    responseHeaders = responseHeaders.orEmpty() + ("Content-Security-Policy" to "frame-src 'none'; object-src 'none'; base-uri 'self'")
                }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (pageClosing) return true
                // Solo la pagina dell'app: lo stesso nome in http o su un'altra porta non lo serve l'app, e qui avrebbe RaptorNative.
                if ("${request.url.scheme}://${request.url.encodedAuthority}" == ORIGIN) return false
                // Un indirizzo che nessuno apre, o che Android rifiuta (file://), non deve chiudere l'app.
                try { startActivity(Intent(Intent.ACTION_VIEW, request.url)) } catch (e: Exception) { android.util.Log.w("Raptor", "link", e) }
                return true
            }

            override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
                trustOnFirstUse(handler, error)
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            // Quelle di serie hanno nel titolo l'indirizzo della pagina.
            override fun onJsAlert(view: WebView, url: String, message: String, result: JsResult) = ask(message, result, false)

            override fun onJsConfirm(view: WebView, url: String, message: String, result: JsResult) = ask(message, result, true)

            override fun onJsPrompt(view: WebView, url: String, message: String, defaultValue: String?, result: JsPromptResult): Boolean {
                val input = EditText(this@MainActivity).apply { setText(defaultValue); setSelection(text.length) }
                return ask(message, result, true, input) { result.confirm(input.text.toString()) }
            }

            private fun ask(message: String, result: JsResult, choice: Boolean, input: View? = null, confirm: () -> Unit = { result.confirm() }): Boolean {
                if (pageClosing || isFinishing || isDestroyed) { result.cancel(); return true }
                val dialog = AlertDialog.Builder(this@MainActivity)
                    .setMessage(message)
                    .setPositiveButton(android.R.string.ok) { _, _ -> closeAsk = null; confirm() }
                    .apply { if (choice) setNegativeButton(android.R.string.cancel) { _, _ -> closeAsk = null; result.cancel() } }
                    .setOnCancelListener { closeAsk = null; result.cancel() }
                    .create()
                if (input != null) {
                    val side = (20 * resources.displayMetrics.density).toInt()
                    dialog.setView(input, side, 0, side, 0)
                }
                closeAsk = { result.cancel(); dialog.dismiss() }
                dialog.show()
                return true
            }

            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                if (pageClosing) return false
                fileCallback?.onReceiveValue(null)
                fileCallback = callback
                return try {
                    pickFiles.launch(params.createIntent().putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE))
                    true
                } catch (e: ActivityNotFoundException) {
                    fileCallback = null
                    js("window.raptorFileChiuso && raptorFileChiuso()")
                    false
                }
            }
        }
        web.addJavascriptInterface(Bridge(this), "RaptorNative")

        // Riaperta dai recenti o ricreata dal sistema, l'activity ha ancora l'intent del + di allora.
        if (savedInstanceState == null && (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) == 0) {
            pendingWidget = widgetCommand(intent)
        }
        if (savedInstanceState == null || web.restoreState(savedInstanceState) == null) web.loadUrl("$ORIGIN/index.html")

        onBackPressedDispatcher.addCallback(this) {
            evaluate("window.raptorBack ? raptorBack() : false") { r ->
                if (r != "true") {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                    isEnabled = true
                }
            }
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        if (!pageClosing) web.saveState(outState)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        pendingWidget = widgetCommand(intent) ?: return
        // Se la pagina non è ancora pronta, legge il comando al suo avvio.
        js("window.raptorWidget && raptorWidget()")
    }

    fun listen() {
        val i = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE, "it-IT")
            .putExtra(RecognizerIntent.EXTRA_PROMPT, "Di' il task")
        try { speech.launch(i) } catch (e: ActivityNotFoundException) { js("window.raptorVoice && raptorVoice(null)") }
    }

    fun requestLocation() {
        if (!Places.hasForeground(this)) askLocation.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
        else if (!Places.hasBackground(this)) askBackground.launch(Manifest.permission.ACCESS_BACKGROUND_LOCATION)
        else refreshUi()
    }

    /** Posizione attuale per «Qui»: risposta a window.raptorLocated(lat, lng) o (null). */
    @SuppressLint("MissingPermission")
    fun locate() {
        if (!Places.hasForeground(this)) { js("window.raptorLocated && raptorLocated(null)"); return }
        val lm = getSystemService(LocationManager::class.java)
        val provider = if (lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) LocationManager.GPS_PROVIDER else LocationManager.NETWORK_PROVIDER
        val done = { l: android.location.Location? ->
            val best = l ?: lm.getLastKnownLocation(LocationManager.NETWORK_PROVIDER) ?: lm.getLastKnownLocation(LocationManager.GPS_PROVIDER)
            runOnUiThread { js(if (best != null) "window.raptorLocated && raptorLocated(${best.latitude}, ${best.longitude})" else "window.raptorLocated && raptorLocated(null)") }
        }
        try {
            if (Build.VERSION.SDK_INT >= 30) lm.getCurrentLocation(provider, null, mainExecutor) { done(it) }
            else done(lm.getLastKnownLocation(provider))
        } catch (e: Exception) { done(null) }
    }

    override fun onResume() {
        super.onResume()
        current = WeakReference(this)
        localNetworkChanged()
        refreshUi()
        Updater.check(this)
    }

    override fun onDestroy() {
        pageClosing = true
        Updater.dismissPrompt(this)
        // Una domanda della pagina ancora aperta: senza risposta il JavaScript resterebbe fermo.
        closeAsk?.invoke()
        closeAsk = null
        fileCallback?.onReceiveValue(null)
        fileCallback = null
        pendingSsl.keys.toList().forEach { resolveSsl(it, false) }
        if (current?.get() === this) current = null
        if (::web.isInitialized) {
            (web.parent as? ViewGroup)?.removeView(web)
            web.destroy()
        }
        // Il callback di raptorSave può sparire insieme alla pagina.
        endSave(false)
        super.onDestroy()
    }

    private fun evaluate(code: String, onResult: ((String?) -> Unit)? = null) {
        if (pageClosing || !::web.isInitialized) return
        val callback = onResult?.let { receive -> ValueCallback<String> { if (!pageClosing) receive(it) } }
        web.evaluateJavascript(code, callback)
    }

    fun js(code: String) = evaluate(code)

    /** I permessi possono cambiare nelle impostazioni di sistema. */
    fun refreshUi() = js("window.RaptorStore && (RaptorStore.takeNativeActions(), RaptorStore.scheduleNative(), window.raptorRender && raptorRender())")

    /**
     * Android ha ancora una richiesta da mostrare per questo permesso? Dopo due rifiuti no, e
     * chiederla non fa niente. Prima di ogni richiesta e dopo il secondo rifiuto «rationale» è
     * falso allo stesso modo: li distingue l'averlo visto vero, cioè un rifiuto già avvenuto.
     */
    private fun canAsk(permission: String, denied: String): Boolean {
        val prefs = getSharedPreferences("permissions", MODE_PRIVATE)
        if (ContextCompat.checkSelfPermission(this, permission) == PackageManager.PERMISSION_GRANTED) {
            prefs.edit().remove(denied).apply()
            return false
        }
        val rationale = shouldShowRequestPermissionRationale(permission)
        if (rationale) prefs.edit().putBoolean(denied, true).apply()
        return rationale || !prefs.getBoolean(denied, false)
    }
    private fun canAskNotifications() = Build.VERSION.SDK_INT >= 33 && canAsk(Manifest.permission.POST_NOTIFICATIONS, "notificationsDenied")
    private fun canAskLocalNetwork() = Build.VERSION.SDK_INT >= 37 && canAsk(Manifest.permission.ACCESS_LOCAL_NETWORK, "localNetworkDenied")

    /** Da Android 17 un server sulla stessa rete si raggiunge solo con questo permesso; con una VPN non serve. */
    private fun hasLocalNetwork() = Build.VERSION.SDK_INT < 37 ||
        ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_LOCAL_NETWORK) == PackageManager.PERMISSION_GRANTED

    /** Appena il permesso arriva, dalla richiesta o dalle impostazioni, sveglie e widget ripartono subito. */
    private fun localNetworkChanged() {
        val prefs = getSharedPreferences("permissions", MODE_PRIVATE)
        val has = hasLocalNetwork()
        if (has && prefs.getBoolean("localNetworkMissing", false)) AlarmSync.now(this, ExistingPeriodicWorkPolicy.CANCEL_AND_REENQUEUE)
        prefs.edit().putBoolean("localNetworkMissing", !has).apply()
    }

    fun requestLocalNetwork() {
        if (canAskLocalNetwork()) {
            askedAt = SystemClock.elapsedRealtime()
            askLocalNetwork.launch(Manifest.permission.ACCESS_LOCAL_NETWORK)
        } else openSettings("localNetwork")
    }

    fun requestNotifications() {
        if (canAskNotifications()) {
            askedAt = SystemClock.elapsedRealtime()
            askNotifications.launch(Manifest.permission.POST_NOTIFICATIONS)
        } else openSettings("notifications")
    }

    fun openSettings(which: String) {
        val pkg = Uri.parse("package:$packageName")
        val intent = when {
            which == "exact" && Build.VERSION.SDK_INT >= 31 -> Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, pkg)
            which == "fullscreen" && Build.VERSION.SDK_INT >= 34 -> Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, pkg)
            which == "localNetwork" -> Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, pkg)
            else -> Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
        }
        try { startActivity(intent) } catch (e: ActivityNotFoundException) {
            startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, pkg))
        }
    }

    fun permissionStatus(): JSONObject = permissionStatusBase()
        .put("location", Places.hasForeground(this)).put("backgroundLocation", Places.hasBackground(this))
        .put("localNetwork", hasLocalNetwork()).put("askLocalNetwork", canAskLocalNetwork())
        .put("askingCertificate", pendingSsl.isNotEmpty())

    private fun permissionStatusBase(): JSONObject {
        val nm = getSystemService(NotificationManager::class.java)
        val notif = nm.areNotificationsEnabled()
        val full = Build.VERSION.SDK_INT < 34 || nm.canUseFullScreenIntent()
        return JSONObject().put("notifications", notif).put("askNotifications", canAskNotifications()).put("exactAlarms", Reminders.canExact(this)).put("fullScreen", full)
    }

    /** Tema scuro del telefono: serve al tema «Automatico» della pagina. */
    fun isNight() = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        // Qui e non solo dalla pagina: in Automatico vale anche con la guida aperta o la pagina non ancora caricata.
        applyDialogTheme()
        paintBars()
        js("window.raptorNight && window.raptorNight(${isNight()})")
    }

    @Suppress("DEPRECATION")
    private fun vibrator(): Vibrator = if (Build.VERSION.SDK_INT >= 31) (getSystemService(VIBRATOR_MANAGER_SERVICE) as VibratorManager).defaultVibrator
        else getSystemService(VIBRATOR_SERVICE) as Vibrator

    /** Vibrazione breve per i gesti (swipe, trascinamento, selezione). */
    fun buzz(ms: Long) {
        val v = vibrator()
        if (v.hasVibrator()) v.vibrate(VibrationEffect.createOneShot(ms.coerceIn(1L, 200L), VibrationEffect.DEFAULT_AMPLITUDE))
    }

    private fun appearance() = getSharedPreferences("appearance", MODE_PRIVATE)

    internal fun updateDarkTheme(): Boolean = when (appearance().getString("theme", null)) {
        "dark" -> true
        "light", "eink" -> false
        else -> isNight()
    }

    /** Le finestre di sistema prendono il tema dell'activity nel momento in cui si aprono: basta cambiarlo, senza ricrearla. */
    private fun applyDialogTheme() {
        // Da Android 12 il tema si dà anche alla configurazione dell'app: alcuni colori della WebView guardano quella.
        // Dipende solo dalla scelta: per una sola app AUTO vuol dire «segui il telefono» (nei sorgenti di Android
        // toglie la forzatura), non «secondo l'ora» come dice la documentazione. isNight() poi lo rilegge.
        if (Build.VERSION.SDK_INT >= 31) getSystemService(UiModeManager::class.java).setApplicationNightMode(
            when (appearance().getString("theme", null)) {
                "dark" -> UiModeManager.MODE_NIGHT_YES
                "light", "eink" -> UiModeManager.MODE_NIGHT_NO
                else -> UiModeManager.MODE_NIGHT_AUTO
            })
        setTheme(if (updateDarkTheme()) R.style.Theme_Raptor_Scuro else R.style.Theme_Raptor)
    }

    fun applyTheme(theme: String) {
        appearance().edit().putString("theme", theme).apply()
        applyDialogTheme()
        paintBars()
    }

    /** Sfondo e icone delle barre di sistema col tema dell'app: in Automatico seguono il telefono. */
    private fun paintBars() {
        val dark = updateDarkTheme()
        window.decorView.setBackgroundColor(Color.parseColor(if (dark) "#15191F" else "#F3F5F7"))
        WindowInsetsControllerCompat(window, window.decorView).apply {
            isAppearanceLightStatusBars = !dark
            isAppearanceLightNavigationBars = !dark
        }
    }

    // ── Certificati self-signed: si accetta l'impronta la prima volta ──
    private fun trustOnFirstUse(handler: SslErrorHandler, error: SslError) {
        if (pageClosing) { handler.cancel(); return }
        val cert = error.certificate.x509Certificate
        if (cert == null) { handler.cancel(); return }
        val fp = MessageDigest.getInstance("SHA-256").digest(cert.encoded).joinToString("") { "%02X".format(it) }
        val u = Uri.parse(error.url)
        val host = "${u.host}:${if (u.port == -1) 443 else u.port}"
        val prefs = getSharedPreferences("certs", Context.MODE_PRIVATE)
        val known = prefs.getString(host, null)
        if (known == fp) { handler.proceed(); return }
        pendingSsl[host]?.let { it.add(handler); return }
        pendingSsl[host] = mutableListOf(handler)
        if (isFinishing) { resolveSsl(host, false); return }
        val title = if (known != null) "Il certificato del server è cambiato" else "Certificato non verificato"
        val msg = (if (known != null) "Attenzione: il server $host presenta un certificato diverso da quello accettato in precedenza.\n\n" else "Il server $host usa un certificato che il telefono non conosce.\n\n") +
            "Impronta SHA-256:\n${fp.chunked(2).joinToString(":")}\n\n" +
            "Accetta solo se corrisponde a quella del tuo server:\ndocker exec raptor openssl x509 -in /app/certs/server.crt -noout -fingerprint -sha256"
        AlertDialog.Builder(this)
            .setTitle(title)
            .setMessage(msg)
            .setCancelable(false)
            .setPositiveButton("Accetta") { _, _ -> prefs.edit().putString(host, fp).apply(); resolveSsl(host, true) }
            .setNegativeButton("Annulla") { _, _ -> resolveSsl(host, false) }
            .show()
    }

    private fun resolveSsl(host: String, ok: Boolean) {
        pendingSsl.remove(host)?.forEach { if (ok) it.proceed() else it.cancel() }
    }
}

/** Ponte con la pagina: window.RaptorNative. Gira su un thread del WebView. */
class Bridge(activity: MainActivity) {
    private val ref = WeakReference(activity)
    private val ctx: Context = activity.applicationContext

    private fun active() = ref.get()?.takeUnless { it.pageClosing }

    private fun ui(block: (MainActivity) -> Unit) {
        active()?.let { a -> a.runOnUiThread { if (!a.pageClosing) block(a) } }
    }

    @JavascriptInterface
    fun setReminders(json: String, info: String) {
        if (active() == null) return
        try {
            val o = JSONObject(info)
            val ids = { k: String -> o.getJSONArray(k).let { a -> (0 until a.length()).map { a.getString(it) }.toSet() } }
            Reminders.setFromUi(ctx, Reminders.parse(json), ids("dirty"), ids("off"), o.getLong("synced"))
        } catch (e: Exception) { android.util.Log.w("Raptor", "setReminders", e) }
    }

    @JavascriptInterface
    fun takeActions(): String {
        val a = active() ?: return "[]"
        // In secondo piano le spunte dei widget le manda WidgetSync: Android può fermare la pagina prima
        // che torni la rete. La pagina le riprende quando torna davanti.
        val page = a.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED) || AlarmSync.server(ctx) == null
        return Reminders.takeActions(ctx, page)
    }

    /** Server collegato: serve per scaricare le sveglie ad app chiusa. */
    @JavascriptInterface
    fun setSyncServer(json: String) { if (active() != null) AlarmSync.setServer(ctx, json) }

    @JavascriptInterface
    fun status(): String = active()?.permissionStatus()?.toString() ?: "{}"

    @JavascriptInterface
    fun requestNotifications() = ui { it.requestNotifications() }

    @JavascriptInterface
    fun requestLocalNetwork() = ui { it.requestLocalNetwork() }

    @JavascriptInterface
    fun openSettings(which: String) = ui { it.openSettings(which) }

    @JavascriptInterface
    fun test(alarm: Boolean) {
        if (active() == null) return
        Reminders.add(ctx, Reminders.Item("test-" + (if (alarm) "alarm" else "notify"), System.currentTimeMillis() + 10_000,
            if (alarm) "Prova sveglia" else "Prova notifica", "Raptor funziona", alarm))
    }

    @JavascriptInterface
    fun appVersion(): String = BuildConfig.VERSION_NAME

    /** Aggiornamenti automatici: solo nell'APK firmato. */
    @JavascriptInterface
    fun canUpdate(): Boolean = Updater.enabled

    @JavascriptInterface
    fun availableUpdateVersion(): String = Updater.availableVersion(ctx)

    @JavascriptInterface
    fun automaticUpdates(): Boolean = Updater.automatic(ctx)

    @JavascriptInterface
    fun setAutomaticUpdates(enabled: Boolean) = ui { Updater.setAutomatic(it, enabled) }

    @JavascriptInterface
    fun checkUpdate() = ui { Updater.check(it, Updater.Request.MANUAL) }

    @JavascriptInterface
    fun openUpdateDetails() = ui { Updater.check(it, Updater.Request.DETAILS) }

    @JavascriptInterface
    fun deviceName(): String = "${Build.MANUFACTURER} ${Build.MODEL}".trim()

    @JavascriptInterface
    fun setTheme(theme: String) = ui { it.applyTheme(theme) }

    @JavascriptInterface
    fun isNight(): Boolean = active()?.isNight() ?: false

    @JavascriptInterface
    fun vibrate(ms: Int) = ui { it.buzz(ms.toLong()) }

    @JavascriptInterface
    fun setWidget(json: String, synced: String) { if (active() != null) Widget.save(ctx, json, synced.toLongOrNull() ?: 0) }

    @JavascriptInterface
    fun takeWidgetCommand(): String = active()?.takeWidgetCommand() ?: ""

    @JavascriptInterface
    fun ackWidgetActions(json: String) {
        if (active() == null) return
        val a = JSONArray(json)
        Reminders.ackWidgetActions(ctx, (0 until a.length()).map(a::getString).toSet())
    }

    @JavascriptInterface
    fun clearWidget() { if (active() != null) Widget.newScope(ctx) }

    @JavascriptInterface
    fun listen() = ui { it.listen() }

    @JavascriptInterface
    fun setPlaces(json: String) { if (active() != null) Places.setAll(ctx, json) }

    @JavascriptInterface
    fun requestLocation() = ui { it.requestLocation() }

    @JavascriptInterface
    fun locate() = ui { it.locate() }

    /** Salva un file creato dalla pagina: la risposta a saveStart è window.raptorSave('ok' | 'cancel' | 'error'). */
    @JavascriptInterface
    fun saveStart(name: String, mime: String) = ui { it.startSave(name, mime) }

    @JavascriptInterface
    fun saveChunk(base64: String): Boolean = active()?.writeSave(Base64.decode(base64, Base64.DEFAULT)) ?: false

    @JavascriptInterface
    fun saveEnd(ok: Boolean): Boolean = active()?.endSave(ok) ?: false

    /** Condividi un testo (registro delle attività): mail, Drive, note… */
    @JavascriptInterface
    fun shareText(subject: String, text: String) = ui {
        val send = Intent(Intent.ACTION_SEND).setType("text/plain")
            .putExtra(Intent.EXTRA_SUBJECT, subject)
            .putExtra(Intent.EXTRA_TEXT, text)
        try { it.startActivity(Intent.createChooser(send, subject)) } catch (_: ActivityNotFoundException) {}
    }
}
