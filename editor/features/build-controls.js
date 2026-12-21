// Section 1 (build): the Stop build button that replaces Compile while a build runs.

/**
 * @param {object} options
 * @param {HTMLButtonElement} options.stop     the Stop build button
 * @param {HTMLButtonElement} options.compile  the Compile button it stands in for
 * @param {() => string | undefined} options.key  the review session key
 * @param {(error: Error) => void} options.onError
 */
export function setupBuildControls({ stop, compile, key, onError }) {
  let building = false
  stop.addEventListener('click', async () => {
    const session = key()
    if (!session) return
    stop.disabled = true
    try {
      await orca.plugin.request('build.stop', { key: session })
    } catch (error) {
      stop.disabled = false
      onError(error)
    }
  })
  return {
    /** Shows Stop build instead of Compile while `status` is building. */
    render(status) {
      const next = status === 'building'
      if (next === building) return
      const focused = document.activeElement === (building ? stop : compile)
      building = next
      stop.hidden = !building
      stop.disabled = false
      compile.hidden = building
      if (focused) (building ? stop : compile).focus()
    }
  }
}
