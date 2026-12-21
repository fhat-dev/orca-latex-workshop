// The LaTeX panel: build status, toolbar, word count and diagnostics for the document open in the
// LaTeX Review editor. Answers come from the worker's `extras.*` requests.
import {
  atom, read, set, plugin, Badge, Button, Callout, Card, Collapsible, EmptyState, KeyValue, List,
  ListItem, Row, Stack, Text, Toolbar
} from 'orca'
import { buildBadge, buildSummary, issueItem, wordCountView } from './latex-model.js'

const state = atom(null)
const failure = atom('')
const busy = atom('')

async function refresh() {
  try {
    set(state, await plugin.request('extras.toolbar'))
    set(failure, '')
  } catch (error) {
    set(failure, error.message)
  }
}

async function run(action) {
  set(busy, action.id)
  try {
    await plugin.request(action.request, action.input, { timeoutMs: 120_000 })
    set(failure, '')
  } catch (error) {
    set(failure, error.message)
  } finally {
    set(busy, '')
    await refresh()
  }
}

async function open(key, target) {
  try {
    await plugin.request('review.openSource', { key, file: target.file, line: target.line })
  } catch (error) {
    set(failure, error.message)
  }
}

export function setup(ctx) {
  void refresh()
  const timer = setInterval(() => {
    if (read(ctx.visible)) void refresh()
  }, 2000)
  return () => clearInterval(timer)
}

function WordCount({ count }) {
  const view = wordCountView(count)
  if (view.message) return <Text muted={!view.tone} tone={view.tone}>{view.message}</Text>
  return (
    <Stack gap="xs">
      <Text size="sm" muted>{view.title}</Text>
      <KeyValue label="Word count" items={view.items} />
      {view.notes.map((note, index) => <Text key={`${index}`} size="sm" tone="warning">texcount: {note}</Text>)}
    </Stack>
  )
}

export default function Panel() {
  const current = read(state)
  const message = read(failure)
  const running = read(busy)
  if (!current?.document) {
    return (
      <Stack gap="md">
        <EmptyState icon="file-text" title="No LaTeX document open"
          description="Open a .tex file in the LaTeX Review editor. This panel follows the editor you are using." />
        {message ? <Callout tone="danger">{message}</Callout> : null}
      </Stack>
    )
  }
  const { document, build, issues, wordCount, actions } = current
  const badge = buildBadge(build)
  const summary = buildSummary(build)
  const rows = issues.map((issue, index) => issueItem(issue, document.root, index))
  return (
    <Stack gap="md">
      <Stack gap="xs">
        <Row justify="between" align="center" gap="sm">
          <Text weight="semibold" truncate>{document.root}</Text>
          <Badge tone={badge.tone}>{badge.label}</Badge>
        </Row>
        {document.sourceFile && document.sourceFile !== document.root
          ? <Text size="sm" muted truncate>Editing {document.sourceFile}</Text> : null}
        {summary ? <Text size="sm" muted>{summary}</Text> : null}
      </Stack>
      <Toolbar label="LaTeX actions" gap="sm">
        {actions.map((action) => (
          <Button key={action.id} size="sm" variant="outline" icon={action.icon}
            disabled={Boolean(running)} onPress={() => run(action)}>{action.label}</Button>
        ))}
      </Toolbar>
      {message ? <Callout tone="danger">{message}</Callout> : null}
      {build?.status === 'failed' && build.error && !build.errors
        ? <Callout tone="danger" title="Build failed">{build.error}</Callout> : null}
      <Card title="Word count">
        <WordCount count={wordCount} />
      </Card>
      <Collapsible title={rows.length ? `Diagnostics (${rows.length}${rows.length === 20 ? '+' : ''})` : 'Diagnostics'}
        defaultOpen={rows.length > 0}>
        {rows.length
          ? (
            <List label="Build diagnostics">
              {rows.map((row) => (
                <ListItem key={row.key} icon={row.icon} title={row.title} description={row.description}
                  onPress={row.target ? () => open(document.key, row.target) : undefined} />
              ))}
            </List>
            )
          : <Text muted size="sm">{build?.buildNumber ? 'No diagnostics for this build.' : 'Build to see diagnostics.'}</Text>}
      </Collapsible>
    </Stack>
  )
}
