package it.ranzaware.raptor

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Intent
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.view.View
import android.widget.AdapterView
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.CheckBox
import android.widget.LinearLayout
import android.widget.ListView
import android.widget.ScrollView
import android.widget.SeekBar
import android.widget.Spinner
import android.widget.TextView

class WidgetSettingsActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        val system = WidgetSettings()
        if (system.dark(this)) setTheme(R.style.Theme_Raptor_Scuro)
        super.onCreate(savedInstanceState)
        val mgr = AppWidgetManager.getInstance(this)
        val id = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
        val result = Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id)
        setResult(RESULT_CANCELED, result)
        if (mgr.getAppWidgetInfo(id)?.provider != ComponentName(this, TodayWidget::class.java)) {
            finish()
            return
        }

        val initial = Widget.settings(this, id)
        val data = Widget.data(this)
        val choices = Widget.choices(data).toMutableMap()
        if (initial.view !in choices) choices[initial.view] = "Vista rimossa"
        val keys = choices.keys.toList()

        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(12), dp(16), dp(16))
        }
        // Da Android 15 la finestra arriva sotto le barre di sistema.
        setContentView(ScrollView(this).apply { fitsSystemWindows = true; addView(content) })
        fun label(text: String, size: Float = 14f) = TextView(this).apply {
            this.text = text
            textSize = size
            setPadding(0, dp(8), 0, dp(4))
            content.addView(this)
        }
        label("Impostazioni widget", 20f)
        val preview = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(12), dp(4), dp(12), dp(8))
            content.addView(this)
        }
        fun spinner(name: String, options: List<String>, index: Int): Spinner {
            val caption = label(name)
            caption.id = View.generateViewId()
            return Spinner(this).apply {
                this.id = View.generateViewId()
                caption.labelFor = id
                adapter = ArrayAdapter(this@WidgetSettingsActivity, android.R.layout.simple_spinner_item, options).apply {
                    setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item)
                }
                setSelection(index.coerceIn(0, options.lastIndex))
                content.addView(this)
            }
        }
        val view = spinner("Vista", choices.values.toList(), keys.indexOf(initial.view))
        val preset = spinner("Stile predefinito", listOf("Personalizzato", "Standard", "Compatto", "Scuro trasparente (70%)", "Bianco trasparente (0%)"), 0)
        val theme = spinner("Aspetto", listOf("Automatico", "Chiaro", "Scuro"), initial.theme)
        val text = spinner("Dimensione del testo", listOf("Piccola", "Normale", "Grande"), initial.text)
        val opacityLabel = label("Opacità")
        val opacity = SeekBar(this).apply {
            max = 100
            progress = initial.opacity
            contentDescription = "Opacità"
            content.addView(this)
        }
        fun checkbox(name: String, checked: Boolean) = CheckBox(this).apply {
            this.text = name
            isChecked = checked
            content.addView(this)
        }
        val compact = checkbox("Modalità compatta", initial.compact)
        val icon = checkbox("Mostra l’icona di Raptor", initial.icon)
        fun selected() = WidgetSettings(
            keys[view.selectedItemPosition], theme.selectedItemPosition, text.selectedItemPosition,
            opacity.progress, compact.isChecked, icon.isChecked,
        )

        fun showPreview() {
            val s = selected()
            val dark = s.dark(this)
            opacityLabel.text = "Opacità · " + s.opacity + "%"
            preview.background = GradientDrawable().apply {
                cornerRadius = dp(10).toFloat()
                setColor(WidgetRules.surface(dark, s.opacity))
            }
            preview.removeAllViews()
            fun line(value: String, color: Int, size: Float, bold: Boolean = false) {
                preview.addView(TextView(this).apply {
                    this.text = value
                    textSize = size
                    setTextColor(color)
                    setPadding(0, dp(if (s.compact) 2 else 4), 0, 0)
                    if (bold) setTypeface(typeface, Typeface.BOLD)
                })
            }
            val name = choices.getValue(s.view).substringAfter(" · ")
            line((if (s.icon) "Raptor · " else "") + name + " ▾   +", Widget.ink(dark), s.size + 2, true)
            val rows = Widget.rows(this, data, s.view).take(4)
            if (rows.isEmpty()) line("Nessun task da mostrare", Widget.muted(dark), s.size)
            for (row in rows) {
                val bullet = if (!s.compact && row.has("occurrence")) "○ " else ""
                val title = row.optString("heading", row.optString("title"))
                val detail = listOf(row.optString("detail"), row.optString("project")).filter(String::isNotEmpty).joinToString(" · ")
                line(bullet + title, if (row.optBoolean("empty")) Widget.muted(dark) else Widget.ink(dark), s.size, row.has("heading"))
                if (detail.isNotEmpty()) line(detail, if (row.optBoolean("late")) Widget.late(dark) else Widget.muted(dark), s.size - 2)
            }
        }
        fun listen(spinner: Spinner, update: (Int) -> Unit = {}) {
            spinner.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
                override fun onNothingSelected(parent: AdapterView<*>?) = Unit
                override fun onItemSelected(parent: AdapterView<*>?, view: View?, position: Int, id: Long) {
                    update(position)
                    showPreview()
                }
            }
        }
        listen(view)
        listen(theme)
        listen(text)
        listen(preset) {
            if (it > 0) {
                theme.setSelection(when (it) { 3 -> 2; 4 -> 1; else -> 0 })
                text.setSelection(1)
                opacity.progress = when (it) { 3 -> 70; 4 -> 0; else -> 100 }
                compact.isChecked = it == 2
                icon.isChecked = true
                preset.setSelection(0)
            }
        }
        opacity.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onStartTrackingTouch(bar: SeekBar) = Unit
            override fun onStopTrackingTouch(bar: SeekBar) = Unit
            override fun onProgressChanged(bar: SeekBar, progress: Int, fromUser: Boolean) = showPreview()
        })
        compact.setOnCheckedChangeListener { _, _ -> showPreview() }
        icon.setOnCheckedChangeListener { _, _ -> showPreview() }
        content.addView(Button(this).apply {
            this.text = "Salva"
            setOnClickListener {
                Widget.saveSettings(this@WidgetSettingsActivity, id, selected())
                Widget.updateAll(this@WidgetSettingsActivity)
                setResult(RESULT_OK, result)
                finish()
            }
        })
        showPreview()
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density + 0.5f).toInt()
}

/** Il nome della vista nel widget: si cambia vista senza passare dalle altre impostazioni. */
class WidgetViewActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val id = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
        if (id !in Widget.ids(this)) {
            finish()
            return
        }
        title = "Vista"
        val settings = Widget.settings(this, id)
        val choices = Widget.choices(Widget.data(this))
        val keys = choices.keys.toList()
        setContentView(ListView(this).apply {
            choiceMode = ListView.CHOICE_MODE_SINGLE
            addFooterView(layoutInflater.inflate(android.R.layout.simple_list_item_1, this, false).apply {
                findViewById<TextView>(android.R.id.text1).text = "Impostazioni widget"
            })
            adapter = ArrayAdapter(this@WidgetViewActivity, android.R.layout.simple_list_item_single_choice, choices.values.toList())
            keys.indexOf(settings.view).let { if (it >= 0) setItemChecked(it, true) }
            setOnItemClickListener { _, _, position, _ ->
                val key = keys.getOrNull(position)
                if (key == null) startActivity(Widget.settingsIntent(this@WidgetViewActivity, id))
                else {
                    Widget.saveSettings(this@WidgetViewActivity, id, settings.copy(view = key))
                    Widget.updateAll(this@WidgetViewActivity)
                }
                finish()
            }
        })
    }
}
