import * as assert from "assert";
import * as path from "path";
import { createVsCodeMock } from "../mocks";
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
			"../services/tokenCounter": { countTextTokens: async () => 1 },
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

	test("shares one stat and one text read per file, preserves order and excludes placeholders from tokens", async () => {
		const root = path.resolve("/workspace");
		const names = ["a.txt", "b.bin", "c.big", "d.txt"];
		const files = names.map(name => path.join(root, name));
		const stats: string[] = [];
		const reads: string[] = [];
		let failEstimate = false;
		const counted: string[] = [];
		const messages: string[] = [];
		const metadata = { size: 20, mtime: 1, ctime: 1, type: 1 };
		let handler!: () => Promise<void>;
		let clipboard = "";
		const mock = createVsCodeMock({
			workspaceFolders: [root],
			fsOverrides: {
				stat: async uri => {
					stats.push(uri.fsPath);
					return uri.fsPath === files[2] ? { ...metadata, size: 200001 } : metadata;
				},
				readFile: async uri => {
					reads.push(uri.fsPath);
					if (uri.fsPath === files[0]) {
						await new Promise(resolve => setImmediate(resolve));
					}
					return Buffer.from(path.basename(uri.fsPath) + " ]]>");
				}
			}
		});
		const { registerCopySelectedCommand } = proxyquireNoCallThru("../../commands/copySelected", {
			vscode: {
				...mock,
				commands: { registerCommand: (_: string, fn: typeof handler) => { handler = fn; } },
				env: { clipboard: { writeText: async (xml: string) => { clipboard = xml; } } },
				window: { showInformationMessage: (message: string) => messages.push(message) }
			},
			"../services/tokenCounter": { countTextTokens: async (_: string, info: unknown, text: string) => {
				assert.strictEqual(info, metadata);
				if (failEstimate) {
					throw new Error("Tokenizer unavailable");
				}
				counted.push(text);
				return 3;
			} },
			"../utils/binary": { isBinary: async (file: string, info: unknown) => {
				assert.strictEqual(info, metadata);
				return file === files[1];
			} }
		}) as typeof import("../../commands/copySelected");
		registerCopySelectedCommand({ subscriptions: [] } as never, {} as never, async () => [...files].reverse());
		await handler();
		assert.deepStrictEqual(stats, files);
		assert.deepStrictEqual(reads, [files[0], files[3]]);
		assert.deepStrictEqual(counted.sort(), ["a.txt ]]>", "d.txt ]]>"]);
		assert.deepStrictEqual([...clipboard.matchAll(/<file name="([^"]+)"/g)].map(m => m[1]), names);
		assert.match(clipboard, /b.bin" binary="true"/);
		assert.match(clipboard, /c.big" truncated="true"/);
		assert.match(messages[0], /6 estimated content tokens/);

		const expected = clipboard;
		clipboard = "";
		failEstimate = true;
		await handler();
		assert.strictEqual(clipboard, expected);
		assert.match(messages[1], /token estimate unavailable/);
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
			"../services/tokenCounter": { countTextTokens: async () => 1 },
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
