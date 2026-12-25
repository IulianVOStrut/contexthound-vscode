import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Hound, isOlder, resolveHound, run } from './hound';

// ─── Types ───────────────────────────────────────────────────────────────────

export type Severity = 'critical' | 'high' | 'medium' | 'low';
export type Confidence = 'high' | 'medium' | 'low';

export interface Finding {
  id: string;
  title: string;
  severity: Severity;
  confidence: Confidence;
  file: string;
  lineStart: number;
  lineEnd: number;
  remediation: string;
  category?: string;
  description?: string;
  /** e.g. "LLM01". Missing in reports from older hound versions. */
  owasp?: string[];
  /** e.g. "CWE-1427". Missing in reports from older hound versions. */
  cwe?: string[];
}

export interface ScanResult {
  repoScore: number;
  scoreLabel: string;
  passed: boolean;
  allFindings: Finding[];
  files: { file: string; findings: Finding[]; fileScore: number }[];
  threshold: number;
  fileThresholdBreached: boolean;
}

export interface ExtensionConfig {
  scanOnSave: boolean;
  threshold: number;
  failOn: string;
  minConfidence: string;
  executablePath: string;
  configPath: string;
}

export interface ScanOptions {
  log?: (msg: string) => void;
  /** Called with the hound that was picked, before it runs. */
  onHound?: (hound: Hound) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
}

const SCAN_TIMEOUT_MS = 60_000;

/** hound versions from here on certainly know --min-confidence. */
const MIN_CONFIDENCE_FLAG_SINCE = '1.8.0';

// ─── Execution ───────────────────────────────────────────────────────────────

export function scanArgs(root: string, outBase: string, config: ExtensionConfig, version?: string): string[] {
  const args = [
    'scan',
    '--dir', root,
    '--format', 'json',
    '--out', outBase,
    '--threshold', String(config.threshold),
    '--no-cache',   // always scan fresh in the IDE
  ];
  if (config.failOn) {
    args.push('--fail-on', config.failOn);
  }
  if (config.configPath) {
    args.push('--config', path.resolve(root, config.configPath));
  }
  if (config.minConfidence && !(version && isOlder(version, MIN_CONFIDENCE_FLAG_SINCE))) {
    args.push('--min-confidence', config.minConfidence);
  }
  return args;
}

export async function runScan(
  root: string,
  config: ExtensionConfig,
  options: ScanOptions = {},
): Promise<ScanResult> {
  const { log } = options;

  // hound writes JSON to a file, not stdout. The directory is private to this
  // user and new for every scan.
  const workDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'contexthound-'));
  try {
    const hound = await resolveHound(root, config.executablePath, workDir);
    log?.(`  using hound ${hound.version ?? '(version unknown)'} from ${hound.source}: ${[hound.command, ...hound.args].join(' ')}`);
    if (hound.source === 'npx') {
      log?.('  (first run may take ~10 s to download context-hound via npx)');
    }
    options.onHound?.(hound);

    const outBase = path.join(workDir, 'result');
    const { code, stderr } = await run(hound, scanArgs(root, outBase, config, hound.version), {
      // npx reads .npmrc and node_modules from its directory: keep it out of the workspace.
      cwd: hound.source === 'npx' ? workDir : root,
      timeoutMs: options.timeoutMs ?? SCAN_TIMEOUT_MS,
      signal: options.signal,
      onStderr: text => log?.(`  stderr: ${text.trimEnd()}`),
    });

    // Exit codes:
    //   0 = passed           → JSON written
    //   1 = error/bad args   → no JSON
    //   2 = threshold breach → JSON written (passed: false)
    //   3 = failOn violation → JSON written (passed: false)
    const detail = stderr.trim().slice(0, 400) || '(no error output)';
    if (code !== 0 && code !== 2 && code !== 3) {
      throw new Error(`hound exited with code ${code}.\n${detail}`);
    }
    try {
      return JSON.parse(await fs.promises.readFile(`${outBase}.json`, 'utf8')) as ScanResult;
    } catch {
      throw new Error(`hound ran (exit code ${code}) but its report is missing or unreadable.\n${detail}`);
    }
  } finally {
    // maxRetries: on Windows a process that was just stopped can hold on to its files briefly.
    await fs.promises.rm(workDir, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
  }
}
