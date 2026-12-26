import * as assert from "assert";
import proxyquire = require("proxyquire");
import type * as vscode from "vscode";
import { createMockUri, createVsCodeMock } from "../mocks";

const proxyquireNoCallThru = proxyquire.noCallThru();
const vscodeMock = createVsCodeMock({ workspaceFolders: ["/tmp/proj"] });
const { FileTreeProvider } = proxyquireNoCallThru("../../tree/FileTreeProvider", {
	vscode: vscodeMock
}) as typeof import("../../tree/FileTreeProvider");

suite("FileTreeProvider", () => {
	test("shouldIgnoreWatcherEvent ignores common directories", function () {
		this.timeout(1000);
		const mockContext = {
			subscriptions: {
				push: () => {}
			}
		};
		const provider = new FileTreeProvider(new Set(), mockContext as any, () => {});
		
		const shouldIgnore = (provider as any).shouldIgnoreWatcherEvent.bind(provider);
		
		const uri = (target: string): vscode.Uri => createMockUri(target);
		
		assert.strictEqual(shouldIgnore(uri("/tmp/proj/node_modules/foo.js")), true, "should ignore node_modules");
		assert.strictEqual(shouldIgnore(uri("/tmp/proj/.git/config")), true, "should ignore .git");
		assert.strictEqual(shouldIgnore(uri("/tmp/proj/.vscode/settings.json")), true, "should ignore .vscode");
		assert.strictEqual(shouldIgnore(uri("/tmp/proj/dist/bundle.js")), true, "should ignore dist");
		assert.strictEqual(shouldIgnore(uri("/tmp/proj/build/output.js")), true, "should ignore build");
		assert.strictEqual(shouldIgnore(uri("/tmp/proj/out/compiled.js")), true, "should ignore out");
		assert.strictEqual(shouldIgnore(uri("/tmp/proj/target/classes")), true, "should ignore target");
		assert.strictEqual(shouldIgnore(uri("/tmp/proj/.next/cache")), true, "should ignore .next");
		assert.strictEqual(shouldIgnore(uri("/tmp/proj/.nuxt/dist")), true, "should ignore .nuxt");
		
		assert.strictEqual(shouldIgnore(uri("/tmp/proj/src/index.ts")), false, "should not ignore src files");
		assert.strictEqual(shouldIgnore(uri("/tmp/proj/README.md")), false, "should not ignore root files");
	});

	function createWatcherHarness(
		workspaceRoot: string,
		listing: () => Array<[string, vscode.FileType]>,
		otherRoots: string[] = [],
		isIgnored?: (root: string, relative: string) => boolean
	) {
		const handlers: Record<string, (uri: vscode.Uri) => void> = {};
		const mock = createVsCodeMock({
			workspaceFolders: [workspaceRoot, ...otherRoots],
			fsOverrides: { readDirectory: async () => listing() }
		});
		(mock.workspace as any).createFileSystemWatcher = () => ({
			onDidCreate: (fn: (uri: vscode.Uri) => void) => { handlers.create = fn; },
			onDidDelete: (fn: (uri: vscode.Uri) => void) => { handlers.delete = fn; },
			onDidChange: (fn: (uri: vscode.Uri) => void) => { handlers.change = fn; },
			dispose: () => {}
		});
		const { FileTreeProvider: Provider } = proxyquireNoCallThru("../../tree/FileTreeProvider", {
			vscode: mock
		}) as typeof import("../../tree/FileTreeProvider");
		const refreshes: boolean[] = [];
		const events: unknown[][] = [];
		const provider = new Provider(new Set(), { subscriptions: [] } as any, (...args) => {
			events.push(args);
			refreshes.push(args[0]);
		}, isIgnored);
		return { provider, handlers, refreshes, events, refreshCount: () => refreshes.length };
	}

	test("single-root listings survive saves and ignored churn, and reload on structural changes", async () => {
		let reads = 0;
		const { provider, handlers } = createWatcherHarness("/ws", () => {
			reads++;
			return [["a", 1]];
		});
		await provider.getChildren();
		handlers.change(createMockUri("/ws/a"));
		for (let i = 0; i < 2000; i++) {
			handlers.create(createMockUri(`/ws/dist/chunk-${i}`));
		}
		assert.strictEqual(provider["pendingSubtreeInvalidations"].size, 0);
		await provider.getChildren();
		assert.strictEqual(reads, 1);
		handlers.create(createMockUri("/ws/b"));
		await provider.getChildren();
		assert.strictEqual(reads, 2);
	});

	test("watcher sends file saves separately from rule changes and cached parent refreshes", async () => {
		const { provider, handlers, events } = createWatcherHarness("/ws", () => [["a", 1]]);
		const parent = createMockUri("/ws/src");
		provider.checkedPaths.add(parent.fsPath);
		await provider.getChildren(parent);
		const file = createMockUri("/ws/src/a");
		handlers.change(file);
		handlers.change(createMockUri("/ws/.gitignore"));
		handlers.delete(file);
		assert.deepStrictEqual(events, [[true, file.fsPath], [true, undefined], [true, undefined, parent]]);
	});

	test("limits retained listings by total entries and evicts their oldest types", async () => {
		const listing: [string, vscode.FileType][] = Array.from({ length: 1000 }, (_, i) => [String(i), 1]);
		const { provider } = createWatcherHarness("/ws", () => listing);
		for (let i = 0; i < 51; i++) {
			await provider.getChildren(createMockUri(`/ws/folder${i}`));
		}
		assert.ok(provider.kindCache.size <= 50000);
		assert.ok(provider.childrenCache.size <= 50);
		assert.ok(!provider.childrenCache.has(createMockUri("/ws/folder0").fsPath));
		assert.ok(provider.childrenCache.has(createMockUri("/ws/folder50").fsPath));
	});

	test("content changes only recount affected selections in the owning workspace", () => {
		const { provider, handlers, refreshes } = createWatcherHarness("/ws", () => [], ["/ws/src/inner", "/other"],
			(_root, rel) => rel.endsWith(".log"));
		provider.checkedPaths.add(createMockUri("/ws/src").fsPath);
		for (const file of ["/ws/src-other/a", "/ws/src/a.log", "/ws/src/inner/a", "/other/.gitignore", "/ws/README"]) {
			handlers.change(createMockUri(file));
		}
		assert.deepStrictEqual(refreshes, []);
		for (const file of ["/ws/src/changed", "/ws/src/dist/reincluded", "/ws/.gitignore"]) {
			handlers.change(createMockUri(file));
		}
		assert.deepStrictEqual(refreshes, [true, true, true]);
	});

	test("structural changes refresh listings separately and detect replaced ancestors after selection changes", () => {
		const { provider, handlers, refreshes } = createWatcherHarness("/ws", () => []);
		provider.checkedPaths.add(createMockUri("/ws/src/folder/file").fsPath);
		handlers.create(createMockUri("/ws/unrelated"));
		handlers.delete(createMockUri("/ws/src"));
		provider.checkedPaths.clear();
		provider.checkedPaths.add(createMockUri("/ws/new/file").fsPath);
		provider.refresh();
		handlers.create(createMockUri("/ws/src"));
		handlers.delete(createMockUri("/ws/new"));
		assert.deepStrictEqual(refreshes, [false, true, false, true]);
	});

	for (const root of ["/tmp/proj", "/tmp/build/proj"]) {
		test(`watcher events refresh an expanded build directory listing (workspace ${root})`, async () => {
			let entries: Array<[string, vscode.FileType]> = [["old.txt", 1 as vscode.FileType]];
			const { provider, handlers, refreshCount } = createWatcherHarness(root, () => entries);
			const buildDir = createMockUri(`${root}/build`);
			const names = async () => (await provider.getChildren(buildDir)).map(u => u.fsPath.split(/[\\/]/).pop());

			assert.deepStrictEqual(await names(), ["old.txt"]);

			entries = [["new.txt", 1 as vscode.FileType], ["old.txt", 1 as vscode.FileType]];
			handlers.create(createMockUri(`${root}/build/new.txt`));
			assert.deepStrictEqual(await names(), ["new.txt", "old.txt"]);

			entries = [["new.txt", 1 as vscode.FileType]];
			handlers.delete(createMockUri(`${root}/build/old.txt`));
			assert.deepStrictEqual(await names(), ["new.txt"]);
			assert.strictEqual(refreshCount(), 2);
		});
	}

	test("replacing a directory evicts cached descendants but keeps similarly named siblings", async () => {
		let entries: Array<[string, vscode.FileType]> = [["old.ts", 1 as vscode.FileType]];
		const { provider, handlers } = createWatcherHarness("/tmp/ws", () => entries);
		const nested = createMockUri("/tmp/ws/project/src");
		const sibling = createMockUri("/tmp/ws/project-other/src");
		const names = async (uri: vscode.Uri) => (await provider.getChildren(uri)).map(u => u.fsPath.split(/[\\/]/).pop());

		assert.deepStrictEqual(await names(nested), ["old.ts"]);
		assert.deepStrictEqual(await names(sibling), ["old.ts"]);

		entries = [["new.ts", 1 as vscode.FileType]];
		handlers.delete(createMockUri("/tmp/ws/project"));
		handlers.create(createMockUri("/tmp/ws/project"));

		assert.deepStrictEqual(await names(nested), ["new.ts"]);
		assert.strictEqual(provider.kindCache.has(createMockUri("/tmp/ws/project/src/old.ts").fsPath), false);
		assert.deepStrictEqual(await names(sibling), ["old.ts"], "sibling with shared prefix should stay cached");
	});

	function deferred<T>() {
		let resolve!: (value: T) => void;
		const promise = new Promise<T>(r => { resolve = r; });
		return { promise, resolve };
	}

	function createDeferredHarness(workspaceRoot: string) {
		const handlers: Record<string, (uri: vscode.Uri) => void> = {};
		const reads: Array<ReturnType<typeof deferred<Array<[string, vscode.FileType]>>>> = [];
		const stats: Array<ReturnType<typeof deferred<vscode.FileStat>>> = [];
		const mock = createVsCodeMock({
			workspaceFolders: [workspaceRoot],
			fsOverrides: {
				readDirectory: () => { const d = deferred<Array<[string, vscode.FileType]>>(); reads.push(d); return d.promise as any; },
				stat: () => { const d = deferred<vscode.FileStat>(); stats.push(d); return d.promise as any; }
			}
		});
		(mock.workspace as any).createFileSystemWatcher = () => ({
			onDidCreate: (fn: (uri: vscode.Uri) => void) => { handlers.create = fn; },
			onDidDelete: (fn: (uri: vscode.Uri) => void) => { handlers.delete = fn; },
			onDidChange: (fn: (uri: vscode.Uri) => void) => { handlers.change = fn; },
			dispose: () => {}
		});
		const { FileTreeProvider: Provider } = proxyquireNoCallThru("../../tree/FileTreeProvider", {
			vscode: mock
		}) as typeof import("../../tree/FileTreeProvider");
		const provider = new Provider(new Set(), { subscriptions: { push: () => {} } } as any, () => {});
		return { provider, handlers, reads, stats, mock };
	}

	test("manual refresh discards cached listings and supersedes outstanding reads", async () => {
		const { provider, reads } = createDeferredHarness("/tmp/ws");
		const first = createMockUri("/tmp/ws/first");
		const second = createMockUri("/tmp/ws/second");
		const cached = provider.getChildren(first);
		reads[0].resolve([["old.txt", 1 as vscode.FileType]]);
		await cached;
		const pending = provider.getChildren(second);
		provider.invalidateFileSystemCache();
		reads[1].resolve([["stale.txt", 1 as vscode.FileType]]);
		await pending;
		assert.strictEqual(provider.childrenCache.size, 0);
		assert.strictEqual(provider.kindCache.size, 0);
		const fresh = provider.getChildren(first);
		reads[2].resolve([["new.txt", 1 as vscode.FileType]]);
		assert.deepStrictEqual((await fresh).map(uri => uri.fsPath), [createMockUri("/tmp/ws/first/new.txt").fsPath]);
	});

	test("an in-flight directory read does not repopulate a listing invalidated by a watcher event", async () => {
		const { provider, handlers, reads } = createDeferredHarness("/tmp/ws");
		const dir = createMockUri("/tmp/ws/project/src");
		const names = (uris: vscode.Uri[]) => uris.map(u => u.fsPath.split(/[\\/]/).pop());

		const pending = provider.getChildren(dir);
		handlers.create(createMockUri("/tmp/ws/project/src/new.ts"));
		reads[0].resolve([["old.ts", 1 as vscode.FileType]]);
		assert.deepStrictEqual(names(await pending), ["old.ts"]);
		assert.strictEqual(provider.childrenCache.has(dir.fsPath), false, "stale listing must not be cached");

		const next = provider.getChildren(dir);
		assert.strictEqual(reads.length, 2, "next call should re-read the directory");
		reads[1].resolve([["new.ts", 1 as vscode.FileType], ["old.ts", 1 as vscode.FileType]]);
		assert.deepStrictEqual(names(await next), ["new.ts", "old.ts"]);
		assert.strictEqual(provider.childrenCache.has(dir.fsPath), true);
	});

	test("an in-flight stat does not restore a file type invalidated by a watcher event", async () => {
		const { provider, handlers, stats, mock } = createDeferredHarness("/tmp/ws");
		const target = createMockUri("/tmp/ws/project/thing");

		const pending = provider.getTreeItem(target);
		handlers.delete(createMockUri("/tmp/ws/project/thing"));
		handlers.create(createMockUri("/tmp/ws/project/thing"));
		stats[0].resolve({ type: 1 as vscode.FileType, ctime: 0, mtime: 0, size: 0 });
		await pending;
		assert.strictEqual(provider.kindCache.has(target.fsPath), false, "stale type must not be cached");

		const next = provider.getTreeItem(target);
		assert.strictEqual(stats.length, 2, "next call should stat again");
		stats[1].resolve({ type: 2 as vscode.FileType, ctime: 0, mtime: 0, size: 0 });
		assert.strictEqual((await next).collapsibleState, mock.TreeItemCollapsibleState.Collapsed);
	});

	test("shouldIgnoreWatcherEvent uses workspace-relative paths", () => {
		const { provider } = createWatcherHarness("/tmp/build/proj", () => []);
		const shouldIgnore = (provider as any).shouldIgnoreWatcherEvent.bind(provider);
		assert.strictEqual(shouldIgnore(createMockUri("/tmp/build/proj/src/index.ts")), false);
		assert.strictEqual(shouldIgnore(createMockUri("/tmp/build/proj/node_modules/x.js")), true);
	});

	function createRemoteUri(uriPath: string, scheme = "vscode-remote", authority = "ssh-remote+host"): vscode.Uri {
		const uri = {
			scheme,
			authority,
			path: uriPath,
			fsPath: uriPath,
			query: "",
			fragment: "",
			with: (change: Partial<{ path: string }>) => createRemoteUri(change.path ?? uriPath, scheme, authority),
			toString: () => `${scheme}://${authority}${uriPath}`
		};
		return uri as unknown as vscode.Uri;
	}

	function createParentHarness(roots: vscode.Uri[]) {
		const mock = createVsCodeMock({
			fsOverrides: { readDirectory: async () => [["file.ts", 1 as vscode.FileType]] }
		});
		(mock.workspace as any).workspaceFolders = roots.map((uri, index) => ({ uri, name: uri.path, index }));
		(mock.Uri as any).joinPath = (base: vscode.Uri, ...segments: string[]) =>
			base.with({ path: [base.path, ...segments].join("/") });
		const { FileTreeProvider: Provider } = proxyquireNoCallThru("../../tree/FileTreeProvider", {
			vscode: mock
		}) as typeof import("../../tree/FileTreeProvider");
		return new Provider(new Set(), { subscriptions: { push: () => {} } } as any, () => {});
	}

	test("getParent preserves scheme and authority for nested items in non-file workspaces", async () => {
		const root = createRemoteUri("/workspace");
		const provider = createParentHarness([root]);
		const src = createRemoteUri("/workspace/src");
		const nested = createRemoteUri("/workspace/src/nested");
		const [file] = await provider.getChildren(nested);
		assert.strictEqual(file.toString(), "vscode-remote://ssh-remote+host/workspace/src/nested/file.ts");

		const parent = provider.getParent(file) as vscode.Uri;
		assert.strictEqual(parent.scheme, "vscode-remote");
		assert.strictEqual(parent.authority, "ssh-remote+host");
		assert.strictEqual(parent.toString(), nested.toString());

		const grandparent = provider.getParent(nested) as vscode.Uri;
		assert.strictEqual(grandparent.toString(), src.toString());

		assert.strictEqual(provider.getParent(src), undefined, "direct child of single root has no parent");
	});

	test("getParent returns workspace folder for direct children in multi-root non-file workspaces", () => {
		const rootA = createRemoteUri("/workspace/a");
		const rootB = createRemoteUri("/workspace/b");
		const provider = createParentHarness([rootA, rootB]);

		assert.strictEqual(provider.getParent(rootA), undefined, "workspace root has no parent");
		assert.strictEqual(provider.getParent(createRemoteUri("/workspace/b/src")), rootB);
		const sameSchemeOtherAuthority = createRemoteUri("/workspace/a/src", "vscode-remote", "other-host");
		const parent = provider.getParent(sameSchemeOtherAuthority) as vscode.Uri;
		assert.notStrictEqual(parent, rootA, "roots must be matched by full URI identity");
		assert.strictEqual(parent.authority, "other-host");
	});

	test("treats directory symlinks as folders and file symlinks as files", async () => {
		const FileType = { File: 1, Directory: 2, SymbolicLink: 64 };
		const symlinkMock = createVsCodeMock({
			workspaceFolders: ["/tmp/proj"],
			fsOverrides: {
				readDirectory: async () => [
					["a-file-link", FileType.File | FileType.SymbolicLink],
					["b-plain-file", FileType.File],
					["z-dir-link", FileType.Directory | FileType.SymbolicLink]
				] as Array<[string, vscode.FileType]>
			}
		});
		const { FileTreeProvider: SymlinkProvider } = proxyquireNoCallThru("../../tree/FileTreeProvider", {
			vscode: symlinkMock
		}) as typeof import("../../tree/FileTreeProvider");
		const provider = new SymlinkProvider(new Set(), { subscriptions: { push: () => {} } } as any, () => {});

		const children = await provider.getChildren();
		assert.deepStrictEqual(
			children.map(child => child.fsPath),
			["/tmp/proj/z-dir-link", "/tmp/proj/a-file-link", "/tmp/proj/b-plain-file"].map(p => createMockUri(p).fsPath)
		);

		const dirItem = await provider.getTreeItem(children[0]);
		assert.strictEqual(dirItem.collapsibleState, symlinkMock.TreeItemCollapsibleState.Collapsed);
		assert.strictEqual(dirItem.contextValue, "folder");
		assert.strictEqual(dirItem.command, undefined);

		const fileItem = await provider.getTreeItem(children[1]);
		assert.strictEqual(fileItem.collapsibleState, symlinkMock.TreeItemCollapsibleState.None);
		assert.strictEqual(fileItem.contextValue, "file");
		assert.strictEqual(fileItem.command?.command, "vscode.open");
	});
});
