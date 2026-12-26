import * as assert from "assert";
import proxyquire = require("proxyquire");
import * as sinon from "sinon";

const proxyquireNoCallThru = proxyquire.noCallThru();

function loadStatusUi() {
	const statusBar = { text: "", tooltip: "", show: () => {} };
	const treeView = { message: undefined as string | undefined };
	const vscodeMock = {
		window: { createStatusBarItem: () => statusBar },
		StatusBarAlignment: { Left: 1 }
	};
	const { createStatusUi } = proxyquireNoCallThru("../../app/statusUi", {
		vscode: vscodeMock
	}) as typeof import("../../app/statusUi");
	const statusUi = createStatusUi({ subscriptions: [] } as never, treeView as never);
	return { statusUi, statusBar, treeView };
}

function loadController(
	resolveSelectedFiles: () => Promise<string[]>,
	countTokens: typeof import("../../services/tokenCounter").countTokens
) {
	const ui = loadStatusUi();
	const vscodeMock = { workspace: { workspaceFolders: [{ uri: {} }] } };
	const { createRefreshController } = proxyquireNoCallThru("../../app/refreshController", {
		vscode: vscodeMock,
		"../tree/FileTreeProvider": {}
	}) as typeof import("../../app/refreshController");
	const refresh = sinon.spy();
	const refreshMany = sinon.spy();
	const controller = createRefreshController({
		fileTreeProvider: { refresh, refreshMany, checkedPaths: new Set(["a"]) } as never,
		resolveSelectedFiles,
		countTokens,
		statusUi: ui.statusUi,
		pruneSelectionsOutsideWorkspace: () => false,
		persistSelections: async () => {}
	});
	return { controller, refresh, refreshMany, ...ui };
}

function assertNotCalculating(statusBar: { text: string }, treeView: { message?: string }) {
	assert.ok(!statusBar.text.includes("Calculating"), `status bar still calculating: ${statusBar.text}`);
	assert.ok(!treeView.message?.includes("Calculating"), `tree message still calculating: ${treeView.message}`);
}

suite("Watcher scheduling", () => {
	test("saves update only affected contributions and structural events supersede queued changes", async () => {
		const clock = sinon.useFakeTimers();
		try {
			const resolve = sinon.stub().resolves(["a", "b"]);
			const scans: string[][] = [];
			let value: number | undefined = 2;
			const { controller, statusBar, refresh, refreshMany } = loadController(resolve, async (files, _, options) => {
				scans.push(files);
				for (const file of files) {
					options?.contributions?.set(file, file === "a" ? value : 5);
				}
				return files.includes("b") ? (value ?? 0) + 5 : value ?? 0;
			});
			await controller.refreshAndUpdate();
			assert.match(statusBar.text, /2 files .* 7 tokens/);
			value = 4;
			controller.scheduleWatcherRefresh(true, "a");
			controller.scheduleWatcherRefresh(true, "a");
			await clock.tickAsync(200);
			assert.deepStrictEqual(scans, [["a", "b"], ["a"]]);
			assert.strictEqual(resolve.callCount, 1);
			assert.strictEqual(refresh.callCount, 1);
			assert.match(statusBar.text, /2 files .* 9 tokens/);
			value = undefined;
			controller.scheduleWatcherRefresh(true, "a");
			await clock.tickAsync(200);
			assert.match(statusBar.text, /estimate unavailable/);
			value = 3;
			controller.scheduleWatcherRefresh(true, "a");
			await clock.tickAsync(200);
			assert.match(statusBar.text, /2 files .* 8 tokens/);
			controller.scheduleWatcherRefresh(true, "a");
			const parent = { fsPath: "/p" } as never;
			controller.scheduleWatcherRefresh(true, undefined, parent);
			await clock.tickAsync(200);
			assert.deepStrictEqual(scans.slice(4), [["a", "b"]]);
			assert.strictEqual(refresh.callCount, 1);
			assert.deepStrictEqual(refreshMany.firstCall.args, [[parent]]);
			controller.dispose();
		} finally {
			clock.restore();
		}
	});

	test("retains saves during counting and rejects superseded incremental results", async () => {
		const clock = sinon.useFakeTimers();
		try {
			let release!: () => void;
			let calls = 0;
			const { controller, statusBar } = loadController(async () => ["a"], async (_, signal, options) => {
				const count = ++calls;
				if (count < 3) {
					await new Promise<void>(resolve => { release = resolve; });
				}
				options?.contributions?.set("a", count);
				return count;
			});
			const initial = controller.refreshAndUpdate();
			await clock.tickAsync(0);
			controller.scheduleWatcherRefresh(true, "a");
			release();
			await initial;
			await clock.tickAsync(200);
			assert.strictEqual(calls, 2);
			await controller.refreshAndUpdate();
			release();
			await clock.tickAsync(200);
			assert.match(statusBar.text, /1 file .* 3 tokens/);
			controller.dispose();
		} finally {
			clock.restore();
		}
	});

	test("tree-only events preserve pending counts and never start another scan", async () => {
		const clock = sinon.useFakeTimers();
		try {
			const resolve = sinon.stub().resolves([]);
			const { controller, refresh } = loadController(resolve, async () => 0);
			controller.scheduleWatcherRefresh(true);
			await clock.tickAsync(100);
			controller.scheduleWatcherRefresh(false);
			await clock.tickAsync(100);
			assert.strictEqual(resolve.callCount, 1);
			assert.strictEqual(refresh.callCount, 1);
			controller.scheduleWatcherRefresh(false);
			await clock.tickAsync(200);
			assert.strictEqual(resolve.callCount, 1);
			assert.strictEqual(refresh.callCount, 2);
			controller.scheduleWatcherRefresh(true);
			controller.dispose();
			await clock.tickAsync(200);
			assert.strictEqual(resolve.callCount, 1);
		} finally {
			clock.restore();
		}
	});
});

suite("createRefreshController() failure handling", () => {
	test("leaves Calculating when file resolution rejects", async () => {
		const { controller, statusBar, treeView } = loadController(
			() => Promise.reject(new Error("resolve failed")),
			() => Promise.resolve(0)
		);
		await controller.refreshAndUpdate();
		assertNotCalculating(statusBar, treeView);
		assert.ok(statusBar.text.includes("failed"));
	});

	test("leaves Calculating when token counting rejects", async () => {
		const { controller, statusBar, treeView } = loadController(
			() => Promise.resolve(["/a.ts"]),
			() => Promise.reject(new Error("count failed"))
		);
		await controller.refreshAndUpdate();
		assertNotCalculating(statusBar, treeView);
		assert.ok(statusBar.text.includes("failed"));
	});

	test("a superseded refresh failure does not overwrite the newer status", async () => {
		let rejectFirst: ((error: Error) => void) | undefined;
		let call = 0;
		const { controller, statusBar, treeView } = loadController(
			() => {
				call++;
				if (call === 1) {
					return new Promise<string[]>((_resolve, reject) => {
						rejectFirst = reject;
					});
				}
				return Promise.resolve(["/a.ts", "/b.ts"]);
			},
			() => Promise.resolve(42)
		);
		const first = controller.refreshAndUpdate();
		await controller.refreshAndUpdate();
		rejectFirst!(new Error("aborted"));
		await first;
		assert.strictEqual(statusBar.text, "$(symbol-string) 2 files | 42 tokens");
		assert.strictEqual(treeView.message, "2 files | 42 tokens");
	});
});

suite("createRefreshController() workspace folder changes", () => {
	test("refreshes and shows No workspace even when persisting pruned selections rejects", async () => {
		const clock = sinon.useFakeTimers();
		try {
			const ui = loadStatusUi();
			const vscodeMock = { workspace: { workspaceFolders: [] as unknown[] } };
			const { createRefreshController } = proxyquireNoCallThru("../../app/refreshController", {
				vscode: vscodeMock,
				"../tree/FileTreeProvider": {}
			}) as typeof import("../../app/refreshController");
			let treeRefreshes = 0;
			const controller = createRefreshController({
				fileTreeProvider: { refresh: () => { treeRefreshes++; }, checkedPaths: new Set() } as never,
				resolveSelectedFiles: async () => [],
				countTokens: async () => 0,
				statusUi: ui.statusUi,
				pruneSelectionsOutsideWorkspace: () => true,
				persistSelections: () => Promise.reject(new Error("persist failed"))
			});
			await assert.doesNotReject(controller.handleWorkspaceFoldersChanged());
			await clock.tickAsync(250);
			assert.strictEqual(treeRefreshes, 1);
			assert.strictEqual(ui.statusBar.text, "$(symbol-string) No workspace");
			assert.strictEqual(ui.treeView.message, "No workspace folder");
		} finally {
			clock.restore();
		}
	});
});
