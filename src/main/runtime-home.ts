import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export function defaultRuntimeHome(userHome = os.homedir()): string {
  return path.join(userHome, '.c0dex');
}

export function normalizeRuntimeHome(value: unknown, userHome = os.homedir()): string {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) throw new Error('C0DEX_HOME_invalidPath');
  let expanded = value.trim();
  if (expanded === '~') expanded = userHome;
  else if (/^~[\\/]/.test(expanded)) expanded = path.join(userHome, expanded.slice(2));
  if (!path.isAbsolute(expanded)) throw new Error('C0DEX_HOME_invalidPath');
  const normalized = path.normalize(expanded);
  if (normalized === path.parse(normalized).root) throw new Error('C0DEX_HOME_invalidPath');
  // Resolve existing parents so symlink aliases cannot bypass overlap checks.
  const tail: string[] = [];
  let parent = normalized;
  while (!fs.existsSync(parent)) { tail.unshift(path.basename(parent)); parent = path.dirname(parent); }
  // On Windows, resolve 8.3 aliases to the same long path used by the core.
  const canonical = process.platform === 'win32' ? fs.realpathSync.native(parent) : fs.realpathSync(parent);
  return path.join(canonical, ...tail);
}

function hasData(directory: string): boolean {
  if (!fs.existsSync(directory)) return false;
  if (!fs.statSync(directory).isDirectory()) throw new Error('C0DEX_HOME_notDirectory');
  return fs.readdirSync(directory).length > 0;
}

export function ensureRuntimeHome(directory: string): void {
  try {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (!fs.statSync(directory).isDirectory()) throw new Error('C0DEX_HOME_notDirectory');
    const probe = path.join(directory, `.c0dex-write-${randomUUID()}`);
    fs.writeFileSync(probe, '', { flag: 'wx', mode: 0o600 });
    fs.unlinkSync(probe);
  } catch (error) {
    if (fs.existsSync(directory) && !fs.statSync(directory).isDirectory()) throw new Error('C0DEX_HOME_notDirectory');
    throw new Error('C0DEX_HOME_notWritable');
  }
}

export function validateHomeChange(source: string, value: unknown, copyData: boolean): string {
  const target = normalizeRuntimeHome(value);
  const original = normalizeRuntimeHome(source);
  if (target === original) return target;
  if (copyData) {
    const relative = path.relative(original, target);
    const reverse = path.relative(target, original);
    const inside = (value: string) => value !== '' && !value.startsWith(`..${path.sep}`) && value !== '..' && !path.isAbsolute(value);
    if (inside(relative) || inside(reverse)) throw new Error('C0DEX_HOME_overlap');
    if (hasData(target)) throw new Error('C0DEX_HOME_notEmpty');
  } else if (fs.existsSync(target) && !fs.statSync(target).isDirectory()) throw new Error('C0DEX_HOME_notDirectory');
  return target;
}

/** Copy a stopped core's complete state atomically, preserving the original. */
export function prepareHomeChange(source: string, target: string, copyData: boolean): void {
  target = validateHomeChange(source, target, copyData);
  if (normalizeRuntimeHome(source) === target || !copyData || !hasData(source)) { ensureRuntimeHome(target); return; }
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  const stage = path.join(path.dirname(target), `.c0dex-migration-${randomUUID()}`);
  try {
    fs.cpSync(source, stage, { recursive: true, force: false, errorOnExist: true, verbatimSymlinks: true });
    relocateRolloutIndexes(stage, normalizeRuntimeHome(source), target);
    ensureRuntimeHome(stage);
    if (fs.existsSync(target)) fs.rmdirSync(target); // Only an empty directory may be replaced.
    fs.renameSync(stage, target);
  } catch {
    throw new Error('C0DEX_HOME_copyFailed');
  } finally { if (fs.existsSync(stage)) fs.rmSync(stage, { recursive: true, force: true }); }
}

/** The pinned core stores absolute rollout locations in its state database.
 * Only relocate those indexes; changing JSONL content would invalidate byte offsets.
 */
function relocateRolloutIndexes(stage: string, source: string, target: string): void {
  for (const name of fs.readdirSync(stage).filter(name => /^state_\d+\.sqlite$/.test(name))) {
    const db = new DatabaseSync(path.join(stage, name));
    try {
      db.exec('BEGIN IMMEDIATE');
      for (const table of ['threads', 'rollout_migration_skipped_rollouts']) {
        const columns = db.prepare(`PRAGMA table_info(${table})`).all();
        if (!columns.some(column => column.name === 'rollout_path')) continue;
        const update = db.prepare(`UPDATE ${table} SET rollout_path = ? WHERE rollout_path = ?`);
        for (const row of db.prepare(`SELECT DISTINCT rollout_path FROM ${table}`).all()) {
          if (typeof row.rollout_path !== 'string' || !path.isAbsolute(row.rollout_path)) continue;
          // Windows indexes can store extended paths even when the selected home uses a drive letter.
          const relative = path.relative(path.toNamespacedPath(source), path.toNamespacedPath(normalizeRuntimeHome(row.rollout_path)));
          if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) continue;
          update.run(path.join(target, relative), row.rollout_path);
        }
      }
      db.exec('COMMIT');
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    finally { db.close(); }
  }
}

/** Migrate only C0dex's legacy folder; never read or copy ~/.codex. */
export function initializeRuntimeHome(saved: string | null, legacy: string, defaultHome = defaultRuntimeHome()): string {
  if (saved) { const target = normalizeRuntimeHome(saved); ensureRuntimeHome(target); return target; }
  const target = normalizeRuntimeHome(defaultHome);
  if (hasData(legacy)) {
    // If both folders already contain data, preserve access to the legacy history.
    if (hasData(target)) { ensureRuntimeHome(legacy); return normalizeRuntimeHome(legacy); }
    prepareHomeChange(legacy, target, true);
  } else ensureRuntimeHome(target);
  return target;
}
