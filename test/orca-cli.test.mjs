import assert from 'node:assert/strict'
import test from 'node:test'
import { cliCandidates } from '../worker/orca-agent.mjs'

test('Windows finds the native orca.exe beside Orca, never orca.cmd', () => {
  const candidates = cliCandidates({
    platform: 'win32',
    env: { LOCALAPPDATA: 'C:\\Users\\Ada\\AppData\\Local', ProgramFiles: 'C:\\Program Files' },
    execPath: 'D:\\Apps\\Orca\\Orca.exe',
    home: 'C:\\Users\\Ada'
  })
  assert.deepEqual(candidates, [
    'D:\\Apps\\Orca\\resources\\bin\\orca.exe',
    'C:\\Users\\Ada\\AppData\\Local\\Programs\\Orca\\resources\\bin\\orca.exe',
    'C:\\Program Files\\Orca\\resources\\bin\\orca.exe',
    'orca.exe'
  ])
  assert.ok(candidates.every((candidate) => !/\.(cmd|bat)$/i.test(candidate)))
})

test('Windows falls back to the user profile when LOCALAPPDATA is missing', () => {
  const candidates = cliCandidates({ platform: 'win32', env: {}, execPath: 'C:\\node\\node.exe', home: 'C:\\Users\\Ada' })
  assert.ok(candidates.includes('C:\\Users\\Ada\\AppData\\Local\\Programs\\Orca\\resources\\bin\\orca.exe'))
  assert.equal(candidates.at(-1), 'orca.exe')
})

test('macOS resolves the app bundle from the worker or a helper executable', () => {
  for (const execPath of [
    '/Volumes/Apps/Orca.app/Contents/MacOS/Orca',
    '/Volumes/Apps/Orca.app/Contents/Frameworks/Orca Helper.app/Contents/MacOS/Orca Helper'
  ]) {
    const candidates = cliCandidates({ platform: 'darwin', env: {}, execPath, home: '/Users/ada' })
    assert.equal(candidates[0], '/Volumes/Apps/Orca.app/Contents/Resources/bin/orca')
    assert.equal(candidates.at(-1), 'orca')
  }
  const plainNode = cliCandidates({ platform: 'darwin', env: {}, execPath: '/usr/local/bin/node', home: '/Users/ada' })
  assert.deepEqual(plainNode, [
    '/Applications/Orca.app/Contents/Resources/bin/orca',
    '/Users/ada/Applications/Orca.app/Contents/Resources/bin/orca',
    'orca'
  ])
})

test('Linux uses orca-ide, never the screen reader named orca', () => {
  const candidates = cliCandidates({ platform: 'linux', env: {}, execPath: '/opt/Orca/orca', home: '/home/ada' })
  assert.deepEqual(candidates, ['/opt/Orca/resources/bin/orca-ide', 'orca-ide'])
  assert.ok(!candidates.includes('orca'))
})

test('ORCA_CLI_COMMAND takes precedence on every platform', () => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    const candidates = cliCandidates({ platform, env: { ORCA_CLI_COMMAND: '/custom/orca' }, execPath: '/x/y', home: '/h' })
    assert.equal(candidates[0], '/custom/orca')
  }
})
