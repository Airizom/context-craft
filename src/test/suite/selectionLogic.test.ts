import * as assert from "assert";
import * as path from "path";
import proxyquire = require("proxyquire");
import type * as vscode from "vscode";
import { createMockUri, createVsCodeMock, MockFileTreeProvider } from "../mocks";

const proxyquireNoCallThru = proxyquire.noCallThru();
const vscodeMock = createVsCodeMock();
const { toggleSelection } = proxyquireNoCallThru("../../selection/selectionLogic", {
	vscode: vscodeMock,
	"../tree/FileTreeProvider": { FileTreeProvider: class {} }
}) as typeof import("../../selection/selectionLogic");

const toUri = (fsPath: string): vscode.Uri => createMockUri(fsPath);

suite("toggleSelection()", () => {
	const root: string = path.join(__dirname, "fixtures");
	const folderA: string = path.join(root, "folderA");
	const folderB: string = path.join(root, "folderB");
	const fileA1: string = path.join(folderA, "fileA1.txt");
	const fileA2: string = path.join(folderA, "fileA2.txt");
	const fileB1: string = path.join(folderB, "fileB1.txt");

	const directoryMap: Record<string, string[]> = {
		[root]: [folderA, folderB],
		[folderA]: [fileA1, fileA2],
		[folderB]: [fileB1]
	};

	let provider: MockFileTreeProvider;

	setup(() => {
		provider = new MockFileTreeProvider(directoryMap);
	});

	test("checking a folder selects only that folder, not its children", async function () {
		this.timeout(1000);
		await toggleSelection(toUri(folderA), true, provider as any);
		assert.deepStrictEqual(Array.from(provider.checkedPaths), [folderA]);
	});

	test("unchecking a file inside a selected folder re-balances siblings", async function () {
		this.timeout(1000);
		provider.checkedPaths.add(folderA);

		await toggleSelection(toUri(fileA1), false, provider as any);

		assert.ok(!provider.checkedPaths.has(folderA), "parent folder should be deselected");
		assert.ok(!provider.checkedPaths.has(fileA1), "fileA1 should be deselected");
		assert.ok(provider.checkedPaths.has(fileA2), "fileA2 should have been re-selected to compensate");
	});

	test("checking the filesystem root clears redundant descendant entries", async function () {
		this.timeout(1000);
		const fsRoot = path.parse(process.cwd()).root;
		const descendant = path.join(fsRoot, "project", "file.txt");
		const rootProvider = new MockFileTreeProvider({});
		rootProvider.checkedPaths.add(descendant);

		await toggleSelection(toUri(fsRoot), true, rootProvider as any);

		assert.deepStrictEqual(Array.from(rootProvider.checkedPaths), [fsRoot]);
	});

	test("unchecking the filesystem root removes explicit descendants", async function () {
		this.timeout(1000);
		const fsRoot = path.parse(process.cwd()).root;
		const descendant = path.join(fsRoot, "project", "file.txt");
		const rootProvider = new MockFileTreeProvider({});
		rootProvider.checkedPaths.add(fsRoot);
		rootProvider.checkedPaths.add(descendant);

		await toggleSelection(toUri(fsRoot), false, rootProvider as any);

		assert.deepStrictEqual(Array.from(rootProvider.checkedPaths), []);
	});

	test("a failed child lookup during uncheck preserves the original selection", async function () {
		this.timeout(1000);
		provider.checkedPaths.add(folderA);
		provider.checkedPaths.add(fileB1);
		const original = Array.from(provider.checkedPaths);
		provider.getChildren = async () => {
			throw new Error("lookup failed");
		};

		await assert.rejects(toggleSelection(toUri(fileA1), false, provider as any), /lookup failed/);

		assert.deepStrictEqual(Array.from(provider.checkedPaths), original);
	});

	test("unchecking a deep descendant only deselects that leaf", async function () {
		this.timeout(1000);
		const root = path.resolve("/tmp/root");
		const folder = path.join(root, "folder");
		const sub = path.join(folder, "sub");
		const a = path.join(sub, "a.txt");
		const b = path.join(sub, "b.txt");

		const map: Record<string, string[]> = {
			[root]:   [folder],
			[folder]: [sub],
			[sub]:    [a, b],
		};
		const provider = new MockFileTreeProvider(map);

		provider.checkedPaths.add(folder);

		await toggleSelection(toUri(a), false, provider as any);

		assert.deepStrictEqual(
			Array.from(provider.checkedPaths).sort(),
			[b],
			"deselecting leaf should keep its siblings selected"
		);
	});
}); 
