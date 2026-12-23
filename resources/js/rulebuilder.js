/*
 * Rule builder: nested AND/OR groups of filter rules.
 *
 * Reads and emits the jQuery QueryBuilder JSON rules format, so saved rules keep working
 * with IgniterLabs\Reports\Classes\QueryBuilderParser:
 *
 *   {condition: 'AND', rules: [
 *       {id, field, type, input, operator, value},
 *       {condition: 'OR', rules: [...]},
 *   ], valid: true}
 *
 * JavaScript API:
 *   const builder = ti.widget.getOrCreate(el, 'ruleBuilder', {filters, rules, lang, inputTemplates})
 *   builder.getRules()        // rules object, or null when the rules are invalid (errors are shown)
 *   builder.setRules(rules)
 *
 * Options:
 * - filters: filter definitions ({id, label, type, input, operators, values, multiple, ...})
 * - rules: rules to load, false/null starts with one empty rule
 * - lang: UI strings (add_rule, add_group, conditions, operators, errors, ...)
 * - inputTemplates: {filterId: html} value input markup for custom inputs (e.g. datepicker),
 *   its name attributes are replaced with the rule's value input name
 *
 * Events (on the builder element):
 * - ti:ruleBuilder.changed - detail {builder, node, action}, after the rules or their inputs change;
 *   while setRules() loads rules only one event with action 'setRules' is triggered
 */
;(function () {
    "use strict";

    const OPERATORS = {
        equal: {type: 'equal', nb_inputs: 1, multiple: false},
        not_equal: {type: 'not_equal', nb_inputs: 1, multiple: false},
        in: {type: 'in', nb_inputs: 1, multiple: true},
        not_in: {type: 'not_in', nb_inputs: 1, multiple: true},
        less: {type: 'less', nb_inputs: 1, multiple: false},
        less_or_equal: {type: 'less_or_equal', nb_inputs: 1, multiple: false},
        greater: {type: 'greater', nb_inputs: 1, multiple: false},
        greater_or_equal: {type: 'greater_or_equal', nb_inputs: 1, multiple: false},
        between: {type: 'between', nb_inputs: 2, multiple: false},
        not_between: {type: 'not_between', nb_inputs: 2, multiple: false},
        begins_with: {type: 'begins_with', nb_inputs: 1, multiple: false},
        not_begins_with: {type: 'not_begins_with', nb_inputs: 1, multiple: false},
        contains: {type: 'contains', nb_inputs: 1, multiple: false},
        not_contains: {type: 'not_contains', nb_inputs: 1, multiple: false},
        ends_with: {type: 'ends_with', nb_inputs: 1, multiple: false},
        not_ends_with: {type: 'not_ends_with', nb_inputs: 1, multiple: false},
        is_empty: {type: 'is_empty', nb_inputs: 0, multiple: false},
        is_not_empty: {type: 'is_not_empty', nb_inputs: 0, multiple: false},
        is_null: {type: 'is_null', nb_inputs: 0, multiple: false},
        is_not_null: {type: 'is_not_null', nb_inputs: 0, multiple: false},
    }

    // Filter types and the value kind they validate as
    const TYPES = {
        string: 'string',
        integer: 'number',
        double: 'number',
        date: 'datetime',
        time: 'datetime',
        datetime: 'datetime',
    }

    const BUILT_IN_INPUTS = ['text', 'number', 'select']

    function escapeHtml(value) {
        return String(value === undefined || value === null ? '' : value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;')
    }

    function format(message, args) {
        let index = 0
        return String(message).replace(/%s/g, () => (args[index] !== undefined ? args[index++] : ''))
    }

    // Same conversion as QueryBuilder: numeric strings become numbers for integer/double filters
    function changeType(value, type) {
        if (value === '' || value === undefined) return undefined

        switch (type) {
            case 'integer':
                return typeof value === 'string' && !/^-?\d+$/.test(value) ? value : parseInt(value)
            case 'double':
                return typeof value === 'string' && !/^-?\d+\.?\d*$/.test(value) ? value : parseFloat(value)
            default:
                return value
        }
    }

    // Normalises {value: label} objects and [{value, label}] arrays into [{value, label}]
    function normalizeValues(values) {
        if (!values) return []

        if (Array.isArray(values)) {
            return values.map((entry) => {
                if (entry !== null && typeof entry === 'object') {
                    return 'value' in entry
                        ? {value: entry.value, label: entry.label !== undefined ? entry.label : entry.value}
                        : Object.keys(entry).slice(0, 1).map((key) => ({value: key, label: entry[key]}))[0]
                }
                return {value: entry, label: entry}
            })
        }

        return Object.keys(values).map((key) => ({value: key, label: values[key]}))
    }

    class RuleBuilder {
        constructor(element, options) {
            this.el = element
            this.options = options
            this.lang = ti.utils.extend(true, {}, RuleBuilder.LANG, options.lang || {})
            this.inputTemplates = options.inputTemplates || {}
            this.filters = this.normalizeFilters(options.filters || [])
            this.idPrefix = this.el.id || 'rb_'+Math.random().toString(36).substring(2, 9)
            this.groupCounter = 0
            this.ruleCounter = 0
            this.nodes = new Map()
            this.root = null
            this.loading = false

            this.init()
        }

        init() {
            this.el.classList.add('rule-builder')

            ti.on(this.el, 'click', '[data-add="rule"]', (event, button) => {
                this.addRule(this.nodeFor(button, '.rules-group-container'))
            })
            ti.on(this.el, 'click', '[data-add="group"]', (event, button) => {
                this.addGroup(this.nodeFor(button, '.rules-group-container'))
            })
            ti.on(this.el, 'click', '[data-delete="rule"]', (event, button) => {
                this.deleteNode(this.nodeFor(button, '.rule-container'))
            })
            ti.on(this.el, 'click', '[data-delete="group"]', (event, button) => {
                this.deleteNode(this.nodeFor(button, '.rules-group-container'))
            })
            ti.on(this.el, 'change', '.group-conditions input[type="radio"]', (event, input) => {
                this.setCondition(this.nodeFor(input, '.rules-group-container'), input.value)
            })
            ti.on(this.el, 'change', '.rule-filter-container select', (event, select) => {
                this.setFilter(this.nodeFor(select, '.rule-container'), this.getFilter(select.value))
            })
            ti.on(this.el, 'change', '.rule-operator-container select', (event, select) => {
                this.setOperator(this.nodeFor(select, '.rule-container'), OPERATORS[select.value] || null)
            })
            ti.on(this.el, 'change input', '.rule-value-container', (event, container) => {
                const rule = this.nodeFor(container, '.rule-container')
                if (!rule || !rule.filter || !rule.operator) return
                rule.value = this.readValue(rule)
                this.setError(rule, null)
                this.changed(rule, 'updateValue')
            })

            if (this.options.rules) {
                this.setRules(this.options.rules)
            } else {
                this.setRoot(true)
            }
        }

        normalizeFilters(filters) {
            const ids = []

            return filters.filter((definition) => {
                if (!definition || !definition.id) {
                    console.error('RuleBuilder: filter is missing an id', definition)
                    return false
                }
                if (ids.includes(definition.id)) {
                    console.error('RuleBuilder: filter "'+definition.id+'" is already defined')
                    return false
                }
                ids.push(definition.id)

                return true
            }).map((definition) => {
                const filter = Object.assign({}, definition)
                if (!filter.type) filter.type = 'string'
                if (!filter.input) filter.input = TYPES[filter.type] === 'number' ? 'number' : 'text'
                if (!filter.field) filter.field = filter.id
                if (!filter.label) filter.label = filter.field
                if (filter.input === 'select') filter.values = normalizeValues(filter.values)

                return filter
            })
        }

        getFilter(id) {
            return this.filters.find((filter) => String(filter.id) === String(id)) || null
        }

        getOperators(filter) {
            if (!filter.operators) return Object.values(OPERATORS)

            return filter.operators.map((type) => OPERATORS[type]).filter(Boolean)
        }

        nodeFor(element, selector) {
            const container = element.closest(selector)

            return container ? this.nodes.get(container.id) : undefined
        }

        t(key, subKey) {
            const value = subKey !== undefined ? (this.lang[key] || {})[subKey] : this.lang[key]

            return value !== undefined ? value : (subKey !== undefined ? subKey : key)
        }

        changed(node, action) {
            // While rules load, only the final 'setRules' event is triggered
            if (this.loading && action !== 'setRules') return

            ti.trigger(this.el, 'ti:ruleBuilder.changed', {builder: this, node, action}, {cancelable: false})
        }

        //
        // Groups
        //

        setRoot(addRule) {
            this.clear()
            this.root = this.createGroup(null)
            this.el.appendChild(this.root.el)
            if (addRule) this.addRule(this.root)

            return this.root
        }

        clear() {
            if (this.root) this.root.el.remove()
            this.root = null
            this.nodes.clear()
            this.groupCounter = 0
            this.ruleCounter = 0
        }

        createGroup(parent) {
            const group = {
                type: 'group',
                id: this.idPrefix+'_group_'+this.groupCounter++,
                parent,
                level: parent ? parent.level+1 : 1,
                condition: this.options.defaultCondition,
                rules: [],
                error: null,
                el: null,
            }

            group.el = this.renderGroup(group)
            this.nodes.set(group.id, group)
            this.updateCondition(group)

            return group
        }

        addGroup(parent, addRule = true) {
            if (!parent) return null
            if (this.options.allowGroups !== -1 && this.options.allowGroups < parent.level) return null

            const group = this.createGroup(parent)
            parent.rules.push(group)
            parent.el.querySelector(':scope > .rules-group-body > .rules-list').appendChild(group.el)
            this.changed(group, 'addGroup')

            if (addRule) this.addRule(group)

            return group
        }

        setCondition(group, condition) {
            if (!group || !this.options.conditions.includes(condition)) return
            group.condition = condition
            this.updateCondition(group)
            this.changed(group, 'updateCondition')
        }

        updateCondition(group) {
            group.el.querySelectorAll(':scope > .rules-group-header > .group-conditions input[type="radio"]').forEach((input) => {
                input.checked = input.value === group.condition
                input.parentElement.classList.toggle('active', input.checked)
            })
        }

        renderGroup(group) {
            const allowGroups = this.options.allowGroups === -1 || this.options.allowGroups >= group.level
            const conditions = this.options.conditions.map((condition) => `
        <label class="btn btn-sm btn-outline-secondary">
          <input type="radio" name="${group.id}_cond" value="${escapeHtml(condition)}"> ${escapeHtml(this.t('conditions', condition))}
        </label>`).join('')

            const html = `
<div id="${group.id}" class="rules-group-container">
  <div class="rules-group-header">
    <div class="btn-group float-end group-actions">
      <button type="button" class="btn btn-link text-success text-decoration-none fw-bold" data-add="rule">
        <i class="fa fa-plus"></i> ${escapeHtml(this.t('add_rule'))}
      </button>
      ${allowGroups ? `
      <button type="button" class="btn btn-link text-success text-decoration-none fw-bold ms-2 px-0" data-add="group">
        <i class="fa fa-plus-circle"></i> ${escapeHtml(this.t('add_group'))}
      </button>` : ''}
      ${group.level > 1 ? `
      <button type="button" class="btn btn-link text-danger text-decoration-none fw-bold ms-2 px-0" data-delete="group">
        <i class="fa fa-trash-alt"></i> ${escapeHtml(this.t('delete_group'))}
      </button>` : ''}
    </div>
    <div class="btn-group group-conditions">${conditions}</div>
    <div class="error-container"><i class="fa fa-triangle-exclamation"></i></div>
  </div>
  <div class="rules-group-body">
    <div class="rules-list"></div>
  </div>
</div>`

            return this.toElement(html)
        }

        //
        // Rules
        //

        addRule(parent) {
            if (!parent) return null

            const rule = {
                type: 'rule',
                id: this.idPrefix+'_rule_'+this.ruleCounter++,
                parent,
                filter: null,
                operator: null,
                value: undefined,
                error: null,
                el: null,
            }

            rule.el = this.renderRule(rule)
            this.nodes.set(rule.id, rule)
            parent.rules.push(rule)
            parent.el.querySelector(':scope > .rules-group-body > .rules-list').appendChild(rule.el)
            this.changed(rule, 'addRule')

            return rule
        }

        deleteNode(node) {
            if (!node || !node.parent) return false

            const removeFromMap = (item) => {
                this.nodes.delete(item.id)
                if (item.type === 'group') item.rules.forEach(removeFromMap)
            }

            removeFromMap(node)
            node.parent.rules.splice(node.parent.rules.indexOf(node), 1)
            node.el.remove()
            this.changed(node, node.type === 'group' ? 'deleteGroup' : 'deleteRule')

            return true
        }

        renderRule(rule) {
            const options = this.filters.map((filter) => `
    <option value="${escapeHtml(filter.id)}">${escapeHtml(filter.label)}</option>`).join('')

            const html = `
<div id="${rule.id}" class="rule-container py-0">
  <div class="rule-header">
    <div class="btn-group float-end rule-actions pt-2">
      <button type="button" class="btn btn-link text-danger text-decoration-none fw-bold" data-delete="rule" title="${escapeHtml(this.t('delete_rule'))}">
        <i class="fa fa-trash-alt"></i>
      </button>
    </div>
  </div>
  <div class="error-container"><i class="fa fa-triangle-exclamation"></i></div>
  <div class="rule-filter-container">
    <div class="control-selectlist w-100">
      <select class="form-select" name="${rule.id}_filter" data-control="selectlist">
        <option value="-1">${escapeHtml(this.t('select_placeholder'))}</option>${options}
      </select>
    </div>
  </div>
  <div class="rule-operator-container"></div>
  <div class="rule-value-container"></div>
</div>`

            return this.toElement(html)
        }

        setFilter(rule, filter) {
            if (!rule) return

            rule.filter = filter
            this.setError(rule, null)
            rule.el.querySelector('.rule-filter-container select').value = filter ? filter.id : '-1'

            // Operators: the filter's first operator is the default
            const operatorContainer = rule.el.querySelector('.rule-operator-container')
            operatorContainer.innerHTML = ''
            rule.operator = null
            if (filter) {
                const operators = this.getOperators(filter)
                rule.operator = operators[0] || null
                operatorContainer.appendChild(this.renderOperatorSelect(rule, operators))
            }

            this.renderValueInputs(rule)
            this.changed(rule, 'updateFilter')
        }

        setOperator(rule, operator) {
            if (!rule || !rule.filter) return

            const previous = rule.operator
            rule.operator = operator
            this.setError(rule, null)

            const select = rule.el.querySelector('.rule-operator-container select')
            if (select && operator) select.value = operator.type

            const container = rule.el.querySelector('.rule-value-container')
            if (!operator || operator.nb_inputs === 0) {
                container.innerHTML = ''
                container.style.display = 'none'
                rule.value = undefined
            } else if (!previous || !container.children.length || previous.nb_inputs !== operator.nb_inputs) {
                this.renderValueInputs(rule)
            } else {
                rule.value = this.readValue(rule)
            }

            this.changed(rule, 'updateOperator')
        }

        renderOperatorSelect(rule, operators) {
            const options = operators.map((operator) => `
    <option value="${operator.type}">${escapeHtml(this.t('operators', operator.type))}</option>`).join('')

            // A single operator is shown as text, its select is kept for the value
            const html = operators.length === 1 ? `
<div>
  <span>${escapeHtml(this.t('operators', operators[0].type))}</span>
  <select class="d-none" name="${rule.id}_operator">${options}</select>
</div>` : `
<div class="control-selectlist w-100">
  <select data-control="selectlist" class="form-select" name="${rule.id}_operator">${options}</select>
</div>`

            const element = this.toElement(html)
            element.querySelector('select').value = rule.operator ? rule.operator.type : ''

            return element
        }

        //
        // Values
        //

        renderValueInputs(rule) {
            const container = rule.el.querySelector('.rule-value-container')
            container.innerHTML = ''
            rule.value = undefined

            if (!rule.filter || !rule.operator || rule.operator.nb_inputs === 0) {
                container.style.display = rule.operator && rule.operator.nb_inputs === 0 ? 'none' : ''
                return
            }

            container.style.display = ''
            for (let i = 0; i < rule.operator.nb_inputs; i++) {
                if (i > 0) container.appendChild(this.toElement('<span class="rule-value-separator">'+escapeHtml(this.options.inputsSeparator)+'</span>'))
                container.appendChild(this.toElement(this.renderValueInput(rule, rule.id+'_value_'+i, i)))
            }

            // Default value comes from the rendered inputs, e.g. the first option of a single select
            rule.value = this.readValue(rule)
        }

        renderValueInput(rule, name, index) {
            const filter = rule.filter,
                validation = filter.validation || {},
                placeholder = Array.isArray(filter.placeholder) ? filter.placeholder[index] : filter.placeholder

            if (this.inputTemplates[filter.id] !== undefined) {
                return this.inputTemplates[filter.id]
                    .replace(/name="[^"]*"/g, `name="${name}"`)
                    .replace(/id="[^"]*"/g, `id="${name}"`)
                    .trim()
            }

            switch (filter.input) {
                case 'select': {
                    const options = filter.values.map((entry) => `
    <option value="${escapeHtml(entry.value)}">${escapeHtml(entry.label)}</option>`).join('')

                    return `
<div class="control-selectlist w-100">
  <select data-control="selectlist" class="form-select" name="${name}" ${filter.multiple ? 'multiple' : ''}>
    ${filter.placeholder ? `<option value="${escapeHtml(filter.placeholder_value !== undefined ? filter.placeholder_value : -1)}" disabled selected>${escapeHtml(filter.placeholder)}</option>` : ''}${options}
  </select>
</div>`.trim()
                }
                case 'number':
                    return `<input class="form-control" type="number" name="${name}"`
                        +(validation.step !== undefined ? ` step="${escapeHtml(validation.step)}"` : '')
                        +(validation.min !== undefined ? ` min="${escapeHtml(validation.min)}"` : '')
                        +(validation.max !== undefined ? ` max="${escapeHtml(validation.max)}"` : '')
                        +(placeholder ? ` placeholder="${escapeHtml(placeholder)}"` : '')
                        +'>'
                default:
                    if (!BUILT_IN_INPUTS.includes(filter.input)) {
                        console.error('RuleBuilder: no input template for filter "'+filter.id+'" ('+filter.input+'), using a text input')
                    }

                    return `<input class="form-control" type="text" name="${name}"`
                        +(placeholder ? ` placeholder="${escapeHtml(placeholder)}"` : '')
                        +'>'
            }
        }

        valueElements(rule, index) {
            return Array.from(rule.el.querySelectorAll('.rule-value-container [name="'+rule.id+'_value_'+index+'"]'))
        }

        readValue(rule) {
            const filter = rule.filter,
                operator = rule.operator
            let values = []

            for (let i = 0; i < operator.nb_inputs; i++) {
                const element = this.valueElements(rule, i)[0]

                if (filter.input === 'select' && element && element.tagName === 'SELECT') {
                    const selected = Array.from(element.options).filter((option) => option.selected).map((option) => option.value)
                    // A single select sends a list of one for operators that take a list ("in", "not in")
                    values.push(filter.multiple ? selected : (operator.multiple ? selected.slice(0, 1) : selected[0]))
                } else {
                    values.push(element ? element.value : undefined)
                }
            }

            values = values.map((value) => (Array.isArray(value)
                ? value.map((item) => changeType(item, filter.type))
                : changeType(value, filter.type)))

            return operator.nb_inputs === 1 ? values[0] : values
        }

        writeValue(rule, value) {
            const operator = rule.operator,
                values = operator.nb_inputs === 1 ? [value] : (Array.isArray(value) ? value : [])

            for (let i = 0; i < operator.nb_inputs; i++) {
                const element = this.valueElements(rule, i)[0],
                    current = values[i]
                if (!element) continue

                if (element.tagName === 'SELECT') {
                    const selected = (Array.isArray(current) ? current : [current])
                        .filter((item) => item !== undefined && item !== null)
                        .map(String)
                    Array.from(element.options).forEach((option) => {
                        option.selected = selected.includes(option.value)
                    })
                } else {
                    element.value = current === undefined || current === null ? '' : current
                }
            }
        }

        //
        // Load and export
        //

        setRules(data) {
            if (Array.isArray(data)) data = {condition: this.options.defaultCondition, rules: data}

            if (!data || !Array.isArray(data.rules) || (data.rules.length === 0 && !this.options.allowEmpty)) {
                console.error('RuleBuilder: incorrect rules data passed', data)
                this.setRoot(true)
                return
            }

            this.loading = true
            this.setRoot(false)

            const load = (item, group) => {
                group.condition = this.options.conditions.includes(item.condition) ? item.condition : this.options.defaultCondition
                this.updateCondition(group)

                item.rules.forEach((child) => {
                    if (child.rules !== undefined) {
                        const subGroup = this.addGroup(group, false)
                        if (!subGroup) {
                            console.error('RuleBuilder: no more than '+this.options.allowGroups+' groups are allowed')
                            return
                        }
                        load(child, subGroup)
                        return
                    }

                    const rule = this.addRule(group)
                    const filter = child.id !== undefined ? this.getFilter(child.id) : null
                    if (!filter) {
                        console.error('RuleBuilder: undefined filter "'+child.id+'"')
                        return
                    }

                    this.setFilter(rule, filter)

                    const operator = OPERATORS[child.operator !== undefined ? child.operator : 'equal']
                    if (!operator) console.error('RuleBuilder: undefined operator "'+child.operator+'"')
                    this.setOperator(rule, operator || this.getOperators(filter)[0] || null)

                    if (rule.operator && rule.operator.nb_inputs !== 0 && child.value !== undefined) {
                        rule.value = child.value
                        this.writeValue(rule, child.value)
                    }
                })
            }

            try {
                load(data, this.root)
            } finally {
                this.loading = false
            }

            this.changed(this.root, 'setRules')
        }

        getRules(options = {}) {
            const valid = this.validate()
            if (!valid && !options.allowInvalid) return null

            const toJson = (group) => ({
                condition: group.condition,
                rules: group.rules.map((node) => {
                    if (node.type === 'group') return toJson(node)

                    return {
                        id: node.filter ? node.filter.id : null,
                        field: node.filter ? node.filter.field : null,
                        type: node.filter ? node.filter.type : null,
                        input: node.filter ? node.filter.input : null,
                        operator: node.operator ? node.operator.type : null,
                        value: node.operator && node.operator.nb_inputs === 0 ? null : node.value,
                    }
                }),
            })

            const result = toJson(this.root)
            result.valid = valid

            return result
        }

        //
        // Validation
        //

        validate() {
            this.nodes.forEach((node) => this.setError(node, null))

            const validateGroup = (group) => {
                let done = 0, errors = 0

                group.rules.forEach((node) => {
                    if (node.type === 'group') {
                        validateGroup(node) ? done++ : errors++
                        return
                    }

                    if (!node.filter) {
                        this.setError(node, ['no_filter'])
                        errors++
                        return
                    }

                    if (!node.operator) {
                        this.setError(node, ['no_operator'])
                        errors++
                        return
                    }

                    if (node.operator.nb_inputs !== 0) {
                        const result = this.validateValue(node, node.value)
                        if (result !== true) {
                            this.setError(node, result)
                            errors++
                            return
                        }
                    }

                    done++
                })

                if (errors > 0) return false

                if (done === 0 && (!this.options.allowEmpty || group !== this.root)) {
                    this.setError(group, ['empty_group'])
                    return false
                }

                return true
            }

            return validateGroup(this.root)
        }

        validateValue(rule, value) {
            const filter = rule.filter,
                operator = rule.operator,
                validation = filter.validation || {},
                values = operator.nb_inputs === 1 ? [value] : (Array.isArray(value) ? value : [])

            for (let i = 0; i < operator.nb_inputs; i++) {
                const current = values[i]

                if (!operator.multiple && Array.isArray(current) && current.length > 1) {
                    return ['operator_not_multiple', this.t('operators', operator.type)]
                }

                if (filter.input === 'select') {
                    if (current === undefined || current === null || current.length === 0
                        || (filter.placeholder && current == filter.placeholder_value)) {
                        if (!validation.allow_empty_value) return ['select_empty']
                    }
                    continue
                }

                const items = Array.isArray(current) ? current : [current]
                for (const item of items) {
                    const isEmpty = item === undefined || item === null || item.length === 0

                    switch (TYPES[filter.type]) {
                        case 'number':
                            if (isEmpty) {
                                if (!validation.allow_empty_value) return ['number_nan']
                                break
                            }
                            if (isNaN(item)) return ['number_nan']
                            if (filter.type === 'integer' && parseInt(item) != item) return ['number_not_integer']
                            if (filter.type === 'double' && parseFloat(item) != item) return ['number_not_double']
                            break
                        case 'datetime':
                            if (isEmpty && !validation.allow_empty_value) return ['datetime_empty']
                            break
                        default:
                            if (isEmpty && !validation.allow_empty_value) return ['string_empty']
                    }
                }
            }

            if ((operator.type === 'between' || operator.type === 'not_between')
                && TYPES[filter.type] === 'number' && values.length === 2 && values[0] > values[1]
            ) {
                return ['number_between_invalid', values[0], values[1]]
            }

            return true
        }

        setError(node, error) {
            if (!node || !node.el) return

            node.error = error
            node.el.classList.toggle('has-error', !!error)

            const container = node.type === 'group'
                ? node.el.querySelector(':scope > .rules-group-header > .error-container')
                : node.el.querySelector(':scope > .error-container')

            if (!container) return
            if (error) {
                container.setAttribute('title', format(this.t('errors', error[0]), error.slice(1)))
            } else {
                container.removeAttribute('title')
            }
        }

        toElement(html) {
            const template = document.createElement('template')
            template.innerHTML = html.trim()

            return template.content.firstElementChild
        }
    }

    RuleBuilder.DEFAULTS = {
        filters: [],
        rules: false,
        lang: {},
        inputTemplates: {},
        conditions: ['AND', 'OR'],
        defaultCondition: 'AND',
        allowGroups: -1,
        allowEmpty: false,
        inputsSeparator: ' , ',
    }

    RuleBuilder.LANG = {
        add_rule: 'Add rule',
        add_group: 'Add group',
        delete_rule: 'Delete',
        delete_group: 'Delete',
        select_placeholder: '------',
        conditions: {},
        operators: {},
        errors: {},
    }

    RuleBuilder.OPERATORS = OPERATORS

    ti.RuleBuilder = RuleBuilder
    ti.widget('ruleBuilder', RuleBuilder, {auto: false})
})();
