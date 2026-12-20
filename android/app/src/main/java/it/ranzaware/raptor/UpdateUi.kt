package it.ranzaware.raptor

import android.app.Dialog
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.net.Uri
import android.text.method.LinkMovementMethod
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import kotlin.math.roundToInt

internal class UpdatePalette(val dark: Boolean) {
    val page = if (dark) 0xFF15191F.toInt() else 0xFFF3F5F7.toInt()
    val card = if (dark) 0xFF23272E.toInt() else Color.WHITE
    val ink = if (dark) 0xFFE0E4EA.toInt() else 0xFF111827.toInt()
    val border = if (dark) 0x2EFFFFFF else 0x1F111827
    val sunken = if (dark) 0xFF1C2028.toInt() else 0xFFEEF1F4.toInt()
    val accent = 0xFFF5A000.toInt()
    val accentSoft = if (dark) 0x2EF5A000 else 0x29F5A000
    val accentText = if (dark) accent else 0xFFB45309.toInt()
    val onAccent = 0xFF111827.toInt()
    val dim = if (dark) .60f else .45f
}

internal abstract class UpdateWindow(activity: MainActivity) : Dialog(activity, R.style.Theme_Raptor) {
    protected val palette = UpdatePalette(activity.updateDarkTheme())
    private val font = context.resources.getFont(R.font.space_grotesk)

    protected fun label(value: CharSequence, size: Int, bold: Boolean = false) = TextView(context).apply {
        text = value
        textSize = size.toFloat()
        setTextColor(palette.ink)
        setTypeface(font, if (bold) Typeface.BOLD else Typeface.NORMAL)
    }

    protected fun note(value: String, size: Int = 16, bold: Boolean = false) =
        label(formatNotes(value, palette.sunken, ::openUpdateLink), size, bold).apply {
            setLinkTextColor(if (palette.dark) palette.accent else palette.ink)
            movementMethod = LinkMovementMethod.getInstance()
        }

    protected fun openUpdateLink(uri: Uri) = openUpdateBrowser(context, uri)

    protected fun versionBox(version: String, counts: String = "") = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER_HORIZONTAL
        background = surface(palette.accentSoft, 16)
        setPadding(dp(10), dp(12), dp(10), dp(12))
        addView(LinearLayout(context).apply {
            gravity = Gravity.CENTER
            addView(versionLabel("v${BuildConfig.VERSION_NAME}", palette.card, palette.ink))
            addView(label(" → ", 20))
            addView(versionLabel("v$version", palette.accent, palette.onAccent))
        })
        if (counts.isNotEmpty()) addView(label(counts, 15, bold = true).apply {
            gravity = Gravity.CENTER
            setPadding(0, dp(12), 0, 0)
        })
    }

    protected fun notesCard(title: String?, lines: List<String>) = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        background = surface(palette.card, 16, outlined = true)
        clipToOutline = true
        addView(note(title ?: "Note di rilascio", 18, bold = true).apply {
            isAccessibilityHeading = true
            setBackgroundColor(palette.accentSoft)
            setPadding(dp(16), dp(12), dp(16), dp(12))
        })
        lines.forEachIndexed { index, line ->
            if (index > 0) addView(View(context).apply {
                setBackgroundColor(palette.page)
            }, MATCH_PARENT, dp(1))
            val item = noteBullet.matchEntire(line)?.groupValues?.get(1)
            addView(LinearLayout(context).apply {
                setPadding(dp(16), dp(12), dp(16), dp(12))
                if (item != null) addView(label("•", 16).apply {
                    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
                    setPadding(0, 0, dp(12), 0)
                })
                addView(note(item ?: line), LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
            })
        }
    }

    private fun versionLabel(version: String, color: Int, ink: Int) = label(version, 16, bold = true).apply {
        setTextColor(ink)
        background = surface(color, 10)
        setPadding(dp(8), dp(6), dp(8), dp(6))
    }

    protected fun button(title: String, primary: Boolean = false, floating: Boolean = false, action: () -> Unit) =
        Button(context, null, android.R.attr.borderlessButtonStyle).apply {
            text = title
            isAllCaps = false
            setTypeface(font, Typeface.BOLD)
            setTextColor(if (primary) palette.onAccent else palette.ink)
            minHeight = dp(if (floating) 52 else 48)
            minimumHeight = minHeight
            setPadding(dp(8), dp(8), dp(8), dp(8))
            if (floating) elevation = dp(5).toFloat()
            if (primary) setCompoundDrawablesRelativeWithIntrinsicBounds(android.R.drawable.stat_sys_download, 0, 0, 0)
            background = RippleDrawable(
                ColorStateList.valueOf(0x26000000),
                surface(if (primary) palette.accent else palette.card, if (floating) 26 else 12, outlined = !primary),
                null
            )
            setOnClickListener { action() }
        }

    protected fun surface(color: Int, radius: Int, outlined: Boolean = false) = GradientDrawable().apply {
        setColor(color)
        cornerRadius = dp(radius).toFloat()
        if (outlined) setStroke(dp(1), palette.border)
    }

    protected fun dp(value: Int) = (value * context.resources.displayMetrics.density).roundToInt()
}

private fun openUpdateBrowser(context: Context, uri: Uri) {
    try {
        context.startActivity(Intent(Intent.ACTION_VIEW, uri))
    } catch (_: ActivityNotFoundException) {
        Toast.makeText(context, "Nessun browser disponibile", Toast.LENGTH_SHORT).show()
    }
}
