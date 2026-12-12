import * as assert from "assert";
import * as path from "path";
import proxyquire = require("proxyquire");

const proxyquireNoCallThru = proxyquire.noCallThru();

interface FakeUri { scheme: string; authority: string; fsPath: string }

function fileUri(fsPath: string): FakeUri {
	return { scheme: "file", authority: "", fsPath };
}

const repoRoot = path.resolve("/repo");
const nestedRoot = path.join(repoRoot, "packages", "app");

function loadCommands(
	inputValue = "renamed",
	options: { checkedPaths?: string[]; updateSelectedPaths?: () => Promise<void> } = {}
) {
	const handlers = new Map<string, (uri: FakeUri) => Promise<void>>();
	const warnings: string[] = [];
	const errors: string[] = [];
	const fsCalls: string[] = [];
	const renameTargets: string[] = [];
	class WorkspaceEdit {
		renameFile(_from: FakeUri, to: FakeUri): void {
			fsCalls.push("renameFile");
			renameTargets.push(to.fsPath);
		}
	}
	const vscodeMock = {
		commands: {
			registerCommand: (id: string, cb: (uri: FakeUri) => Promise<void>) => {
				handlers.set(id, cb);
				return { dispose: () => {} };
			}
		},
		window: {
			showWarningMessage: async (message: string, options?: { modal?: boolean }) => {
				if (options?.modal) {
					return "Move to Trash";
				}
				warnings.push(message);
				return undefined;
			},
			showInputBox: async () => inputValue,
			showErrorMessage: (message: string) => { errors.push(message); }
		},
		workspace: {
			workspaceFolders: [{ uri: fileUri(repoRoot) }, { uri: fileUri(nestedRoot) }],
			fs: { delete: async () => { fsCalls.push("delete"); } },
			applyEdit: async () => { fsCalls.push("applyEdit"); return true; }
		},
		Uri: { file: (p: string) => fileUri(p) },
		WorkspaceEdit
	};
	const fileUtils = proxyquireNoCallThru("../../commands/fileUtils", { vscode: vscodeMock });
	const stubs = {
		vscode: vscodeMock,
		"./fileUtils": fileUtils,
		"./commandUtils": { updateSelectedPaths: options.updateSelectedPaths ?? (async () => {}) }
	};
	const { registerDeleteFileCommand } = proxyquireNoCallThru("../../commands/deleteFile", stubs) as typeof import("../../commands/deleteFile");
	const { registerRenameFileCommand } = proxyquireNoCallThru("../../commands/renameFile", stubs) as typeof import("../../commands/renameFile");
	const checkedPaths = new Set<string>(options.checkedPaths ?? []);
	const provider = { checkedPaths } as never;
	const refreshes = { count: 0 };
	const refresh = () => { refreshes.count++; };
	registerDeleteFileCommand({ subscriptions: [] } as never, provider, refresh);
	registerRenameFileCommand({ subscriptions: [] } as never, provider, refresh);
	return {
		checkedPaths,
		refreshes,
		del: handlers.get("contextCraft.deleteFile")!,
		rename: handlers.get("contextCraft.renameFile")!,
		warnings,
		errors,
		fsCalls,
		renameTargets
	};
}

suite("Rename input validation", () => {
	const source = fileUri(path.join(nestedRoot, "src", "notes.txt"));

	for (const input of ["archive/notes.txt", "../notes.txt", "..", ".", `archive${path.sep}notes.txt`]) {
		test(`rejects '${input}' before applying an edit`, async () => {
			const { rename, errors, fsCalls } = loadCommands(input);
			await rename(source);
			assert.deepStrictEqual(fsCalls, []);
			assert.strictEqual(errors.length, 1);
		});
	}

	test("renames an ordinary name within the original parent", async () => {
		const { rename, errors, fsCalls, renameTargets } = loadCommands("todo.txt");
		await rename(source);
		assert.deepStrictEqual(fsCalls, ["renameFile", "applyEdit"]);
		assert.deepStrictEqual(renameTargets, [path.join(nestedRoot, "src", "todo.txt")]);
		assert.deepStrictEqual(errors, []);
	});
});

suite("Rename/Delete workspace root guard", () => {
	test("blocks delete and rename of a folder containing a nested workspace root", async () => {
		const { del, rename, warnings, fsCalls } = loadCommands();
		const ancestor = fileUri(path.join(repoRoot, "packages"));
		await del(ancestor);
		await rename(ancestor);
		assert.deepStrictEqual(fsCalls, []);
		assert.strictEqual(warnings.length, 2);
	});

	test("blocks delete and rename of a workspace root itself", async () => {
		const { del, rename, fsCalls } = loadCommands();
		await del(fileUri(nestedRoot));
		await rename(fileUri(nestedRoot));
		assert.deepStrictEqual(fsCalls, []);
	});

	test("allows siblings sharing a name prefix with a workspace root", async () => {
		const { del, rename, warnings, fsCalls } = loadCommands();
		const sibling = fileUri(path.join(repoRoot, "packages", "app-utils"));
		await del(sibling);
		await rename(sibling);
		assert.deepStrictEqual(fsCalls, ["delete", "renameFile", "applyEdit"]);
		assert.deepStrictEqual(warnings, []);
	});

	test("allows ordinary descendants of a workspace root", async () => {
		const { del, fsCalls } = loadCommands();
		await del(fileUri(path.join(nestedRoot, "src")));
		assert.deepStrictEqual(fsCalls, ["delete"]);
	});
});

suite("Delete selection persistence", () => {
	test("reports a persistence failure separately and still refreshes after a successful move", async () => {
		const target = path.join(nestedRoot, "src", "notes.txt");
		const { del, errors, fsCalls, checkedPaths, refreshes } = loadCommands("renamed", {
			checkedPaths: [target],
			updateSelectedPaths: async () => { throw new Error("state write failed"); }
		});
		await del(fileUri(target));
		assert.deepStrictEqual(fsCalls, ["delete"]);
		assert.strictEqual(checkedPaths.has(target), false);
		assert.strictEqual(refreshes.count, 1);
		assert.strictEqual(errors.length, 1);
		assert.ok(!errors[0].startsWith("Failed to move"), errors[0]);
		assert.ok(errors[0].includes("state write failed"), errors[0]);
	});
});
