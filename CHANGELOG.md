# Changelog

## [2.3.4] - 2026-12-25

The version number now follows the ContextHound scanner.

### Security

- The extension only starts in workspaces you trust, because it runs the `hound`
  installed in the workspace.
- A project can no longer choose the program that runs:
  `contexthound.executablePath` in workspace settings is ignored. Set it in your
  user settings instead.
- `hound` is started without a shell, and is never picked up from the workspace
  folder itself or from relative `PATH` entries.
- Without an installed `hound`, `npx` now fetches `context-hound@^2.3.4`. It runs
  outside the workspace, so a project's `.npmrc` cannot redirect the download.
- One warning, with the upgrade command, when the installed `hound` is older than
  2.3.4. A crafted file can stall those versions.

### Fixed

- `hound` paths with spaces work.
- A scan that takes longer than 60 seconds is really stopped, together with the
  processes it started. Before, it could keep running in the background.
- Saving during a scan no longer starts a second scan next to it. One more scan
  runs when the first ends.
- "Clear Findings" stops a running scan, so its findings do not come back.
- The status bar tooltip no longer keeps an old error after a successful scan.
- `contexthound.minConfidence` uses the scanner's `--min-confidence` option.

### Added

- The hover shows every finding on the line, with OWASP and CWE references.

### Changed

- `contexthound.executablePath` takes only a path. Values with arguments, such as
  `npx context-hound`, no longer work; leave it blank to use `npx`.
- Removed `contexthound.excludeRules` from the README. The setting never existed;
  use `excludeRules` in `.contexthoundrc.json`.
