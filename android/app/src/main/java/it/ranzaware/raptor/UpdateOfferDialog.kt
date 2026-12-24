package it.ranzaware.raptor

import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.os.Bundle
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.ScrollView

internal class UpdateOfferDialog(
    activity: MainActivity,
    private val release: Updater.Release,
    private val onLater: () -> Unit,
    private val onDetails: () -> Unit,
    private val onUpdate: () -> Unit
) : UpdateWindow(activity) {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setCancelable(false)
        setCanceledOnTouchOutside(false)
        val card = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            background = surface(palette.card, 20, outlined = true)
            setPadding(dp(20), dp(20), dp(20), dp(16))
        }
        card.addView(label("Aggiornamento disponibile", 22, bold = true).apply {
            gravity = Gravity.CENTER
            isAccessibilityHeading = true
            setPadding(0, 0, 0, dp(14))
        })
        card.addView(versionBox(release.version), MATCH_PARENT, WRAP_CONTENT)

        val latest = release.notes.firstOrNull { it.version == release.version }?.text.orEmpty()
        val firstSection = noteSections(latest).firstOrNull()
        // Note senza elenco puntato: si mostra il primo paragrafo invece di dire che mancano.
        val lines = firstSection?.lines.orEmpty()
        val highlights = lines.filter(noteBullet::matches).take(3).ifEmpty { lines.take(1) }
        card.addView(ScrollView(context).apply {
            addView(notesCard(firstSection?.title, highlights.ifEmpty { listOf(NO_UPDATE_NOTES) }))
        }, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT, 1f).apply {
            topMargin = dp(12)
        })

        val allNotes = if (release.notes.size > 1) "Vedi tutte le novità (${release.notes.size} versioni)" else "Vedi tutte le novità"
        card.addView(label("$allNotes ›", 16, bold = true).apply {
            gravity = Gravity.CENTER
            minHeight = dp(48)
            setTextColor(palette.accentText)
            isFocusable = true
            setOnClickListener {
                dismiss()
                onDetails()
            }
        })
        card.addView(LinearLayout(context).apply {
            addView(button("Più tardi") {
                onLater()
                dismiss()
            }, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
            addView(button("Aggiorna", primary = true) {
                onUpdate()
                dismiss()
            }, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f).apply { marginStart = dp(10) })
        })
        setContentView(card)
    }

    override fun onStart() {
        super.onStart()
        window?.apply {
            setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
            addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
            setDimAmount(palette.dim)
            setLayout(minOf(dp(context.resources.configuration.screenWidthDp - 48), dp(400)), WRAP_CONTENT)
        }
    }
}
