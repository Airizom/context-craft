# Context Craft release playbook

**Pushing a version tag or manually starting the [publishing workflow](./.github/workflows/publish-vscode-extension.yml) publishes to both the VS Code Marketplace and Open VSX.** Use `npm test` for local validation. The workflow uses the repository secrets `VSCE_PAT` and `OVSX_PAT`.

## 1. Prepare the release

Start from a clean, up-to-date `master` branch with push access to `origin`. Check GitHub CLI access with `gh auth status`. Replace `X.Y.Z` below with the release version.

1. Run `npm version X.Y.Z --no-git-tag-version` to update `package.json` and the root version entries in `package-lock.json`.
2. Update the version badge in [README.md](./README.md). Check that the documented VS Code minimum matches `engines.vscode`.
3. Move the relevant [changelog](./CHANGELOG.md) entries into a dated section below `[Unreleased]`. Use the release date in YYYY-MM-DD format.
4. Install dependencies and run the full suite with Node.js 26 LTS.

```bash
npm ci
npm test
git diff --check
git diff
```

If the VS Code download times out after compilation, rerun `npm run test:integration:run`.

## 2. Commit and tag

Review the staged changes before committing. The workflow checks that the tag equals `v` followed by the version in `package.json`.

```bash
git add package.json package-lock.json README.md CHANGELOG.md
git diff --cached
git commit -m "chore(release): X.Y.Z"
git tag -a vX.Y.Z -m "Release X.Y.Z"
git push origin master
git push origin vX.Y.Z
```

## 3. Verify publication

Find the tag's **Publish VS Code Extension** run in GitHub Actions. Confirm that the build and both publishing jobs succeeded. If only one registry failed, check which version is live on each registry before rerunning failed jobs.

Download the same VSIX that the workflow published. Replace `RUN_ID` with the Actions run ID and use an empty output directory.

```bash
gh run download RUN_ID --name context-craft-vsix --dir dist/release-X.Y.Z
```

## 4. Create the GitHub release

Prepare notes with the changelog highlights, validation results, and links to the [Marketplace](https://marketplace.visualstudio.com/items?itemName=airizom.context-craft) and [Open VSX](https://open-vsx.org/extension/airizom/context-craft). Attach the downloaded VSIX.

```bash
gh release create vX.Y.Z dist/release-X.Y.Z/context-craft-X.Y.Z.vsix \
  --verify-tag --title "Context Craft X.Y.Z" --notes-file /path/to/notes.md
```
