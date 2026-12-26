# Repository Guidelines

## Project structure

- Start at `src/extension.ts`. Command declarations live in `package.json`, with registration and implementations in `src/commands/`.
- `src/app/` coordinates checkbox events, refreshes, editor focus, and the status UI. `src/tree/FileTreeProvider.ts` manages the file tree and its caches.
- `src/selection/` updates and resolves selections. `src/services/` handles file traversal, ignore rules, and token counting. Shared helpers live in `src/utils/` and limits in `src/constants.ts`.
- Icons live in `resources/`. TypeScript generates JavaScript and source maps in `out/`. Edit the sources under `src/`.

## Development commands

Use Node.js 26 LTS to match CI. CI reads the version from [`.nvmrc`](./.nvmrc). Run `npm ci` from the repository root to install locked dependencies.

| Command | Purpose |
| --- | --- |
| `npm run watch` | Compile incrementally during development. |
| `npm run compile` | Build once using `tsconfig.json`. |
| `npm run lint` | Run ESLint over `src/`. |
| `npm run test:unit` | Clean compiled tests, compile, and run standalone Mocha. |
| `npm run test:integration` | Clean compiled tests, compile, and run the VS Code extension host tests. |
| `npm test` | Lint, clean `out/test/`, compile, run unit tests, then run integration tests. |

To debug, select **Run Extension** in VS Code and press `F5`. The default build task runs the watcher. Use a trusted workspace in the Extension Development Host. The extension is disabled in Restricted Mode.

## Coding style

- Use strict TypeScript targeting ES2022 with Node16 modules. Match the surrounding indentation and prefer tabs in new files.
- Use camelCase for functions and variables, PascalCase for classes and types, and descriptive file names such as `selectionLogic.ts` and `FileTreeProvider.ts`.
- [ESLint](./eslint.config.mjs) warns on import names outside camelCase or PascalCase, missing braces or semicolons, loose equality, and thrown literals. Fix or explain warnings before submitting a PR.

## Testing

Add deterministic tests for new behavior and regressions. Use Mocha's `suite` and `test` functions. Place test files in one of the two directories below. Neither runner discovers tests directly under `src/test/`.

| Test kind | Source pattern | Compiled discovery pattern |
| --- | --- | --- |
| Unit tests with [Mocha](./.mocharc.json) | `src/test/suite/**/*.test.ts` | `out/test/suite/**/*.test.js` |
| Extension host tests with [@vscode/test-cli](./.vscode-test.mjs) | `src/test/integration/**/*.test.ts` | `out/test/integration/**/*.test.js` |

- Reuse [src/test/mocks.ts](./src/test/mocks.ts) for VS Code and file system fixtures. Use `proxyquire` to stub module imports and Sinon for spies, fakes, and timers. Restore stubs and remove temporary files after tests.
- Run `npm test` before submitting changes. On headless Linux, use `xvfb-run -a npm test`. For unchanged compiled output, `npm run test:unit:run` and `npm run test:integration:run` rerun a suite without rebuilding.
- For selection changes, cover saved selections across reloads, parent and child toggles, and workspace folder changes. Test single roots, separate roots, and nested roots. Selecting an outer root must preserve inner selections and exclude the inner subtree from its traversal.
- For traversal and copy changes, check each root's ignore rules, unreadable ignore files, binary and oversized placeholders, and the shared file limit. Verify that exceeding the XML size limit leaves the clipboard unchanged.
- Avoid logging file contents. Use synthetic fixtures and redact private paths from shared logs and screenshots.

## Commits, pull requests, and releases

- Write concise, imperative commit subjects. Include the rationale in the body and issue references when relevant. Conventional Commit prefixes are welcome.
- Describe the change, link related issues, and list validation steps. Include screenshots or GIFs for tree or status bar changes. Update tests and the README for user-visible behavior.
- Follow [RELEASE.md](./RELEASE.md) for releases. Pushing a version tag or manually dispatching the [publishing workflow](./.github/workflows/publish-vscode-extension.yml) starts publication to the VS Code Marketplace and Open VSX.
