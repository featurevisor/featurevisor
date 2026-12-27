// Without the issues of the fields that changed, of what is inside them and of
// the groups around them, such as an address that was missing.
export function clearIssues(issues, paths) {
  return issues.filter(({ path }) => {
    const at = `${path.join('.')}.`

    return !paths.some((each) => {
      const changed = `${each}.`

      return at.startsWith(changed) || changed.startsWith(at)
    })
  })
}

// `order` lists the rows' old indexes as they are now: [0, 2] after removing
// row 1, [1, 0] after swapping two. Each issue follows its row, and the list's
// own goes.
export function moveIssues(issues, list, order) {
  const depth = list.split('.').length

  return issues.flatMap((issue) => {
    const { path } = issue
    if (path.slice(0, depth).join('.') !== list) return [issue]

    const index = order.indexOf(path[depth])
    return index < 0
      ? []
      : [
          {
            ...issue,
            path: [...path.slice(0, depth), index, ...path.slice(depth + 1)],
          },
        ]
  })
}
