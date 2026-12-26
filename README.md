# Context Craft

![VS Code](https://img.shields.io/badge/VS%20Code-%5E1.96.2-blue?logo=visualstudiocode&logoColor=white)
![Version](https://img.shields.io/badge/version-1.4.3-6b5b95)
![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)

Select files in a VS Code tree, estimate their token count, and copy their saved contents as XML for an LLM prompt.

## Table of contents

1. [Highlights](#highlights)
2. [Quick start](#quick-start)
3. [Working with the Context Craft view](#working-with-the-context-craft-view)
4. [Commands](#commands)
5. [Status & safety feedback](#status--safety-feedback)
6. [Selection rules & XML payload](#selection-rules--xml-payload)
7. [Requirements & compatibility](#requirements--compatibility)
8. [Installation](#installation)
9. [Development workflow](#development-workflow)
10. [Testing](#testing)
11. [Project layout](#project-layout)
12. [Release checklist](#release-checklist)
13. [Troubleshooting](#troubleshooting)
14. [Contributing](#contributing)
15. [License](#license)

## Highlights

- Start with **Select Git Changes** or **Select Open Editors**, then refine your selection with checkboxes.
- Keep selections across reloads, including in workspaces with multiple folders.
- See estimated content tokens and file counts in the tree header and status bar.
- Copy XML with relative file paths and CDATA blocks. Context Craft applies workspace ignore rules and uses placeholders for binary and oversized files.

## Quick start

1. [Install Context Craft](#installation) and open a trusted workspace.
2. Choose **Context Craft** in the Activity Bar.
3. Check the files or folders you want to share. Save any edits you want included.
4. Choose **Copy Selected** in the view title or run **Context Craft: Copy Selected** from the Command Palette.
5. Review the XML before sharing it with an LLM. Check for secrets, private data, and absolute workspace paths.

**Privacy.** Context Craft writes to the VS Code clipboard and does not upload the selection. Clipboard history, sync services, and other applications may retain or transfer copied data.

## Working with the Context Craft view

A single-folder workspace shows its contents directly. A multi-root workspace shows each workspace folder at the top level. If one root sits inside another, it appears only at the top level. Select it separately to include its files.

Checking a folder covers its descendants within that root. Unchecking a child keeps its siblings selected. Expanding or collapsing a folder only changes what you see. Selections persist in VS Code workspace state under `contextCraft.selectedPaths`.

After the initial scan, saving a selected file updates its contribution to the token total. Changes outside the selection can update the tree without restarting the count. Changes to the selection, its directory structure, or a selected workspace’s top-level `.gitignore` trigger a rescan. Use **Refresh** to reload directory listings and recalculate the totals after a large change.

## Commands

### View title commands

These actions are also available in the Command Palette under **Context Craft**. Both selection shortcuts replace the current selection only when they find eligible paths. Ignore rules apply when counting and copying, so a checked path can be absent from the XML.

| Action | Command ID | What it does |
| --- | --- | --- |
| Select Git Changes | `contextCraft.selectGitChanges` | Selects staged, unstaged, untracked, and merge changes reported by VS Code Git across workspace repositories. Skips missing files and paths outside the workspace. |
| Select Open Editors | `contextCraft.selectOpenEditors` | Selects files in text, notebook, and custom editor tabs across all groups. Reports how many paths were outside the workspace. |
| Unselect All | `contextCraft.unselectAll` | Clears the current and saved selection. |
| Copy Selected | `contextCraft.copySelected` | Copies the saved files as XML and reports the file count and any available token estimate. |
| Refresh | `contextCraft.refresh` | Clears cached file listings and refreshes the tree and counts. |

### Item context menu commands

Right-click a file or folder in the tree. Rename and Delete protect workspace roots and folders containing them.

| Action | Command ID | What it does |
| --- | --- | --- |
| Open | `contextCraft.openFile` | Opens a file in the current editor group. |
| Open to the Side | `contextCraft.openToSide` | Opens a file in an adjacent editor group. |
| Reveal in File Explorer | `contextCraft.revealInOS` | Shows the item in the system file manager. |
| Open in Integrated Terminal | `contextCraft.openInTerminal` | Opens a terminal in the chosen folder. |
| Copy Path | `contextCraft.copyPath` | Copies the absolute path. |
| Copy Relative Path | `contextCraft.copyRelativePath` | Copies the path relative to its workspace root. The root itself is `.`. |
| Rename | `contextCraft.renameFile` | Prompts for a new name. |
| Delete | `contextCraft.deleteFile` | Asks for confirmation before moving the item to Trash. |

## Status & safety feedback

The status bar and tree header show `Calculating…` during a scan, then a summary such as `3 files | 820 tokens`. A new refresh cancels the previous scan. Tokenization runs in a background worker. The extension caches estimates for up to 10,000 files and checks modification times and sizes before reusing them. The file count includes placeholder entries. If a file cannot be read or its tokenizer job exceeds five seconds, the status shows “token estimate unavailable”. Use **Refresh** to retry.

**Token estimates cover saved text only.** Context Craft counts each file with `cl100k_base` and sums the results. XML markup, paths, CDATA escaping, and other prompt text add overhead. Models using a different encoding, such as GPT-4o with `o200k_base`, can also produce different counts.

## Selection rules & XML payload

**Copy Selected** reads files from disk and writes the XML without waiting for the background count. If every included text file has a matching cached estimate, the notification includes the total. Otherwise it reports “token estimate unavailable”. You can still paste the XML and check the status bar when counting finishes. Unsaved editor changes are excluded. Selecting Git changes copies the current saved files, including any saved edits made after staging.

- **Ignore rules.** Each workspace root uses its own top-level `.gitignore`. Additional `.gitignore` files in ordinary subdirectories do not apply. If a root's ignore file exists but cannot be read, Context Craft warns and skips that root.
- **Default exclusions.** Git metadata (`.git`) is always excluded. The root rules can re-include `node_modules/`, `out/`, and `dist/`, which are skipped by default.
- **Symbolic links.** Folder traversal skips directory symlinks. File symlinks can include content from their targets, including targets outside the workspace.
- **File contents.** Files over 200,000 bytes get a `truncated="true"` placeholder with no content. For smaller files and files exactly at the limit, a NUL byte in the first 512 bytes marks the file as binary. Binary entries also omit all content.
- **File count.** Traversal stops at 10,000 files across all roots. The copy notification reports when the file limit is reached.
- **Clipboard size.** The XML limit is 50,000,000 UTF-16 code units, including markup and escaping. Exceeding it triggers a warning and leaves the clipboard unchanged.

Each file's `name` is its basename and `path` is relative to its workspace root.

```xml
<code_files>
  <file name="logo.bin" path="assets/logo.bin" binary="true"/>
  <file name="big.log" path="logs/big.log" truncated="true"/>
  <file name="index.ts" path="src/index.ts"><![CDATA[export const answer = 42;]]></file>
</code_files>
```

In multi-root workspaces, each group of files appears inside a `<workspace name="MyRepo" path="/abs/path">…</workspace>` element. The workspace path is absolute.

## Requirements & compatibility

- VS Code **1.96.2** or newer and a trusted workspace.
- **Select Git Changes** requires the built-in `vscode.git` extension and the `git.enabled` setting.

## Installation

### From the VS Code Marketplace

Open Extensions (`⇧⌘X` / `Ctrl+Shift+X`), search for **Context Craft** by **airizom**, and choose **Install**.

Alternatively, open Quick Open (`⌘P` / `Ctrl+P`), enter `ext install airizom.context-craft`, and press Enter.

### From source

1. Clone the repository and open it in VS Code. Use Node.js 26 LTS to match CI. If you use nvm, run `nvm install` from the repository root to install and select the version in [`.nvmrc`](./.nvmrc).
2. Run `npm ci` from the repository root.
3. Press `F5` with **Run Extension** selected. The default build task starts the TypeScript watcher and VS Code opens an Extension Development Host.

## Development workflow

- `npm run watch` recompiles TypeScript as you edit.
- `npm run compile` builds once into `out/`.
- `npm run lint` runs ESLint on `src/`. The configured style rules report warnings. TypeScript checks types in strict mode.

## Testing

Run `npm test` to lint, clean `out/test/`, compile, run unit tests, and finally run integration tests in VS Code. On headless Linux, use `xvfb-run -a npm test` as CI does.

| Command | Test sources | Runner |
| --- | --- | --- |
| `npm run test:unit` | `src/test/suite/**/*.test.ts` | Standalone Mocha with [.mocharc.json](./.mocharc.json) |
| `npm run test:integration` | `src/test/integration/**/*.test.ts` | VS Code extension host via [.vscode-test.mjs](./.vscode-test.mjs) |

Both commands rebuild first. Files placed directly in `src/test/` are outside both discovery patterns. See [AGENTS.md](./AGENTS.md) for test helpers and regression checks.

## Project layout

```text
context-craft/
├── src/
│   ├── extension.ts     # Extension activation
│   ├── constants.ts     # Limits and workspace state key
│   ├── app/             # Checkbox events, refresh, focus, and status UI
│   ├── commands/        # Command registration and implementations
│   ├── selection/       # Selection updates and file resolution
│   ├── services/        # File traversal, ignore rules, and token counting
│   ├── tree/            # FileTreeProvider
│   ├── utils/           # Shared helpers
│   └── test/            # Unit and integration suites, shared mocks
├── resources/           # Extension and Activity Bar icons
├── out/                 # Generated JavaScript and source maps
├── AGENTS.md            # Contributor guidelines
├── CHANGELOG.md         # Release notes
├── RELEASE.md           # Release instructions
└── LICENSE.md           # MIT license
```

## Release checklist

Follow the [release playbook](./RELEASE.md) to update version metadata, run checks, and create a release. **Pushing a matching version tag such as `v1.4.0` starts publication** to the VS Code Marketplace and Open VSX. The [publishing workflow](./.github/workflows/publish-vscode-extension.yml) tests and packages the extension before publishing.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| No workspace | Open a trusted folder or multi-root workspace. |
| Git changes unavailable | Enable the built-in Git extension and `git.enabled`, then open a repository. |
| A file is missing | Check its root's ignore rules, default exclusions, directory symlinks, and the file limit. Select nested workspace roots separately. |
| A file has no content | Check its XML entry for `binary`, `truncated`, or `error`. Save edits before copying again. |
| Calculating… persists | Let the scan finish or select fewer files. Repeated refreshes restart the scan. |

## Contributing

Include reproduction steps and relevant `[ContextCraft]` logs with issue reports. Redact private paths and sensitive data from logs and screenshots. Follow the [repository guidelines](./AGENTS.md) and add tests for changes in behavior.

## License

Context Craft is released under the [MIT License](./LICENSE.md).
