import * as assert from "assert";
import * as path from "path";
import proxyquire = require("proxyquire");

const proxyquireNoCallThru = proxyquire.noCallThru();

suite("Copy Selected command", () => {
	test("copies readable files and records an error entry when a read fails", async () => {
		const root = path.resolve("/workspace");
		const good = path.join(root, "a.txt");
		const bad = path.join(root, "b.txt");
		let handler: (() => Promise<void>) | undefined;
		let clipboard: string | undefined;
		const infos: string[] = [];
		const workspaceFolder = { uri: { fsPath: root }, name: "workspace" };

		const vscodeMock = {
			Uri: { file: (fsPath: string) => ({ fsPath }) },
			commands: {
				registerCommand: (_id: string, cb: () => Promise<void>) => {
					handler = cb;
					return { dispose: () => {} };
				}
			},
			window: {
				showWarningMessage: () => {},
				showInformationMessage: (message: string) => { infos.push(message); }
			},
			env: { clipboard: { writeText: async (text: string) => { clipboard = text; } } },
			workspace: {
				workspaceFolders: [workspaceFolder],
				getWorkspaceFolder: () => workspaceFolder,
				fs: {
					stat: async () => ({ size: 10, mtime: 1 }),
					readFile: async (uri: { fsPath: string }) => {
						if (uri.fsPath === bad) {
							throw new Error("ENOENT");
						}
						return Buffer.from("hello ]]> world");
					}
				}
			}
		};

		const { registerCopySelectedCommand } = proxyquireNoCallThru("../../commands/copySelected", {
			vscode: vscodeMock,
			"../constants": { MAX_PREVIEW_BYTES: 1024, MAX_COPY_PAYLOAD_CHARS: 1_000_000, MAX_COLLECTED_FILES: 2 },
			"../tree/FileTreeProvider": {},
			"../services/tokenCounter": { countTokens: async () => 1 },
			"../utils/binary": { isBinary: async () => false }
		}) as typeof import("../../commands/copySelected");

		registerCopySelectedCommand(
			{ subscriptions: [] } as never,
			{} as never,
			async () => [bad, good]
		);
		assert.ok(handler);
		await handler!();

		assert.ok(clipboard, "clipboard should be written");
		assert.match(clipboard!, /<file name="a\.txt" path="a\.txt"><!\[CDATA\[/);
		assert.ok(clipboard!.includes("<![CDATA[hello ]]]]><![CDATA[> world]]></file>"));
		assert.match(clipboard!, /<file name="b\.txt" path="b\.txt" error="true" comment="Error reading file"\/>/);
		assert.strictEqual(infos.length, 1);
		assert.match(infos[0], /estimated content tokens/);
		assert.match(infos[0], /File limit reached \(2\)/);
	});

	test("reports the payload limit and leaves the clipboard unchanged when the selection is too large", async () => {
		const root = path.resolve("/workspace");
		const files = ["a.txt", "b.txt", "c.txt"].map((name) => path.join(root, name));
		let handler: (() => Promise<void>) | undefined;
		let clipboardWrites = 0;
		const infos: string[] = [];
		const warnings: string[] = [];
		const workspaceFolder = { uri: { fsPath: root }, name: "workspace" };
		const content = "x".repeat(100);

		const vscodeMock = {
			Uri: { file: (fsPath: string) => ({ fsPath }) },
			commands: {
				registerCommand: (_id: string, cb: () => Promise<void>) => {
					handler = cb;
					return { dispose: () => {} };
				}
			},
			window: {
				showWarningMessage: (message: string) => { warnings.push(message); },
				showInformationMessage: (message: string) => { infos.push(message); }
			},
			env: { clipboard: { writeText: async () => { clipboardWrites++; } } },
			workspace: {
				workspaceFolders: [workspaceFolder],
				getWorkspaceFolder: () => workspaceFolder,
				fs: {
					stat: async () => ({ size: content.length, mtime: 1 }),
					readFile: async () => Buffer.from(content)
				}
			}
		};

		const { registerCopySelectedCommand } = proxyquireNoCallThru("../../commands/copySelected", {
			vscode: vscodeMock,
			// Each file is individually valid (under MAX_PREVIEW_BYTES) and fits the budget alone,
			// but all three together exceed it.
			"../constants": { MAX_PREVIEW_BYTES: 1024, MAX_COPY_PAYLOAD_CHARS: 300 },
			"../tree/FileTreeProvider": {},
			"../services/tokenCounter": { countTokens: async () => 1 },
			"../utils/binary": { isBinary: async () => false }
		}) as typeof import("../../commands/copySelected");

		registerCopySelectedCommand(
			{ subscriptions: [] } as never,
			{} as never,
			async () => files
		);
		assert.ok(handler);
		await handler!();

		assert.strictEqual(clipboardWrites, 0, "clipboard should not be written");
		assert.strictEqual(infos.length, 0);
		assert.strictEqual(warnings.length, 1);
		assert.match(warnings[0], /too large to copy/);
	});
});
