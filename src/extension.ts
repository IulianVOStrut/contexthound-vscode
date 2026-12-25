import * as vscode from 'vscode';
import { runScan, ExtensionConfig, ScanResult } from './scanner';
import { Hound, HoundCancelledError, MIN_SAFE_VERSION, isOlder, upgradeCommand } from './hound';
import { applyFindings } from './diagnostics';
import { HoundHoverProvider } from './hover';
import { HoundStatusBar } from './statusBar';
import { HoundCodeActionProvider } from './codeActions';

// ─── Globals (set during activation, consumed during deactivation) ────────────

let collection: vscode.DiagnosticCollection;
let statusBar: HoundStatusBar;
let outputChannel: vscode.OutputChannel;
let debounceTimer: ReturnType<typeof setTimeout> | undefined;
let running: AbortController | undefined;
let scanAgain = false;
let warnedAboutVersion = false;

// ─── Helpers ─────────────────────────────────────────────────────────────────

function getConfig(): ExtensionConfig {
  const cfg = vscode.workspace.getConfiguration('contexthound');
  return {
    scanOnSave:     cfg.get<boolean>('scanOnSave', true),
    threshold:      cfg.get<number>('threshold', 60),
    failOn:         cfg.get<string>('failOn', ''),
    minConfidence:  cfg.get<string>('minConfidence', 'low'),
    executablePath: cfg.get<string>('executablePath', ''),
    configPath:     cfg.get<string>('configPath', ''),
  };
}

function getWorkspaceRoot(): string | undefined {
  const folders = vscode.workspace.workspaceFolders;
  return folders && folders.length > 0 ? folders[0].uri.fsPath : undefined;
}

/** Tell the user once per window that their hound is out of date. */
function warnIfOld(hound: Hound): void {
  if (warnedAboutVersion || !hound.version || !isOlder(hound.version, MIN_SAFE_VERSION)) { return; }
  warnedAboutVersion = true;

  const command = upgradeCommand(hound.source);
  const where = { local: 'in this project', global: 'on this computer', setting: 'set in contexthound.executablePath', npx: '' }[hound.source];
  outputChannel.appendLine(`  hound ${hound.version} ${where} is older than ${MIN_SAFE_VERSION}. Upgrade: ${command}`);
  void vscode.window.showWarningMessage(
    `ContextHound: the hound ${where} is version ${hound.version}. A crafted file can stall versions before ${MIN_SAFE_VERSION}. Upgrade with: ${command}`,
    'Copy Command',
  ).then(choice => {
    if (choice === 'Copy Command') { void vscode.env.clipboard.writeText(command); }
  });
}

/**
 * Scan the workspace. Only one scan runs at a time: a request made during a
 * scan starts one more when it ends. Returns the result of the last scan.
 */
async function performScan(): Promise<ScanResult | undefined> {
  if (running) {
    scanAgain = true;
    return undefined;
  }
  let result: ScanResult | undefined;
  try {
    do {
      scanAgain = false;
      running = new AbortController();
      result = await scanOnce(running.signal);
    } while (scanAgain);
  } finally {
    running = undefined;
  }
  return result;
}

/** Run a full workspace scan and push results to diagnostics + status bar. */
async function scanOnce(signal: AbortSignal): Promise<ScanResult | undefined> {
  const root = getWorkspaceRoot();
  if (!root) {
    return undefined; // No workspace open — nothing to scan.
  }

  const config = getConfig();
  statusBar.setScanningState();

  try {
    outputChannel.appendLine(`[${new Date().toISOString()}] Scanning ${root} …`);
    const result = await runScan(root, config, {
      log: msg => outputChannel.appendLine(msg),
      onHound: warnIfOld,
      signal,
    });
    if (signal.aborted) { return undefined; }
    outputChannel.appendLine(`  → score ${result.repoScore}, ${result.allFindings.length} finding(s), passed=${result.passed}`);
    applyFindings(collection, result, root);
    statusBar.update(result);
    return result;
  } catch (err) {
    if (signal.aborted || err instanceof HoundCancelledError) { return undefined; }
    const message = err instanceof Error ? err.message : String(err);
    outputChannel.appendLine(`  → ERROR: ${message}`);
    statusBar.setErrorState(message);
    vscode.window.showWarningMessage(
      `ContextHound scan failed: ${message}`,
      'Open Output',
    ).then(choice => {
      if (choice === 'Open Output') { outputChannel.show(); }
    });
    return undefined;
  }
}

/**
 * Debounced wrapper around performScan().
 * Multiple rapid calls collapse into a single scan after `delayMs`.
 */
function triggerScan(delayMs: number): void {
  if (debounceTimer !== undefined) {
    clearTimeout(debounceTimer);
  }
  debounceTimer = setTimeout(() => {
    debounceTimer = undefined;
    void performScan();
  }, delayMs);
}

// ─── Activation ──────────────────────────────────────────────────────────────

export function activate(context: vscode.ExtensionContext): void {
  // 1. Output channel for diagnostics (visible in View → Output → ContextHound).
  outputChannel = vscode.window.createOutputChannel('ContextHound');
  context.subscriptions.push(outputChannel);

  // 2. Diagnostic collection — one per extension, cleared on each scan.
  collection = vscode.languages.createDiagnosticCollection('ContextHound');
  context.subscriptions.push(collection);

  // 3. Status bar item.
  statusBar = new HoundStatusBar();
  context.subscriptions.push({ dispose: () => statusBar.dispose() });

  // 4. Hover provider — registered for all file types (ContextHound is language-agnostic).
  const hoverProvider = vscode.languages.registerHoverProvider(
    { scheme: 'file' },
    new HoundHoverProvider(collection),
  );
  context.subscriptions.push(hoverProvider);

  // 4b. Code action provider — quick-fixes on ContextHound diagnostics.
  const codeActionProvider = vscode.languages.registerCodeActionsProvider(
    { scheme: 'file' },
    new HoundCodeActionProvider(collection),
    { providedCodeActionKinds: HoundCodeActionProvider.providedCodeActionKinds },
  );
  context.subscriptions.push(codeActionProvider);

  // 5. Commands.
  context.subscriptions.push(
    vscode.commands.registerCommand('contexthound.scan', () => performScan()),
    vscode.commands.registerCommand('contexthound.copyRemediation', (remediation: string, ruleId: string) => {
      void vscode.env.clipboard.writeText(remediation).then(() => {
        void vscode.window.showInformationMessage(`[${ruleId}] remediation copied to clipboard.`);
      });
    }),
    vscode.commands.registerCommand('contexthound.clear', () => {
      if (debounceTimer !== undefined) {
        clearTimeout(debounceTimer);
        debounceTimer = undefined;
      }
      scanAgain = false;
      running?.abort();
      collection.clear();
      statusBar.update({ repoScore: 0, scoreLabel: 'low', passed: true, allFindings: [], files: [], threshold: 60, fileThresholdBreached: false });
    }),
  );

  // 6. Scan on save (if enabled).
  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument(() => {
      if (getConfig().scanOnSave) {
        triggerScan(500);
      }
    }),
  );

  // 7. Re-scan when workspace folders change.
  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      triggerScan(1000);
    }),
  );

  // 8. Initial scan on activation (debounced to let VS Code finish opening).
  triggerScan(1000);
}

// ─── Deactivation ────────────────────────────────────────────────────────────

export function deactivate(): void {
  if (debounceTimer !== undefined) {
    clearTimeout(debounceTimer);
    debounceTimer = undefined;
  }
  running?.abort();
  // collection and statusBar are disposed via context.subscriptions.
}
