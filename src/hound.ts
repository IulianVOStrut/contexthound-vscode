import { spawn, ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

/**
 * Finds the hound command and runs it.
 *
 * Nothing here goes through a shell, so paths with spaces need no quoting and
 * special characters in a path are never interpreted.
 */

/** Older versions can be stalled by a crafted file in the workspace. */
export const MIN_SAFE_VERSION = '2.3.4';

const NPX_PACKAGE = `context-hound@^${MIN_SAFE_VERSION}`;
const VERSION_TIMEOUT_MS = 10_000;
const isWindows = process.platform === 'win32';

export type HoundSource = 'setting' | 'local' | 'global' | 'npx';

export interface Launch {
  command: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
}

export interface Hound extends Launch {
  source: HoundSource;
  /** Undefined when it could not be found out. */
  version?: string;
}

// ─── Versions ────────────────────────────────────────────────────────────────

/** True when `version` is lower than `minimum`. A pre-release counts as lower. */
export function isOlder(version: string, minimum: string): boolean {
  const parse = (v: string): number[] => v.split(/[-+]/)[0].split('.').map(Number);
  const a = parse(version);
  const b = parse(minimum);
  for (let i = 0; i < 3; i++) {
    const diff = (a[i] || 0) - (b[i] || 0);
    if (diff !== 0) { return diff < 0; }
  }
  return version.includes('-') && !minimum.includes('-');
}

export function upgradeCommand(source: HoundSource): string {
  return source === 'local'
    ? 'npm install --save-dev context-hound@latest'
    : 'npm install --global context-hound@latest';
}

// ─── Finding programs ────────────────────────────────────────────────────────

function isFile(p: string): boolean {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

function isInside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Look a program up on PATH. Relative PATH entries and entries inside the
 * workspace are skipped, so a repository cannot supply the program. (Windows
 * itself would look in the current directory first.)
 */
export function findOnPath(name: string, root: string, pathVar = process.env.PATH ?? ''): string | undefined {
  const names = isWindows && path.extname(name) === '' ? [`${name}.exe`, `${name}.cmd`] : [name];
  for (const entry of pathVar.split(path.delimiter)) {
    const dir = entry.replace(/^"(.*)"$/, '$1');
    if (!path.isAbsolute(dir) || isInside(dir, root)) { continue; }
    for (const candidate of names) {
      const file = path.join(dir, candidate);
      if (!isFile(file)) { continue; }
      try {
        fs.accessSync(file, fs.constants.X_OK);
        return file;
      } catch { /* not executable: keep looking */ }
    }
  }
  return undefined;
}

/** Run a script with VS Code's own Node.js, or the one on PATH if that is too old for hound. */
function nodeLaunch(script: string, root: string): Launch {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 20 || (major === 20 && minor < 19)) {
    const node = findOnPath('node', root);
    if (node && !/\.cmd$/i.test(node)) { return { command: node, args: [script] }; }
  }
  return { command: process.execPath, args: [script], env: { ELECTRON_RUN_AS_NODE: '1' } };
}

/** The script a Windows .cmd shim made by npm, pnpm or Yarn starts. */
export function scriptOfCmdShim(shim: string): string | undefined {
  let text: string;
  try { text = fs.readFileSync(shim, 'utf8'); } catch { return undefined; }
  const match = /"(?:%~dp0|%dp0%)\\?([^"%]+\.[cm]?js)"/i.exec(text);
  if (!match) { return undefined; }
  const script = path.resolve(path.dirname(shim), ...match[1].split('\\'));
  return isFile(script) ? script : undefined;
}

/** Name, version and command script of the package in `dir`, if it is context-hound. */
function readHoundPackage(dir: string): { version: string; script: string } | undefined {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const bin: unknown = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.hound;
    if (pkg.name !== 'context-hound' || typeof bin !== 'string') { return undefined; }
    const script = path.join(dir, bin);
    return isFile(script) ? { version: String(pkg.version), script } : undefined;
  } catch {
    return undefined;
  }
}

/** The context-hound package that contains `script`, following links. */
function packageOfScript(script: string): { version: string; script: string } | undefined {
  let dir: string;
  try { dir = path.dirname(fs.realpathSync(script)); } catch { return undefined; }
  for (;;) {
    const found = readHoundPackage(dir);
    if (found) { return found; }
    const parent = path.dirname(dir);
    if (parent === dir) { return undefined; }
    dir = parent;
  }
}

/** How to start `file` without a shell, or undefined for a batch file we cannot read. */
function launchFile(file: string, root: string): (Launch & { version?: string }) | undefined {
  let script: string | undefined = /\.[cm]?js$/i.test(file) ? file : undefined;
  if (/\.(cmd|bat)$/i.test(file)) {
    script = scriptOfCmdShim(file);
    if (!script) { return undefined; }
  }
  const pkg = packageOfScript(script ?? file);
  if (script || pkg) {
    return { ...nodeLaunch(script ?? pkg!.script, root), version: pkg?.version };
  }
  return { command: file, args: [] };
}

async function askVersion(launch: Launch, cwd: string): Promise<string | undefined> {
  try {
    const { code, stdout } = await run(launch, ['--version'], { cwd, timeoutMs: VERSION_TIMEOUT_MS });
    return code === 0 ? /^v?(\d+\.\d+\.\d+\S*)\s*$/.exec(stdout.trim())?.[1] : undefined;
  } catch {
    return undefined;
  }
}

// ─── Discovery ───────────────────────────────────────────────────────────────

/**
 * Priority: the executablePath setting → the project's node_modules → PATH → npx.
 * `safeDir` is a directory outside the workspace to run unknown programs from.
 */
export async function resolveHound(root: string, override: string, safeDir: string): Promise<Hound> {
  const setting = override.trim().replace(/^"(.*)"$/, '$1');
  if (setting !== '') {
    return resolveSetting(setting, root, safeDir);
  }

  const local = readHoundPackage(path.join(root, 'node_modules', 'context-hound'));
  if (local) {
    return { ...nodeLaunch(local.script, root), version: local.version, source: 'local' };
  }

  const globalFile = findOnPath('hound', root);
  const globalLaunch = globalFile ? launchFile(globalFile, root) : undefined;
  if (globalLaunch) {
    // Other tools are called "hound" too: use this one only if it answers with a version.
    const version = globalLaunch.version ?? await askVersion(globalLaunch, safeDir);
    if (version) { return { ...globalLaunch, version, source: 'global' }; }
  }

  return resolveNpx(root);
}

async function resolveSetting(setting: string, root: string, safeDir: string): Promise<Hound> {
  const isName = !/[\\/]/.test(setting);
  let file = isName ? findOnPath(setting, root) : path.resolve(root, setting);
  // npm puts "hound" (a Unix script) and "hound.cmd" side by side.
  if (file && isWindows && path.extname(file) === '' && isFile(`${file}.cmd`)) { file += '.cmd'; }
  if (!file || !isFile(file)) {
    throw new Error(`contexthound.executablePath: "${setting}" was not found. Use the path of the hound program only, without arguments.`);
  }
  const launch = launchFile(file, root);
  if (!launch) {
    throw new Error(`contexthound.executablePath: cannot tell what "${setting}" runs. Point it to dist/cli.js in the context-hound package instead.`);
  }
  return { ...launch, version: launch.version ?? await askVersion(launch, safeDir), source: 'setting' };
}

function resolveNpx(root: string): Hound {
  const npx = findOnPath('npx', root);
  const args = ['--yes', NPX_PACKAGE];
  if (npx && !/\.cmd$/i.test(npx)) {
    return { command: npx, args, source: 'npx' };
  }
  if (npx) {
    const dir = path.dirname(npx);
    const script = [
      path.join(dir, 'node_modules', 'npm', 'bin', 'npx-cli.js'),
      scriptOfCmdShim(npx),
    ].find(s => s !== undefined && isFile(s));
    const node = findOnPath('node', root);
    if (script && node && /\.exe$/i.test(node)) {
      return { command: node, args: [script, ...args], source: 'npx' };
    }
  }
  throw new Error('hound was not found, and neither was npx. Install Node.js, or run "npm install --global context-hound".');
}

// ─── Running ─────────────────────────────────────────────────────────────────

export interface RunOptions {
  cwd: string;
  timeoutMs: number;
  signal?: AbortSignal;
  onStderr?: (text: string) => void;
}

export class HoundTimeoutError extends Error {}
export class HoundCancelledError extends Error {}

/**
 * Stop a process and everything it started. npx runs hound as a grandchild, so
 * stopping only the direct child would leave the scan running.
 */
function killTree(child: ChildProcess): void {
  if (child.pid === undefined) { return; }
  if (isWindows) {
    const taskkill = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
    spawn(taskkill, ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
      .on('error', () => child.kill());
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
  }
}

export function run(
  launch: Launch,
  args: string[],
  options: RunOptions,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new HoundCancelledError('Scan cancelled'));
      return;
    }

    const child = spawn(launch.command, [...launch.args, ...args], {
      cwd: options.cwd,
      env: { ...process.env, ...launch.env },
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
      // Its own process group, so killTree can stop all of it.
      detached: !isWindows,
    });

    let stdout = '';
    let stderr = '';
    let stopped: Error | undefined;
    let giveUp: ReturnType<typeof setTimeout> | undefined;

    const finish = (): void => {
      clearTimeout(timer);
      clearTimeout(giveUp);
      options.signal?.removeEventListener('abort', onAbort);
    };
    const stop = (reason: Error): void => {
      if (stopped) { return; }
      stopped = reason;
      killTree(child);
      // Normally 'close' follows at once. Never wait for it for long.
      giveUp = setTimeout(() => { finish(); reject(reason); }, 5_000);
    };
    const onAbort = (): void => stop(new HoundCancelledError('Scan cancelled'));
    const timer = setTimeout(
      () => stop(new HoundTimeoutError(`hound took longer than ${options.timeoutMs / 1000} s and was stopped.`)),
      options.timeoutMs,
    );
    options.signal?.addEventListener('abort', onAbort);

    child.stdout.setEncoding('utf8').on('data', (d: string) => { stdout = (stdout + d).slice(-10_000); });
    child.stderr.setEncoding('utf8').on('data', (d: string) => {
      stderr = (stderr + d).slice(-10_000);
      options.onStderr?.(d);
    });
    child.on('error', err => { finish(); reject(new Error(`Failed to start hound: ${err.message}`)); });
    child.on('close', code => {
      finish();
      if (stopped) { reject(stopped); } else { resolve({ code, stdout, stderr }); }
    });
  });
}
