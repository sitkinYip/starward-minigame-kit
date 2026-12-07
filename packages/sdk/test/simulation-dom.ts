export class TestElement extends EventTarget {
  hidden = false
  disabled = false
  open = false
  removed = false
  textContent = ''
  innerHTML = ''
  value = ''
  scrollTop = 0
  scrollHeight = 0
  elementsBySelector = new Map<string, TestElement>()

  querySelector(selector: string) { return this.elementsBySelector.get(selector) ?? null }
  setAttribute() {}
  remove() { this.removed = true }
  showModal() { this.open = true }
  close() { this.open = false }
  click() { if (!this.disabled) this.dispatchEvent(new Event('click')) }
}

export function createSettingsForm() {
  const fields = new Map(Object.entries({
    theme: { value: 'dark' }, mode: { value: 'play' }, muted: { checked: false }, reducedMotion: { checked: false },
    penalty: { value: 'none' }, judge: { value: 'result' }, minScore: { valueAsNumber: 300 },
    answer: { value: 'STAR-PULSE-V1' }, config: { value: '{}' },
  }))
  const mode = fields.get('mode') as { value: string }
  const form = Object.assign(new TestElement(), { elements: { namedItem: (name: string) => fields.get(name) } })
  for (const selector of ['[data-score]', '[data-answer]', '[data-config-error]']) {
    form.elementsBySelector.set(selector, new TestElement())
  }
  return {
    form,
    setMode(value: string) {
      mode.value = value
      form.dispatchEvent(new Event('change'))
    },
  }
}
