# ContextHound — VS Code Extension

Surfaces [ContextHound](https://github.com/IulianVOStrut/ContextHound) prompt-injection findings
as inline squiggles, hover remediations, and a status bar score — right as you write code.

---

## Features

- **Inline diagnostics** — critical/high findings appear as red errors, medium as warnings,
  low as information hints in the Problems panel and as squiggly underlines in the editor.
- **Hover remediations** — hover over any squiggle to read the full remediation guidance, with
  OWASP and CWE references.
- **Status bar score** — `$(shield) Hound: 23/100 ✓` (green) or `✗` (red) after every scan.
- **Scan on save** — re-scans automatically whenever you save a file (configurable).
- **Zero-config discovery** — uses your project's local `hound` install, falls back to global
  PATH, then falls back to `npx context-hound@^2.3.4` if nothing else is available.

---

## Requirements

- A [trusted workspace](https://code.visualstudio.com/docs/editor/workspace-trust). The extension runs
  the `hound` installed in your project, so it stays off in folders you have not trusted.
- Node.js 20.19 or later (needed by ContextHound 2.3.4).
- One of the following. **Use version 2.3.4 or later**: a crafted file can stall older versions, and
  the extension warns you when it finds one.

| Option | How |
|--------|-----|
| **Local install (recommended)** | `npm install --save-dev context-hound` in your project |
| **Global install** | `npm install -g context-hound` |
| **No install** | The extension will use `npx context-hound@^2.3.4` automatically (slower first run) |

---

## Extension Settings

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `contexthound.scanOnSave` | boolean | `true` | Re-scan on file save |
| `contexthound.threshold` | number | `60` | Score threshold 0-100 |
| `contexthound.failOn` | string | `""` | Fail if any finding is at or above this severity (`critical`, `high`, `medium`) |
| `contexthound.minConfidence` | string | `"low"` | Minimum confidence to surface (`low`, `medium`, `high`) |
| `contexthound.executablePath` | string | `""` | Path to the `hound` program, without arguments. Only your user settings count: a project cannot set this |
| `contexthound.configPath` | string | `""` | Path to `.contexthoundrc.json`, absolute or relative to the workspace folder |

To skip rules, list them in `.contexthoundrc.json` in your project:

```json
{ "excludeRules": ["INJ-001", "CMD-*"] }
```

---

## Commands

Open the Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`) and run:

- **ContextHound: Scan Workspace** — trigger an immediate full scan
- **ContextHound: Clear Findings** — clear all diagnostics and reset the status bar

---

## How It Works

```
File save / workspace open
        │
        ▼  (debounced 500 ms)
  hound scan --format json --dir <workspace>
        │
        ▼
  Findings → vscode.DiagnosticCollection
        │                    │
        ▼                    ▼
  Inline squiggles     Hover remediation
        │
        ▼
  Status bar: Hound: 42/100 ✓
```

---

## Local Development

```bash
git clone https://github.com/IulianVOStrut/contexthound-vscode
cd contexthound-vscode
npm install
npm test               # scanner and launch tests
npm run test:vscode    # runs the extension in a real VS Code
npm run package        # builds the .vsix
# Press F5 in VS Code to launch the Extension Development Host
```

---

## License

MIT © [IulianVOStrut](https://github.com/IulianVOStrut)
