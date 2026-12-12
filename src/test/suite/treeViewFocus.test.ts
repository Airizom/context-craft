import * as assert from "assert";
import proxyquire = require("proxyquire");

const proxyquireNoCallThru = proxyquire.noCallThru();

suite("registerTreeViewFocus()", () => {
	test("reveals the active editor without stealing focus on startup, visibility, and editor change", () => {
		let editorChangeListener: (() => void) | undefined;
		let visibilityListener: ((event: { visible: boolean }) => void) | undefined;
		const fileUri = { scheme: "file", fsPath: "/workspace/a.ts" };
		const vscodeMock = {
			window: {
				activeTextEditor: undefined as unknown,
				onDidChangeActiveTextEditor: (listener: () => void) => {
					editorChangeListener = listener;
					return { dispose: () => {} };
				}
			},
			workspace: {
				getWorkspaceFolder: () => ({ uri: { fsPath: "/workspace" } })
			}
		};
		const { registerTreeViewFocus } = proxyquireNoCallThru("../../app/treeViewFocus", {
			vscode: vscodeMock
		}) as typeof import("../../app/treeViewFocus");

		const reveals: Array<{ uri: unknown; options: { focus?: boolean; select?: boolean } }> = [];
		const treeView = {
			visible: true,
			selection: [] as unknown[],
			onDidChangeVisibility: (listener: (event: { visible: boolean }) => void) => {
				visibilityListener = listener;
				return { dispose: () => {} };
			},
			reveal: (uri: unknown, options: { focus?: boolean; select?: boolean }) => {
				reveals.push({ uri, options });
				return Promise.resolve();
			}
		};
		const context = { subscriptions: [] as unknown[] };

		vscodeMock.window.activeTextEditor = { document: { uri: fileUri } };
		registerTreeViewFocus(context as never, treeView as never);
		assert.ok(editorChangeListener);
		assert.ok(visibilityListener);

		visibilityListener!({ visible: true });
		editorChangeListener!();

		assert.strictEqual(reveals.length, 3, "startup, visibility, and editor change should each reveal");
		for (const reveal of reveals) {
			assert.strictEqual(reveal.uri, fileUri);
			assert.strictEqual(reveal.options.select, true);
			assert.strictEqual(reveal.options.focus, false);
		}
	});
});
