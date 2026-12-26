import * as assert from "assert";
import * as path from "path";
import proxyquire = require("proxyquire");
import type * as vscode from "vscode";
import { createMockUri, createVsCodeMock, MockFileTreeProvider } from "../mocks";
import { createCheckboxHandler } from "../../app/checkboxHandler";

const proxyquireNoCallThru = proxyquire.noCallThru();
const vscodeMock = createVsCodeMock();
const { toggleSelections } = proxyquireNoCallThru("../../selection/selectionLogic", {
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
			toggleSelections: toggleSelections as any,
			persistSelections: async () => { persisted.push(Array.from(provider.checkedPaths).sort()); },
			refresh: async () => { refreshes++; }
		});
		const fire = (items: Array<[string, vscode.TreeItemCheckboxState]>) =>
			handler({ items: items.map(([p, s]) => [createMockUri(p), s]) } as any);
		return { fire, persisted, refreshCount: () => refreshes };
	}

	test("checks a large sibling batch with one parent lookup and persists once", async () => {
		const files = Array.from({ length: 1000 }, (_, i) => path.join(folder, String(i)));
		const provider = new MockFileTreeProvider({ [folder]: files });
		const getChildren = provider.getChildren.bind(provider);
		let lookups = 0;
		provider.getChildren = parent => { lookups++; return getChildren(parent); };
		const { fire, persisted, refreshCount } = createHarness(provider);
		await fire(files.map(file => [file, CHECKED]));
		assert.strictEqual(lookups, 1);
		assert.strictEqual(persisted.length, 1);
		assert.strictEqual(refreshCount(), 1);
		assert.deepStrictEqual([...provider.checkedPaths], [...files, folder]);
	});

	test("interleaved groups do not rescan the selection for every target", async () => {
		let iterations = 0;
		class TrackedPaths extends Set<string> {
			override [Symbol.iterator]() {
				iterations++;
				return super[Symbol.iterator]();
			}
		}
		const paths = new TrackedPaths();
		const provider = Object.assign(new MockFileTreeProvider({}), { checkedPaths: paths });
		const items = Array.from({ length: 500 }, (_, i) => createMockUri(path.join(root, String(i % 10), String(i))));
		await toggleSelections(items.map(item => [item, true]), provider as never);
		assert.strictEqual(paths.size, items.length);
		assert.ok(iterations <= 2);
	});

	test("a later parent toggle removes descendants added during the same batch", async () => {
		const provider = new MockFileTreeProvider(map);
		const { fire } = createHarness(provider);
		await fire([[fileA, CHECKED], [folder, CHECKED], [fileB, UNCHECKED], [folder, UNCHECKED]]);
		assert.deepStrictEqual([...provider.checkedPaths], []);
	});

	test("preserves parent/child order and direction changes within one event", async () => {
		const provider = new MockFileTreeProvider(map);
		const { fire } = createHarness(provider);
		await fire([[folder, CHECKED], [fileA, UNCHECKED], [fileB, UNCHECKED], [fileA, CHECKED]]);
		assert.deepStrictEqual([...provider.checkedPaths].sort(), [fileA, fileC]);
	});

	test("restores saved parent ordering after first checking an implicit child", async () => {
		const provider = new MockFileTreeProvider({ [folder]: [fileA, fileB, fileC] });
		provider.checkedPaths.add(folder);
		const { fire } = createHarness(provider);
		await fire([[fileC, CHECKED], [fileB, CHECKED], [fileA, CHECKED]]);
		assert.deepStrictEqual([...provider.checkedPaths], [fileC, fileB, fileA, folder]);
	});

	test("a failed later group restores the complete saved selection", async () => {
		const provider = new MockFileTreeProvider(map);
		provider.checkedPaths.add(fileA);
		const getChildren = provider.getChildren.bind(provider);
		provider.getChildren = async parent => {
			if (parent.fsPath === folder) {
				throw new Error("unavailable");
			}
			return getChildren(parent);
		};
		const { persisted, fire } = createHarness(provider);
		await fire([[folder, CHECKED], [fileB, UNCHECKED]]);
		assert.deepStrictEqual(persisted, [[fileA]]);
	});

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
