import * as assert from "assert";
import * as path from "path";
import proxyquire = require("proxyquire");
import type * as vscode from "vscode";
import { createMockUri, createVsCodeMock, MockFileTreeProvider } from "../mocks";
import { createCheckboxHandler } from "../../app/checkboxHandler";

const proxyquireNoCallThru = proxyquire.noCallThru();
const vscodeMock = createVsCodeMock();
const { toggleSelection } = proxyquireNoCallThru("../../selection/selectionLogic", {
	vscode: vscodeMock,
	"../tree/FileTreeProvider": { FileTreeProvider: class {} }
}) as typeof import("../../selection/selectionLogic");

const CHECKED = 1 as vscode.TreeItemCheckboxState;
const UNCHECKED = 0 as vscode.TreeItemCheckboxState;

class DeferredFirstLookupProvider extends MockFileTreeProvider {
	private deferredOnce = true;
	public release!: () => void;
	public readonly gate = new Promise<void>(resolve => { this.release = resolve; });

	public override async getChildren(parent: vscode.Uri): Promise<vscode.Uri[]> {
		if (this.deferredOnce) {
			this.deferredOnce = false;
			await this.gate;
		}
		return super.getChildren(parent);
	}
}

suite("createCheckboxHandler()", () => {
	const root = path.resolve("/tmp/cc-root");
	const folder = path.join(root, "folder");
	const fileA = path.join(folder, "a.txt");
	const fileB = path.join(folder, "b.txt");
	const fileC = path.join(folder, "c.txt");
	const map: Record<string, string[]> = { [root]: [folder], [folder]: [fileA, fileB, fileC] };

	function createHarness(provider: MockFileTreeProvider) {
		const persisted: string[][] = [];
		let refreshes = 0;
		const handler = createCheckboxHandler({
			provider: provider as any,
			checkedState: CHECKED,
			toggleSelection: toggleSelection as any,
			persistSelections: async () => { persisted.push(Array.from(provider.checkedPaths).sort()); },
			refresh: async () => { refreshes++; }
		});
		const fire = (items: Array<[string, vscode.TreeItemCheckboxState]>) =>
			handler({ items: items.map(([p, s]) => [createMockUri(p), s]) } as any);
		return { fire, persisted, refreshCount: () => refreshes };
	}

	test("unchecking two children of a selected folder in one event keeps only the remaining sibling", async () => {
		const provider = new DeferredFirstLookupProvider(map);
		provider.checkedPaths.add(folder);
		const { fire, persisted, refreshCount } = createHarness(provider);

		const pending = fire([[fileA, UNCHECKED], [fileB, UNCHECKED]]);
		await new Promise(resolve => setImmediate(resolve));
		provider.release();
		await pending;

		assert.deepStrictEqual(Array.from(provider.checkedPaths).sort(), [fileC]);
		assert.deepStrictEqual(persisted[persisted.length - 1], [fileC]);
		assert.strictEqual(refreshCount(), 1);
	});

	test("successive checkbox events are applied in order", async () => {
		const provider = new DeferredFirstLookupProvider(map);
		provider.checkedPaths.add(folder);
		const { fire, persisted } = createHarness(provider);

		const first = fire([[fileA, UNCHECKED]]);
		const second = fire([[fileB, UNCHECKED]]);
		await new Promise(resolve => setImmediate(resolve));
		provider.release();
		await Promise.all([first, second]);

		assert.deepStrictEqual(Array.from(provider.checkedPaths).sort(), [fileC]);
		assert.deepStrictEqual(persisted, [[fileB, fileC].sort(), [fileC]]);
	});
});
