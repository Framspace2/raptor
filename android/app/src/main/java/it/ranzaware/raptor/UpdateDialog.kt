package it.ranzaware.raptor

import android.app.Dialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import kotlin.math.roundToInt

internal class UpdateDialog(
    activity: MainActivity,
    private val release: Updater.Release,
    private val onUpdate: () -> Unit
) : Dialog(activity, R.style.Theme_Raptor) {
    private val ink = context.getColor(R.color.ink)
    private val pageColor = context.getColor(R.color.bg)
    private val accent = context.getColor(R.color.brand)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val root = FrameLayout(context).apply {
            setBackgroundColor(pageColor)
        }
        val content = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(24), dp(20), dp(20))
        }
        content.addView(label("Aggiornamento disponibile", 28, bold = true).apply {
            isAccessibilityHeading = true
        })
        val releases = release.notes.map { it.version to noteSections(it.text) }
        val sections = releases.flatMap { it.second }
        val summary = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            background = GradientDrawable(
                GradientDrawable.Orientation.TL_BR, intArrayOf(0xFFFFE3A7.toInt(), 0xFFFFF6E5.toInt())
            ).apply {
                cornerRadius = dp(24).toFloat()
                setStroke(dp(1), 0xFFF0CB87.toInt())
            }
            setPadding(dp(12), dp(16), dp(12), dp(16))
            addView(LinearLayout(context).apply {
                gravity = Gravity.CENTER
                addView(versionLabel("v${BuildConfig.VERSION_NAME}", Color.WHITE))
                addView(label(" → ", 20))
                addView(versionLabel("v${release.version}", accent))
            })
            val counts = sections.groupBy({ it.first ?: "Modifiche" }, { it.second })
                .mapNotNull { (name, lists) ->
                    val count = lists.flatten().count { bullet.matches(it) }
                    if (count > 0) "$name · $count" else null
                }
            if (counts.isNotEmpty()) addView(label(counts.joinToString("     "), 15, bold = true).apply {
                gravity = Gravity.CENTER
                setPadding(0, dp(12), 0, 0)
            })
        }
        content.addView(summary, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
            topMargin = dp(18)
            bottomMargin = dp(20)
        })

        releases.forEachIndexed { index, (version, notes) ->
            val details = LinearLayout(context).apply {
                orientation = LinearLayout.VERTICAL
                visibility = if (index == 0) View.VISIBLE else View.GONE
                notes.forEach { (heading, lines) -> addView(notesCard(heading, lines)) }
            }
            val title = if (index == 0) "v$version  ·  Ultima release" else "v$version"
            val header = label("", 19, bold = true).apply {
                gravity = Gravity.CENTER_VERTICAL
                minHeight = dp(48)
                setPadding(dp(12), 0, dp(12), 0)
                isAccessibilityHeading = true
                isFocusable = true
                fun renderLabel(expanded: Boolean) {
                    text = "$title   ${if (expanded) "▴" else "▾"}"
                    ViewCompat.setStateDescription(this, if (expanded) "Espansa" else "Compressa")
                }
                renderLabel(index == 0)
                setOnClickListener {
                    val expanded = details.visibility != View.VISIBLE
                    details.visibility = if (expanded) View.VISIBLE else View.GONE
                    renderLabel(expanded)
                }
            }
            content.addView(header)
            content.addView(details)
        }
        val scroll = ScrollView(context).apply {
            isFillViewport = true
            clipToPadding = false
            addView(content)
        }
        root.addView(scroll, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))

        val actions = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), 0, dp(16), dp(12))
            clipChildren = false
            clipToPadding = false
            addView(button("GitHub") { openRelease() }, MATCH_PARENT, WRAP_CONTENT)
            addView(button("Aggiorna", primary = true) {
                onUpdate()
                dismiss()
            }, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
                topMargin = dp(8)
            })
        }
        actions.addOnLayoutChangeListener { _, _, top, _, bottom, _, oldTop, _, oldBottom ->
            val height = bottom - top
            if (height != oldBottom - oldTop) scroll.setPadding(0, 0, 0, height)
        }
        root.addView(actions, FrameLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT, Gravity.BOTTOM))
        setContentView(root)
        window?.let {
            it.setLayout(MATCH_PARENT, MATCH_PARENT)
            WindowCompat.setDecorFitsSystemWindows(it, false)
            WindowInsetsControllerCompat(it, root).apply {
                isAppearanceLightStatusBars = true
                isAppearanceLightNavigationBars = true
            }
            it.isNavigationBarContrastEnforced = false
        }
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
    }

    private val bullet = Regex("^[-*] (.+)$")
    private val heading = Regex("^#{1,6} +(.+)$")

    private fun noteSections(text: String): List<Pair<String?, List<String>>> {
        val sections = mutableListOf<Pair<String?, List<String>>>()
        var title: String? = null
        var lines = mutableListOf<String>()
        text.lineSequence().forEach { line ->
            val headingText = heading.matchEntire(line.trim())?.groupValues?.get(1)
            if (headingText != null) {
                if (lines.isNotEmpty()) sections.add(title to lines)
                title = headingText
                lines = mutableListOf()
            } else if (line.isNotBlank()) {
                lines.add(line.trim())
            }
        }
        if (lines.isNotEmpty()) sections.add(title to lines)
        return sections.ifEmpty { listOf(null to listOf("Le note di rilascio non sono disponibili.")) }
    }

    private fun notesCard(title: String?, lines: List<String>) = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        background = surface(Color.WHITE, 16)
        clipToOutline = true
        layoutParams = LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
            bottomMargin = dp(12)
        }
        addView(label(title ?: "Note di rilascio", 18, bold = true).apply {
            isAccessibilityHeading = true
            setBackgroundColor(0xFFFFF1D8.toInt())
            setPadding(dp(16), dp(12), dp(16), dp(12))
        })
        lines.forEachIndexed { index, line ->
            if (index > 0) addView(View(context).apply {
                setBackgroundColor(pageColor)
            }, MATCH_PARENT, dp(1))
            val item = bullet.matchEntire(line)?.groupValues?.get(1)
            addView(LinearLayout(context).apply {
                setPadding(dp(16), dp(12), dp(16), dp(12))
                if (item != null) addView(label("•", 16).apply {
                    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
                    setPadding(0, 0, dp(12), 0)
                })
                addView(label(item ?: line, 16), LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
            })
        }
    }

    private fun versionLabel(version: String, color: Int) = label(version, 16, bold = true).apply {
        background = surface(color, 10)
        setPadding(dp(10), dp(6), dp(10), dp(6))
    }

    private fun openRelease() {
        val uri = Uri.parse("https://github.com/ranzaWARE/raptor/releases/tag")
            .buildUpon()
            .appendPath("android-v${release.version}")
            .build()
        try {
            context.startActivity(Intent(Intent.ACTION_VIEW, uri))
        } catch (_: ActivityNotFoundException) {
            Toast.makeText(context, "Nessun browser disponibile", Toast.LENGTH_SHORT).show()
        }
    }

    private fun label(value: String, size: Int, bold: Boolean = false) = TextView(context).apply {
        text = value
        textSize = size.toFloat()
        setTextColor(ink)
        if (bold) setTypeface(typeface, Typeface.BOLD)
    }

    private fun button(title: String, primary: Boolean = false, action: () -> Unit) =
        Button(context, null, android.R.attr.borderlessButtonStyle).apply {
            text = title
            isAllCaps = false
            setTextColor(ink)
            minHeight = dp(52)
            elevation = dp(5).toFloat()
            setCompoundDrawablesRelativeWithIntrinsicBounds(
                if (primary) android.R.drawable.stat_sys_download else 0, 0, 0, 0
            )
            background = android.graphics.drawable.RippleDrawable(
                    android.content.res.ColorStateList.valueOf(0x26000000),
                    surface(if (primary) accent else Color.WHITE, 26),
                    null
                )
            setOnClickListener { action() }
        }

    private fun surface(color: Int, radius: Int) = GradientDrawable().apply {
        setColor(color)
        cornerRadius = dp(radius).toFloat()
    }

    private fun dp(value: Int) = (value * context.resources.displayMetrics.density).roundToInt()
}
