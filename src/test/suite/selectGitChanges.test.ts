import * as assert from "assert";
import proxyquire = require("proxyquire");
import * as bulkSelection from "../../commands/bulkSelection";

const proxyquireNoCallThru = proxyquire.noCallThru();

function loadCommand(gitExports: unknown, stat: (uri: { fsPath: string }) => Promise<unknown> = async () => ({})) {
	let handler: (() => Promise<void>) | undefined;
	const warnings: string[] = [];
	const infos: string[] = [];
	let updateCalls = 0;
	const vscodeMock = {
		commands: {
			registerCommand: (_id: string, cb: () => Promise<void>) => {
				handler = cb;
				return { dispose: () => {} };
			}
		},
		extensions: {
			getExtension: () => ({ isActive: true, exports: gitExports, activate: async () => gitExports })
		},
		window: {
			showWarningMessage: (message: string) => { warnings.push(message); },
			showInformationMessage: (message: string) => { infos.push(message); }
		},
		FileSystemError: class extends Error {},
		workspace: {
			fs: { stat },
			getWorkspaceFolder: (uri: { fsPath: string }) =>
				uri.fsPath.startsWith("/workspace/") ? { uri: { fsPath: "/workspace" } } : undefined
		}
	};
	const { registerSelectGitChangesCommand } = proxyquireNoCallThru("../../commands/selectGitChanges", {
		vscode: vscodeMock,
		"./commandUtils": { updateSelectedPaths: async () => { updateCalls++; } }
	}) as typeof import("../../commands/selectGitChanges");

	const checkedPaths = new Set<string>(["/workspace/keep.ts"]);
	let refreshCalls = 0;
	registerSelectGitChangesCommand(
		{ subscriptions: [] } as never,
		{ checkedPaths } as never,
		() => { refreshCalls++; }
	);
	assert.ok(handler);
	return { handler: handler!, warnings, infos, checkedPaths, getCounts: () => ({ updateCalls, refreshCalls }) };
}

suite("Select Git Changes command", () => {
	test("warns and preserves selection when getAPI throws", async () => {
		const { handler, warnings, infos, checkedPaths, getCounts } = loadCommand({
			getAPI: () => { throw new Error("Git model not found"); }
		});
		await handler();
		assert.strictEqual(warnings.length, 1);
		assert.strictEqual(infos.length, 0);
		assert.deepStrictEqual([...checkedPaths], ["/workspace/keep.ts"]);
		assert.deepStrictEqual(getCounts(), { updateCalls: 0, refreshCalls: 0 });
	});

	test("warns without calling getAPI when Git is disabled", async () => {
		let getApiCalls = 0;
		const { handler, warnings, checkedPaths } = loadCommand({
			enabled: false,
			getAPI: () => { getApiCalls++; return { repositories: [] }; }
		});
		await handler();
		assert.strictEqual(getApiCalls, 0);
		assert.strictEqual(warnings.length, 1);
		assert.match(warnings[0], /disabled/);
		assert.deepStrictEqual([...checkedPaths], ["/workspace/keep.ts"]);
	});

	test("selects files listed only in untrackedChanges", async () => {
		const untrackedUri = { fsPath: "/workspace/new.ts" };
		const { handler, infos, checkedPaths, getCounts } = loadCommand({
			getAPI: () => ({
				repositories: [{
					state: {
						workingTreeChanges: [],
						indexChanges: [],
						mergeChanges: [],
						untrackedChanges: [{ resourceUri: untrackedUri }]
					}
				}]
			})
		});
		await handler();
		assert.deepStrictEqual([...checkedPaths], ["/workspace/new.ts"]);
		assert.deepStrictEqual(getCounts(), { updateCalls: 1, refreshCalls: 1 });
		assert.match(infos[0], /Selected 1 file/);
	});
});

suite("Select Git Changes concurrency", () => {
	test("filters outside paths first and limits in-flight stats while preserving Git order", async () => {
		const files = Array.from({ length: 80 }, (_, i) => `/workspace/${i}.ts`);
		const changes = [...files, "/outside/file"].map(fsPath => ({ uri: { fsPath } }));
		const calls: string[] = [];
		let active = 0;
		let peak = 0;
		const { handler, checkedPaths, infos } = loadCommand({
			getAPI: () => ({ repositories: [{ state: { workingTreeChanges: changes, indexChanges: [], mergeChanges: [] } }] })
		}, async uri => {
			calls.push(uri.fsPath);
			peak = Math.max(peak, ++active);
			if (uri.fsPath === files[0]) {
				await new Promise(resolve => setImmediate(resolve));
			}
			active--;
			return {};
		});
		await handler();
		assert.deepStrictEqual(calls, files);
		assert.deepStrictEqual([...checkedPaths], files);
		assert.ok(peak > 1 && peak <= 24);
		assert.match(infos[0], /1 outside current workspace/);
	});

	test("pending Git selection does not undo a later Unselect All", async () => {
		const handlers = new Map<string, () => Promise<void>>();
		let releaseStat: () => void = () => {};
		const statGate = new Promise<void>((resolve) => { releaseStat = resolve; });
		const state = new Map<string, unknown>();
		const vscodeMock = {
			commands: {
				registerCommand: (id: string, cb: () => Promise<void>) => {
					handlers.set(id, cb);
					return { dispose: () => {} };
				}
			},
			extensions: {
				getExtension: () => ({
					isActive: true,
					exports: {
						getAPI: () => ({
							repositories: [{
								state: {
									workingTreeChanges: [{ resourceUri: { fsPath: "/workspace/changed.ts" } }],
									indexChanges: [],
									mergeChanges: []
								}
							}]
						})
					}
				})
			},
			window: { showWarningMessage: () => {}, showInformationMessage: () => {} },
			FileSystemError: class extends Error {},
			workspace: {
				fs: { stat: async () => { await statGate; return {}; } },
				getWorkspaceFolder: () => ({ uri: { fsPath: "/workspace" } })
			}
		};
		const context = {
			subscriptions: [],
			workspaceState: { update: async (key: string, value: unknown) => { state.set(key, value); } }
		};
		const checkedPaths = new Set<string>(["/workspace/old.ts"]);
		const provider = { checkedPaths };
		const { registerSelectGitChangesCommand } = proxyquireNoCallThru("../../commands/selectGitChanges", {
			vscode: vscodeMock,
			"./bulkSelection": bulkSelection,
			"./commandUtils": {
				updateSelectedPaths: async () => { state.set("selected", [...checkedPaths]); }
			}
		}) as typeof import("../../commands/selectGitChanges");
		const { registerUnselectAllCommand } = proxyquireNoCallThru("../../commands/unselectAll", {
			vscode: vscodeMock,
			"./bulkSelection": bulkSelection,
			"../constants": { STATE_KEY_SELECTED: "selected" }
		}) as typeof import("../../commands/unselectAll");
		registerSelectGitChangesCommand(context as never, provider as never, () => {});
		registerUnselectAllCommand(context as never, provider as never, () => {});

		const gitRun = handlers.get("contextCraft.selectGitChanges")!();
		await handlers.get("contextCraft.unselectAll")!();
		releaseStat();
		await gitRun;

		assert.deepStrictEqual([...checkedPaths], []);
		assert.deepStrictEqual(state.get("selected"), []);
	});
});
