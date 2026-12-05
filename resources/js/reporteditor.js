/*
 * Report editor form widget
 *
 * Data attributes:
 * - data-control="report-editor" - enables the plugin on an element
 * - data-filters - filter definitions for the rule builder
 * - data-rules - saved rules to load
 * - data-lang - rule builder UI strings
 *
 * Writes the rule builder's rules to the [data-control="rules"] field before each form request.
 */
;(function () {
    "use strict";

    class ReportEditor {
        constructor(element, options) {
            this.el = element
            this.options = options
            this.builder = null
            this.builderEl = this.el.querySelector('[data-control="builder"]')
            this.rulesHolder = this.el.querySelector('[data-control="rules"]')
            this.form = this.el.closest('form')
            this.onSubmitForm = this.onSubmitForm.bind(this)

            this.init()
            this.initBuilder()
        }

        init() {
            if (this.form) this.form.addEventListener('ti:ajaxSetup', this.onSubmitForm)
        }

        initBuilder() {
            if (!this.builderEl || !Array.isArray(this.options.filters) || !this.options.filters.length) {
                return
            }

            const inputTemplates = {}
            this.el.querySelectorAll('[data-field-template]').forEach((template) => {
                inputTemplates[template.dataset.fieldTemplate] = template.innerHTML
            })

            ti.on(this.builderEl, 'ti:ruleBuilder.changed', () => this.initSelectLists())

            this.builder = ti.widget.getOrCreate(this.builderEl, 'ruleBuilder', {
                filters: this.options.filters,
                rules: this.options.rules,
                lang: this.options.lang || {},
                inputTemplates,
            })

            this.initSelectLists()
        }

        initSelectLists() {
            this.builderEl.querySelectorAll('select[data-control="selectlist"]').forEach((select) => {
                ti.widget.getOrCreate(select, 'selectList')
            })
        }

        onSubmitForm() {
            // The editor was replaced by an AJAX update
            if (!this.el.isConnected) {
                this.dispose()
                return
            }

            if (this.builder) {
                this.rulesHolder.value = JSON.stringify(this.builder.getRules())
            }
        }

        dispose() {
            if (this.form) this.form.removeEventListener('ti:ajaxSetup', this.onSubmitForm)
            if (this.builderEl) {
                ti.off(this.builderEl, 'ti:ruleBuilder.changed')
                ti.widget.forget(this.builderEl, 'ruleBuilder')
            }
            ti.widget.forget(this.el, 'reportEditor')
        }
    }

    ReportEditor.DEFAULTS = {
        filters: [],
        rules: false,
        lang: {},
    }

    ti.widget('reportEditor', ReportEditor, {selector: '[data-control="report-editor"]'})
})();
