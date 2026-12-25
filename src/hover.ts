import * as vscode from 'vscode';
import { HoundDiagnostic } from './diagnostics';

/**
 * Shows the remediation and the OWASP and CWE references of every ContextHound
 * finding under the cursor.
 */
export class HoundHoverProvider implements vscode.HoverProvider {
  constructor(private readonly collection: vscode.DiagnosticCollection) {}

  provideHover(
    doc: vscode.TextDocument,
    pos: vscode.Position,
  ): vscode.Hover | null {
    const diags = (this.collection.get(doc.uri) ?? [])
      .filter(d => d.range.contains(pos)) as readonly HoundDiagnostic[];
    const parts = diags.filter(d => d.remediation).map(remediationMarkdown);
    return parts.length > 0 ? new vscode.Hover(parts, diags[0].range) : null;
  }
}

function remediationMarkdown(diag: HoundDiagnostic): vscode.MarkdownString {
  // Rules can come from a project's own plugins, so their text is added as plain
  // text and the markdown is not trusted to run commands.
  const ruleId = typeof diag.code === 'object' ? String(diag.code.value) : '';
  const md = new vscode.MarkdownString();
  md.appendMarkdown('**ContextHound remediation** · ').appendText(ruleId);
  md.appendMarkdown('\n\n').appendText(diag.remediation ?? '');

  const references = [
    ...(diag.owasp ?? []).filter(id => /^[A-Z]+\d+$/.test(id)).map(id => `OWASP ${id}`),
    ...(diag.cwe ?? []).filter(id => /^CWE-\d+$/.test(id))
      .map(id => `[${id}](https://cwe.mitre.org/data/definitions/${id.slice(4)}.html)`),
  ];
  if (references.length > 0) {
    md.appendMarkdown(`\n\n${references.join(' · ')}`);
  }
  return md;
}
