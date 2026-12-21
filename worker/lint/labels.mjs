// Duplicate \label names, with every place each one is defined. TeX itself only says
// "There were multiply-defined labels" without saying where.

export function duplicateLabels(index) {
  const byName = new Map()
  for (const label of index.labels ?? []) {
    if (!byName.has(label.name)) byName.set(label.name, [])
    byName.get(label.name).push(label)
  }
  const issues = []
  for (const [name, labels] of byName) {
    if (labels.length < 2) continue
    for (const label of labels) {
      const others = labels.filter((other) => other !== label).map(({ file, line }) => `${file}:${line}`)
      issues.push({
        source: 'labels', severity: 'warning', file: label.file, line: label.line, column: null, length: null, code: null,
        message: `Label "${name}" is defined ${labels.length} times; also at ${others.join(', ')}.`
      })
    }
  }
  return { issues, notes: [] }
}
