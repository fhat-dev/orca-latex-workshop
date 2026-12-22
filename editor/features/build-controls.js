// Section 1 (build): the Stop build button that replaces Compile while a build runs, and the
// build log's Clean aux files button.

/**
 * @param {object} options
 * @param {HTMLButtonElement} options.stop     the Stop build button
 * @param {HTMLButtonElement} options.compile  the Compile button it stands in for
 * @param {HTMLButtonElement} options.clean    the Clean aux files button
 * @param {HTMLElement} options.cleanStatus    where cleaning reports what it removed
 * @param {() => string | undefined} options.key  the review session key
 * @param {(error: Error) => void} options.onError
 */
export function setupBuildControls({ stop, compile, clean, cleanStatus, key, onError }) {
  let building = false
  clean.addEventListener('click', async () => {
    const session = key()
    if (!session) return
    clean.disabled = true
    cleanStatus.textContent = 'Cleaning…'
    try {
      const result = await orca.plugin.request('build.clean', { key: session })
      cleanStatus.textContent = result.message
    } catch (error) {
      cleanStatus.textContent = error.message
    } finally {
      clean.disabled = false
    }
  })
  stop.addEventListener('click', async () => {
    const session = key()
    if (!session) return
    stop.disabled = true
    try {
      await orca.plugin.request('build.stop', { key: session })
    } catch (error) {
      onError(error)
    } finally {
      // The next build may start before the editor sees this one end.
      stop.disabled = false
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
