import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import proxyquire = require("proxyquire");
import type * as vscode from "vscode";
import { createMockUri, createVsCodeMock } from "../mocks";

const load = proxyquire.noCallThru();

suite("Nested workspace folders", () => {
	let outer: string;
	let inner: string;
	let sibling: string;
	let visible: string;

	suiteSetup(async () => {
		outer = await fs.mkdtemp(path.join(os.tmpdir(), "context-craft-roots-"));
		inner = path.join(outer, "packages", "app");
		sibling = path.join(outer, "packages", "app-other.txt");
		visible = path.join(inner, "public.txt");
		await fs.mkdir(inner, { recursive: true });
		await fs.writeFile(sibling, "outer");
		await fs.writeFile(visible, "inner");
		await fs.writeFile(path.join(inner, "private.txt"), "ignored");
		await fs.writeFile(path.join(inner, ".gitignore"), ".gitignore\nprivate.txt\n");
	});

	suiteTeardown(async () => {
		await fs.rm(outer, { recursive: true, force: true });
	});

	function harness(initial: string[] = []) {
		const vscode = createVsCodeMock({ workspaceFolders: [outer, inner] });
		const { FileTreeProvider } = load("../../tree/FileTreeProvider", { vscode }) as typeof import("../../tree/FileTreeProvider");
		const tree = new FileTreeProvider(new Set(initial), { subscriptions: [] } as unknown as vscode.ExtensionContext, () => {});
		const { toggleSelection } = load("../../selection/selectionLogic", { vscode }) as typeof import("../../selection/selectionLogic");
		const { resolveSelectedFiles } = load("../../selection/selectionResolver", {
			vscode,
			"../services/ignoreParser": load("../../services/ignoreParser", { vscode }),
			"../services/fileCollector": load("../../services/fileCollector", { vscode })
		}) as typeof import("../../selection/selectionResolver");
		return {
			tree,
			toggle: (target: string, checked: boolean) => toggleSelection(createMockUri(target), checked, tree),
			checked: async (target: string) =>
				(await tree.getTreeItem(createMockUri(target))).checkboxState === vscode.TreeItemCheckboxState.Checked,
			resolve: () => resolveSelectedFiles(tree)
		};
	}

	test("shows the nested root only at the top level and keeps its checkboxes independent", async () => {
		const { tree, checked } = harness([outer]);
		assert.deepStrictEqual((await tree.getChildren()).map(uri => uri.fsPath), [outer, inner]);
		assert.deepStrictEqual((await tree.getChildren(createMockUri(path.dirname(inner)))).map(uri => uri.fsPath), [sibling]);
		assert.ok(await checked(sibling));
		assert.ok(!await checked(inner));
		assert.ok(!await checked(visible));
	});

	test("selecting and clearing an outer folder preserves explicit inner selections", async () => {
		const { tree, toggle } = harness([visible]);
		await toggle(outer, true);
		assert.deepStrictEqual(tree.checkedPaths, new Set([visible, outer]));
		await toggle(outer, false);
		assert.deepStrictEqual(tree.checkedPaths, new Set([visible]));
	});

	test("deselecting an inner child never rebalances the outer root", async () => {
		const { tree, toggle } = harness([outer, inner]);
		await toggle(visible, false);
		assert.ok(tree.checkedPaths.has(outer));
		assert.ok(!tree.checkedPaths.has(inner));
		assert.ok(!tree.checkedPaths.has(sibling));
	});

	test("a saved multi-root selection survives reload and clearing the outer root", async () => {
		const { tree, toggle } = harness([visible]);
		await toggle(outer, true);
		const saved = Array.from(tree.checkedPaths);
		const restored = harness(saved);
		assert.deepStrictEqual(await restored.resolve(), [visible, sibling]);
		assert.ok(await restored.checked(visible));
		await restored.toggle(outer, false);
		assert.deepStrictEqual(await restored.resolve(), [visible]);
	});

	test("resolving the outer root skips the nested subtree until selected with its own ignore rules", async () => {
		const { toggle, resolve } = harness([outer]);
		assert.deepStrictEqual(await resolve(), [sibling]);
		await toggle(inner, true);
		assert.deepStrictEqual((await resolve()).sort(), [sibling, visible].sort());
		await toggle(inner, false);
		assert.deepStrictEqual(await resolve(), [sibling]);
	});
});
