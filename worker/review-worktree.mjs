import { lstat } from 'node:fs/promises'
import path from 'node:path'
import { git } from './files.mjs'
import { callOrca, orcaAgents } from './orca-agent.mjs'

function selector(id) {
  return id.startsWith('identity:') || id.startsWith('id:') ? id : 'id:' + id
}

// Orca makes child worktrees from the project's own checkout, also for a document in a task
// folder's companion checkout.
const projectPath = (source) => source.anchor ?? source.path

export function reviewWorktrees(call = callOrca, agents = orcaAgents) {
  const show = async (source, id) => (await call(source, 'worktree', 'show', '--worktree', selector(id))).worktree
  return {
    ...agents,
    async prepare(source, name) {
      const parent = await show(source, source.id)
      const base = (await git(projectPath(source), 'rev-parse', 'HEAD')).trim()
      if (!parent?.id || !parent.address?.worktree || parent.hostId !== 'local') {
        throw new Error('Orca could not verify the writer’s worktree.')
      }
      return { name, base, parentId: parent.id, parentSelector: parent.address.worktree }
    },
    async create(source, creation) {
      const { name, base, parentSelector } = creation
      const args = ['worktree', 'create', '--name', name, '--setup', 'skip', '--base-branch', base, '--parent-worktree', parentSelector]
      let result
      try {
        result = await call(source, ...args)
      } catch (error) {
        if (['ENOENT', 'invalid_params', 'selector_not_found', 'runtime_access_denied', 'unsupported_capability'].includes(error.code)) {
          error.definiteRefusal = true
        }
        const requestId = error.data?.requestId
        if (error.code !== 'runtime_timeout' || typeof requestId !== 'string') throw error
        result = await call(source, ...args, '--retry-request', requestId)
      }
      return verifyCreated(result.worktree, creation)
    },
    async recover(source, creation) {
      let worktree
      try {
        ({ worktree } = await call(source, 'worktree', 'show', '--worktree', 'name:' + creation.name))
      } catch (error) {
        if (error.code !== 'selector_not_found') throw error
        const entries = await git(projectPath(source), 'worktree', 'list', '--porcelain', '-z')
        if (entries.split('\0').some((entry) => {
          const name = entry.startsWith('worktree ') ? path.basename(entry.slice(9)) : ''
          return name === creation.name || name.startsWith(creation.name + '-')
        })) throw new Error('Git still lists a checkout matching the attempted review name.')
        return null
      }
      if (worktree.displayName !== creation.name) throw new Error('Orca could not find the expected review workspace.')
      return verifyCreated(worktree, creation)
    },
    async verify(source, child) {
      const worktree = await show(source, child.id)
      if (worktree?.id !== child.worktreeId || worktree.path !== child.path ||
          worktree.hostId !== 'local' || worktree.parentWorktreeId !== child.parentId) {
        throw new Error('Orca could not verify the review worktree.')
      }
    },
    async absent(source, child) {
      try {
        await show(source, child.id)
        return false
      } catch (error) {
        if (error.code !== 'selector_not_found') throw error
      }
      const entries = await git(projectPath(source), 'worktree', 'list', '--porcelain', '-z')
      if (entries.split('\0').includes('worktree ' + child.path)) return false
      return lstat(child.path).then(() => false, (error) => {
        if (error.code === 'ENOENT') return true
        throw error
      })
    },
    async remove(source, child) {
      const result = await call(source, 'worktree', 'rm', '--worktree', selector(child.id), '--delete-branch')
      if (result.removing) throw new Error('Orca has not confirmed the child worktree was removed.')
    }
  }
}

function verifyCreated(worktree, { parentId, base }) {
  if (!worktree?.identity?.key || worktree.id === parentId || worktree.parentWorktreeId !== parentId ||
      worktree.hostId !== 'local' || worktree.head !== base) {
    throw new Error('Orca did not verify the new review worktree as a child of the writer’s worktree.')
  }
  return { id: 'identity:' + worktree.identity.key, worktreeId: worktree.id, parentId, path: worktree.path, head: base }
}
