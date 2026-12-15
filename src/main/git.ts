import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { GitState } from '../shared/types';

const run = promisify(execFile);

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await run('git', args, { cwd, env: { ...process.env, LC_ALL: 'C' }, maxBuffer: 8 * 1024 * 1024, windowsHide: true });
  return stdout.trimEnd();
}

export async function gitState(projectPath: string): Promise<GitState> {
  const empty = { branch: '', status: '', diff: '', worktrees: [] };
  try {
    if (await git(projectPath, ['rev-parse', '--is-inside-work-tree']) !== 'true') return { ...empty, worktreeStatus: 'notRepository' };
  } catch (error) {
    const failure = error as { code?: string; stderr?: string };
    const worktreeStatus = failure.code === 'ENOENT' ? 'gitUnavailable'
      : failure.stderr?.includes('not a git repository') ? 'notRepository' : 'unavailable';
    return { ...empty, worktreeStatus };
  }
  const hasHead = await git(projectPath, ['rev-parse', '--verify', 'HEAD']).then(() => true, () => false);
  try {
    const [branch, status, diff, worktreeText] = await Promise.all([
      git(projectPath, ['branch', '--show-current']),
      git(projectPath, ['status', '--short']),
      git(projectPath, hasHead ? ['diff', 'HEAD', '--no-ext-diff', '--', '.'] : ['diff', '--no-ext-diff', '--', '.']),
      git(projectPath, ['worktree', 'list', '--porcelain']),
    ]);
    const worktrees: GitState['worktrees'] = [];
    let current: Partial<GitState['worktrees'][number]> = {};
    for (const line of `${worktreeText}\n\n`.split('\n')) {
      if (!line) { if (current.path) worktrees.push({ path: current.path, branch: current.branch ?? '', head: current.head ?? '' }); current = {}; }
      else if (line.startsWith('worktree ')) current.path = line.slice(9);
      else if (line.startsWith('HEAD ')) current.head = line.slice(5);
      else if (line.startsWith('branch ')) current.branch = line.slice(7).replace('refs/heads/', '');
    }
    return { branch: branch || '(detached)', status, diff, worktrees, worktreeStatus: hasHead ? 'ready' : 'noCommits' };
  } catch { return { ...empty, worktreeStatus: 'unavailable' }; }
}

function managedBase(projectPath: string, userData: string): string {
  return path.join(userData, 'worktrees', crypto.createHash('sha256').update(fs.realpathSync(projectPath)).digest('hex').slice(0, 12));
}

export async function createWorktree(projectPath: string, name: string, userData: string): Promise<string> {
  const state = await gitState(projectPath);
  if (state.worktreeStatus !== 'ready') throw new Error(`C0DEX_WORKTREE_${state.worktreeStatus}`);
  const slug = name.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  if (!slug) throw new Error('C0DEX_WORKTREE_invalidName');
  const base = managedBase(projectPath, userData);
  fs.mkdirSync(base, { recursive: true });
  const target = path.join(base, slug);
  if (fs.existsSync(target)) throw new Error('C0DEX_WORKTREE_exists');
  const branchExists = await git(projectPath, ['show-ref', '--verify', '--quiet', `refs/heads/c0dex/${slug}`]).then(() => true, () => false);
  if (branchExists) throw new Error('C0DEX_WORKTREE_exists');
  try { await git(projectPath, ['worktree', 'add', '-b', `c0dex/${slug}`, target, 'HEAD']); }
  catch { throw new Error('C0DEX_WORKTREE_createFailed'); }
  return target;
}

export async function removeWorktree(projectPath: string, target: string, userData: string): Promise<void> {
  const base = fs.realpathSync(managedBase(projectPath, userData));
  const resolved = fs.realpathSync(target);
  if (!resolved.startsWith(base + path.sep)) throw new Error('Only C0dex-managed worktrees can be removed here.');
  await git(projectPath, ['worktree', 'remove', resolved]);
}
