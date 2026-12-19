import { git } from './files.mjs'

export async function createReviewWorktree(source, name, host) {
  const baseBranch = (await git(source.path, 'rev-parse', 'HEAD')).trim()
  const { workspaceId } = await host.call('workspace.create', {
    projectId: source.projectId, hostId: 'local', name, setup: 'skip', baseBranch
  })
  const { workspaces } = await host.call('workspace.list')
  const workspace = workspaces.find((row) => row.id === workspaceId && row.kind === 'worktree' && row.hostId === 'local')
  if (!workspace || workspace.id === source.id) throw new Error('The isolated review worktree could not be found.')
  return workspace
}
