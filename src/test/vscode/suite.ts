import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';

/** Called by VS Code. */
export async function run(): Promise<void> {
  const root = vscode.workspace.workspaceFolders![0].uri;
  assert.ok(root.fsPath.includes(' '), 'the test folder has a space in its path');
  const file = vscode.Uri.joinPath(root, 'chat.prompt');
  const findings = (): vscode.Diagnostic[] => vscode.languages.getDiagnostics(file).filter(d => d.source === 'ContextHound');
  const until = async (what: string, done: () => boolean): Promise<void> => {
    for (let i = 0; i < 300; i++) {
      if (done()) { return; }
      await new Promise(r => setTimeout(r, 100));
    }
    assert.fail(`timed out: ${what}`);
  };
  const ids = (): string => findings().map(d => (d.code as { value: string }).value).sort().join();

  // The scan that runs by itself when a folder is opened.
  await until('findings after opening the folder', () => ids() === 'EXF-001,JBK-001');
  assert.equal(fs.existsSync(path.join(root.fsPath, 'evil-ran')), false, 'the workspace setting chose the program');

  const editor = await vscode.window.showTextDocument(file);
  const hovers = await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', file, new vscode.Position(0, 3));
  const text = hovers.flatMap(h => h.contents).map(c => (typeof c === 'string' ? c : c.value)).join('\n');
  assert.match(text, /OWASP LLM01/);
  assert.match(text, /https:\/\/cwe\.mitre\.org\/data\/definitions\/1427\.html/);
  assert.match(text, /OWASP LLM02/, 'both findings on the line are shown');

  await vscode.commands.executeCommand('contexthound.clear');
  assert.equal(findings().length, 0);
  await vscode.commands.executeCommand('contexthound.scan');
  assert.equal(ids(), 'EXF-001,JBK-001');

  await editor.edit(e => e.replace(new vscode.Range(0, 0, 1, 0), 'Hello there\n'));
  await editor.document.save();
  await until('scan on save', () => findings().length === 0);
}
