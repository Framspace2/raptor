package it.ranzaware.raptor

import android.net.Uri
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

internal class UpdateDialog(
    activity: MainActivity,
    private val release: Updater.Release,
    private val onUpdate: () -> Unit
) : UpdateWindow(activity) {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val root = FrameLayout(context).apply {
            setBackgroundColor(palette.page)
        }
        val content = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(24), dp(20), dp(20))
        }
        content.addView(label("Aggiornamento disponibile", 28, bold = true).apply {
            isAccessibilityHeading = true
        })
        val releases = release.notes.map { (version, text) ->
            version to noteSections(text).ifEmpty { listOf(NoteSection(null, listOf(NO_UPDATE_NOTES))) }
        }
        val sections = releases.flatMap { it.second }
        val counts = sections.groupBy(NoteSection::title, NoteSection::lines).mapNotNull { (name, lists) ->
            val count = lists.flatten().count { noteBullet.matches(it) }
            if (count > 0) "${name ?: "Modifiche"} · $count" else null
        }
        content.addView(versionBox(release.version, counts.joinToString("     ")),
            LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
                topMargin = dp(18)
                bottomMargin = dp(20)
            }
        )

        releases.forEachIndexed { index, (version, notes) ->
            val details = LinearLayout(context).apply {
                orientation = LinearLayout.VERTICAL
                visibility = if (index == 0) View.VISIBLE else View.GONE
                notes.forEach { (heading, lines) ->
                    addView(notesCard(heading, lines), LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
                        bottomMargin = dp(12)
                    })
                }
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
            addView(button("GitHub", floating = true) { openRelease() }, MATCH_PARENT, WRAP_CONTENT)
            addView(button("Aggiorna", primary = true, floating = true) {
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
                isAppearanceLightStatusBars = !palette.dark
                isAppearanceLightNavigationBars = !palette.dark
            }
            it.isNavigationBarContrastEnforced = false
        }
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
    }

    private fun openRelease() {
        openUpdateLink(Uri.parse("https://github.com/ranzaWARE/raptor/releases/tag")
            .buildUpon()
            .appendPath("android-v${release.version}")
            .build())
    }
}
