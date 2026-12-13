import * as assert from "assert";
import * as path from "path";
import proxyquire = require("proxyquire");
import { createMockUri, createVsCodeMock } from "../mocks";

const proxyquireNoCallThru = proxyquire.noCallThru();

suite("resolveSelectedFiles()", () => {
	const okRoot = path.resolve("/ws/ok");
	const badRoot = path.resolve("/ws/bad");

	type Collector = typeof import("../../services/fileCollector").collectFiles;
	const defaultCollector: Collector = async uris => {
		assert.ok(Array.isArray(uris));
		return uris.map(uri => path.join(uri.fsPath, "file.txt"));
	};

	function load(warnings: string[], collectFiles: Collector = defaultCollector, bothReadable = false) {
		const base = createVsCodeMock({ workspaceFolders: [okRoot, badRoot] });
		const vscodeStub = {
			...base,
			window: {
				showWarningMessage: async (message: string) => {
					warnings.push(message);
					return undefined;
				}
			}
		};
		return proxyquireNoCallThru("../../selection/selectionResolver", {
			vscode: vscodeStub,
			"../constants": { MAX_COLLECTED_FILES: 3 },
			"../services/ignoreParser": {
				getIgnoreParser: async (root: { fsPath: string }) => {
					if (!bothReadable && root.fsPath === badRoot) {
						throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
					}
					return { ignores: () => false };
				}
			},
			"../services/fileCollector": {
				collectFiles
			}
		}) as typeof import("../../selection/selectionResolver");
	}

	test("skips a root whose .gitignore cannot be read and warns once", async () => {
		const warnings: string[] = [];
		const { resolveSelectedFiles } = load(warnings);
		const tree = { checkedPaths: new Set([path.join(okRoot, "a"), path.join(badRoot, "b")]) };

		for (let i = 0; i < 2; i++) {
			const files = await resolveSelectedFiles(tree as never);
			assert.deepStrictEqual(files, [path.join(okRoot, "a", "file.txt")]);
		}
		assert.strictEqual(warnings.length, 1, "warning should not repeat on every refresh");
		assert.ok(warnings[0].includes(createMockUri(badRoot).fsPath));
	});

	test("shares the traversal budget across workspace roots", async () => {
		const { resolveSelectedFiles } = load([], async (_uris, _ignore, root, _signal, limit) => {
			return ["first", "second"].slice(0, limit).map(name => path.join(root.fsPath, name));
		}, true);
		const tree = { checkedPaths: new Set([okRoot, badRoot]) };
		assert.deepStrictEqual(await resolveSelectedFiles(tree as never), [
			path.join(okRoot, "first"), path.join(okRoot, "second"), path.join(badRoot, "first")
		]);
	});

	test("collects an auto-selected parent once instead of each checked child", async () => {
		const folder = path.join(okRoot, "folder");
		const fileA = path.join(folder, "a.txt");
		const fileB = path.join(folder, "b.txt");
		const other = path.join(okRoot, "other.txt");
		const calls: string[] = [];
		const { resolveSelectedFiles } = load([], async (uris) => {
			assert.ok(Array.isArray(uris));
			calls.push(...uris.map(uri => uri.fsPath));
			return uris.flatMap(uri => uri.fsPath === folder ? [fileA, fileB] : [uri.fsPath]);
		});
		// Shape left by checking every file in a folder: children kept alongside the rebalanced parent.
		const tree = { checkedPaths: new Set([fileA, fileB, folder, other]) };

		const files = await resolveSelectedFiles(tree as never);

		assert.deepStrictEqual(files.sort(), [fileA, fileB, other].sort());
		assert.deepStrictEqual(calls.sort(), [folder, other].sort());
	});
});
