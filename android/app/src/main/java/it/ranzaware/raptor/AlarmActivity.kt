package it.ranzaware.raptor

import android.content.Intent
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import java.lang.ref.WeakReference
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Sveglia a schermo intero, anche a telefono bloccato. Il suono è quello
 * della notifica (canale "Sveglie", volume sveglia, ripetuto finché non la
 * spegni): i pulsanti chiudono la notifica e con lei il suono.
 */
class AlarmActivity : ComponentActivity() {

    private var item: Reminders.Item? = null
    private val letScreenOff = Runnable { window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) }

    /** Acceso per 10 minuti: se nessuno risponde la sveglia continua a suonare, ma lo schermo può spegnersi. */
    private fun keepScreenOn() {
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        window.decorView.removeCallbacks(letScreenOff)
        window.decorView.postDelayed(letScreenOff, SCREEN_ON)
    }

    override fun onDestroy() {
        window.decorView.removeCallbacks(letScreenOff)
        super.onDestroy()
    }

    companion object {
        private const val SCREEN_ON = 10 * 60_000L
        private var open: WeakReference<AlarmActivity>? = null

        /** «Fatto» da un altro avviso: la sveglia a schermo dello stesso task si chiude, o si segnerebbe fatto due volte. */
        fun close(gone: (Reminders.Item) -> Boolean) {
            open?.get()?.let { if (it.item?.let(gone) == true) it.finish() }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        setShowWhenLocked(true)
        setTurnScreenOn(true)
        keepScreenOn()
        item = Reminders.Item.from(intent)
        open = WeakReference(this)
        render()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        keepScreenOn()
        item = Reminders.Item.from(intent)
        render()
    }

    // Lo stesso font dell'app (Space Grotesk).
    private val fontRegular by lazy { resources.getFont(R.font.space_grotesk_regular) }
    private val fontLight by lazy { resources.getFont(R.font.space_grotesk_light) }
    private val fontBold by lazy { resources.getFont(R.font.space_grotesk_bold) }

    private fun dp(v: Int) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics).toInt()

    private fun text(s: String, sp: Float, color: Int, bold: Boolean = false, light: Boolean = false) = TextView(this).apply {
        text = s
        setTextSize(TypedValue.COMPLEX_UNIT_SP, sp)
        setTextColor(color)
        gravity = Gravity.CENTER
        typeface = if (bold) fontBold else if (light) fontLight else fontRegular
    }

    private fun button(label: String, primary: Boolean, onClick: () -> Unit) = Button(this).apply {
        text = label
        isAllCaps = false
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
        typeface = fontBold
        setTextColor(if (primary) Color.parseColor("#111827") else Color.WHITE)
        background = GradientDrawable().apply {
            cornerRadius = dp(18).toFloat()
            if (primary) setColor(Color.parseColor("#F5A000"))
            else { setColor(Color.TRANSPARENT); setStroke(dp(2), Color.parseColor("#4B5563")) }
        }
        minHeight = dp(58)
        setOnClickListener { onClick() }
    }

    private fun render() {
        val cur = item ?: run { finish(); return }
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setBackgroundColor(Color.parseColor("#111827"))
        }
        val pad = dp(24)
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val b = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            v.setPadding(pad + b.left, dp(56) + b.top, pad + b.right, dp(32) + b.bottom)
            WindowInsetsCompat.CONSUMED
        }
        val now = Date()
        root.addView(text(if (cur.kind == "event") "Evento" else "Sveglia", 15f, Color.parseColor("#F5A000"), bold = true))
        root.addView(text(SimpleDateFormat("HH:mm", Locale.ITALY).format(now), 88f, Color.WHITE, light = true))
        root.addView(text(SimpleDateFormat("EEEE d MMMM", Locale.ITALY).format(now), 17f, Color.parseColor("#C9D0DA")))
        root.addView(View(this), LinearLayout.LayoutParams(1, dp(40)))
        root.addView(text(cur.title, 26f, Color.WHITE, bold = true))
        if (cur.text().isNotEmpty()) root.addView(text(cur.text(), 16f, Color.parseColor("#C9D0DA")).apply { setPadding(0, dp(8), 0, 0) })
        root.addView(View(this), LinearLayout.LayoutParams(1, 0, 1f))

        val lp = { LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(12) } }
        if (cur.isTask) {
            root.addView(button("Segna come fatto", true) { send(Reminders.ACTION_DONE) }, lp())
            root.addView(button("Posticipa ${cur.snooze} min", false) { send(Reminders.ACTION_SNOOZE) }, lp())
            root.addView(button("Spegni", false) { send(Reminders.ACTION_DISMISS) }, lp())
        } else {
            // Sveglia o evento: il pulsante grande è Spegni, Posticipa sotto.
            root.addView(button(if (cur.kind == "event") "Ok" else "Spegni", true) { send(Reminders.ACTION_DISMISS) }, lp())
            root.addView(button("Posticipa ${cur.snooze} min", false) { send(Reminders.ACTION_SNOOZE) }, lp())
        }
        setContentView(root)
    }

    private fun send(action: String) {
        val cur = item ?: return
        sendBroadcast(cur.putInto(Intent(this, ActionReceiver::class.java).setAction(action)))
        finish()
    }
}
