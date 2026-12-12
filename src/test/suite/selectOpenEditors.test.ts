import * as assert from "assert";
import proxyquire = require("proxyquire");

const proxyquireNoCallThru = proxyquire.noCallThru();

class TabInputText { constructor(public uri: { fsPath: string }) {} }
class TabInputNotebook { constructor(public uri: { fsPath: string }, public notebookType = "jupyter-notebook") {} }
class TabInputCustom { constructor(public uri: { fsPath: string }, public viewType = "custom.view") {} }
class TabInputWebview { constructor(public viewType = "webview") {} }

function loadCommand(inputs: unknown[]) {
	let handler: (() => Promise<void>) | undefined;
	const infos: string[] = [];
	let updateCalls = 0;
	const vscodeMock = {
		commands: {
			registerCommand: (_id: string, cb: () => Promise<void>) => {
				handler = cb;
				return { dispose: () => {} };
			}
		},
		window: {
			tabGroups: { all: [{ tabs: inputs.map((input) => ({ input })) }] },
			showInformationMessage: (message: string) => { infos.push(message); }
		},
		TabInputText,
		TabInputNotebook,
		TabInputCustom,
		workspace: {
			getWorkspaceFolder: (uri: { fsPath: string }) =>
				uri.fsPath.startsWith("/workspace/") ? { uri: { fsPath: "/workspace" } } : undefined
		}
	};
	const { registerSelectOpenEditorsCommand } = proxyquireNoCallThru("../../commands/selectOpenEditors", {
		vscode: vscodeMock,
		"./commandUtils": { updateSelectedPaths: async () => { updateCalls++; } }
	}) as typeof import("../../commands/selectOpenEditors");

	const checkedPaths = new Set<string>(["/workspace/keep.ts"]);
	registerSelectOpenEditorsCommand(
		{ subscriptions: [] } as never,
		{ checkedPaths } as never,
		() => {}
	);
	assert.ok(handler);
	return { handler: handler!, infos, checkedPaths, getUpdateCalls: () => updateCalls };
}

suite("Select Open Editors command", () => {
	test("selects a workspace notebook open as the only tab", async () => {
		const { handler, infos, checkedPaths, getUpdateCalls } = loadCommand([
			new TabInputNotebook({ fsPath: "/workspace/analysis.ipynb" })
		]);
		await handler();
		assert.deepStrictEqual([...checkedPaths], ["/workspace/analysis.ipynb"]);
		assert.strictEqual(getUpdateCalls(), 1);
		assert.match(infos[0], /Selected 1 open editor/);
	});

	test("selects text and custom editor tabs and ignores non-file tabs", async () => {
		const { handler, checkedPaths } = loadCommand([
			new TabInputText({ fsPath: "/workspace/a.ts" }),
			new TabInputCustom({ fsPath: "/workspace/image.png" }),
			new TabInputWebview()
		]);
		await handler();
		assert.deepStrictEqual([...checkedPaths].sort(), ["/workspace/a.ts", "/workspace/image.png"]);
	});
});
