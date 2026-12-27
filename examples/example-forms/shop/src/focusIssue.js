// Focuses what an issue is about: its input, else the first input inside it,
// else the nearest thing around it that shows a message.
export function focusIssue(form, path) {
  const named = [...form.elements].filter((element) => element.name)
  const shown = [...form.querySelectorAll('[data-issue]')]

  for (let at = path; at; at = at.replace(/(^|\.)[^.[\]]+$|\[[^\]]*\]$/, '')) {
    const target =
      named.find((element) => element.name === at) ??
      shown.find((element) => element.dataset.issue === at) ??
      named.find((element) => element.name.startsWith(`${at}.`))
    if (target) return target.focus()
  }

  form.querySelector('[data-summary]')?.focus()
}
