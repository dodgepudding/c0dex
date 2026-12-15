import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { build } from 'esbuild';

const run = promisify(execFile);
const built = await build({ entryPoints: ['src/main/git.ts'], bundle: true, write: false, format: 'esm', platform: 'node' });
const { gitState, createWorktree, removeWorktree } = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`);
const git = (cwd, ...args) => run('git', args, { cwd });

test('non-repository and uncommitted repository cannot create worktrees or alter the project', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'c0dex-git-'));
  try {
    const project = path.join(root, 'project');
    const userData = path.join(root, 'user data');
    await mkdir(project);
    assert.equal((await gitState(project)).worktreeStatus, 'notRepository');
    await assert.rejects(createWorktree(project, 'main', userData), /C0DEX_WORKTREE_notRepository/);
    assert.deepEqual(await readdir(project), []);
    assert.deepEqual(await readdir(root), ['project']);
    await git(project, 'init');
    assert.equal((await gitState(project)).worktreeStatus, 'noCommits');
    await assert.rejects(createWorktree(project, 'main', userData), /C0DEX_WORKTREE_noCommits/);
    assert.deepEqual(await readdir(root), ['project']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Git worktree starts from HEAD, preserves original changes and rejects duplicate branch names', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'c0dex-git-'));
  try {
    const project = path.join(root, 'project');
    const userData = path.join(root, 'user data');
    await mkdir(project);
    await git(project, 'init');
    await writeFile(path.join(project, 'file.txt'), 'committed');
    await git(project, 'add', 'file.txt');
    await git(project, '-c', 'user.name=C0dex Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-m', 'Initial commit');
    await writeFile(path.join(project, 'file.txt'), 'local changes');
    assert.equal((await gitState(project)).worktreeStatus, 'ready');
    const target = await createWorktree(project, 'Feature Test', userData);
    assert.equal(await readFile(path.join(target, 'file.txt'), 'utf8'), 'committed');
    assert.equal(await readFile(path.join(project, 'file.txt'), 'utf8'), 'local changes');
    const state = await gitState(target);
    assert.equal(state.worktreeStatus, 'ready');
    assert.equal(state.branch, 'c0dex/feature-test');
    assert.equal(state.worktrees.length, 2);
    await assert.rejects(createWorktree(project, 'Feature Test', userData), /C0DEX_WORKTREE_exists/);
    await removeWorktree(project, target, userData);
    // Removal keeps the branch, so reusing the name still needs a clear error.
    await assert.rejects(createWorktree(project, 'Feature Test', userData), /C0DEX_WORKTREE_exists/);
    await assert.rejects(createWorktree(project, '---', userData), /C0DEX_WORKTREE_invalidName/);
    assert.equal((await gitState(project)).worktrees.length, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('missing Git is reported as unavailable and blocks creation', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'c0dex-git-'));
  const originalPath = process.env.PATH;
  try {
    process.env.PATH = root;
    assert.equal((await gitState(root)).worktreeStatus, 'gitUnavailable');
    await assert.rejects(createWorktree(root, 'test', path.join(root, 'data')), /C0DEX_WORKTREE_gitUnavailable/);
    assert.deepEqual(await readdir(root), []);
  } finally {
    if (originalPath === undefined) delete process.env.PATH; else process.env.PATH = originalPath;
    await rm(root, { recursive: true, force: true });
  }
});
