package it.ranzaware.raptor

import android.graphics.Typeface
import android.net.Uri
import android.text.SpannableStringBuilder
import android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE
import android.text.style.BackgroundColorSpan
import android.text.style.ClickableSpan
import android.text.style.StyleSpan
import android.text.style.TypefaceSpan
import android.view.View

internal const val NO_UPDATE_NOTES = "Le note di rilascio non sono disponibili."
internal val noteBullet = Regex("^[-*] (.+)$")
private val heading = Regex("^#{1,6} +(.+)$")

internal data class NoteSection(val title: String?, val lines: List<String>)

internal fun noteSections(text: String): List<NoteSection> = buildList {
    var title: String? = null
    var lines = mutableListOf<String>()
    text.lineSequence().map(String::trim).forEach { line ->
        val headingText = heading.matchEntire(line)?.groupValues?.get(1)
        if (headingText != null) {
            if (lines.isNotEmpty()) add(NoteSection(title, lines))
            title = headingText
            lines = mutableListOf()
        } else if (line.isNotEmpty()) {
            lines.add(line)
        }
    }
    if (lines.isNotEmpty()) add(NoteSection(title, lines))
}

private val inlineNote = Regex(
    """`([^`]+)`|\[([^\[\]]+)\]\(([^\s()]+)\)|(?<!\*)\*\*(\S(?:[^*]*?\S)?)\*\*(?!\*)|(?<![\w_])__(\S(?:[^_]*?\S)?)__(?![\w_])|(?<![\w*])\*(\S(?:[^*]*?\S)?)\*(?![\w*])|(?<![\w_])_(\S(?:[^_]*?\S)?)_(?![\w_])"""
)

internal fun formatNotes(line: String, sunken: Int, openLink: (Uri) -> Unit): CharSequence =
    SpannableStringBuilder().apply {
        var offset = 0
        for (match in inlineNote.findAll(line)) {
            append(line, offset, match.range.first)
            val start = length
            val groups = match.groupValues
            val code = groups[1]
            val title = groups[2]
            val url = groups[3]
            val bold = groups[4].ifEmpty { groups[5] }
            val italic = groups[6].ifEmpty { groups[7] }
            when {
                code.isNotEmpty() -> {
                    append(code)
                    setSpan(TypefaceSpan("monospace"), start, length, SPAN_EXCLUSIVE_EXCLUSIVE)
                    setSpan(BackgroundColorSpan(sunken), start, length, SPAN_EXCLUSIVE_EXCLUSIVE)
                }
                title.isNotEmpty() -> {
                    val uri = Uri.parse(url)
                    if ((uri.scheme.equals("https", true) || uri.scheme.equals("http", true)) && !uri.host.isNullOrEmpty()) {
                        append(title)
                        setSpan(object : ClickableSpan() {
                            override fun onClick(widget: View) = openLink(uri)
                        }, start, length, SPAN_EXCLUSIVE_EXCLUSIVE)
                    } else {
                        append(match.value)
                    }
                }
                else -> {
                    append(bold.ifEmpty { italic })
                    setSpan(StyleSpan(if (bold.isNotEmpty()) Typeface.BOLD else Typeface.ITALIC),
                        start, length, SPAN_EXCLUSIVE_EXCLUSIVE)
                }
            }
            offset = match.range.last + 1
        }
        append(line, offset, line.length)
    }
