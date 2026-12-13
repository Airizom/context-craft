import * as assert from "assert";
import * as path from "path";
import ignore from "ignore";
import proxyquire = require("proxyquire");
import type * as vscode from "vscode";
import { MAX_COLLECTED_FILES } from "../../constants";
import { createMockUri, createVsCodeMock } from "../mocks";

const load = proxyquire.noCallThru();
const root = path.resolve("/workspace");
const uri = (name: string) => createMockUri(path.join(root, name));
const stat = (type: vscode.FileType) => ({ type, ctime: 1, mtime: 1, size: 3 });

suite("File scan work limits", () => {
	test("a full selection fits both caches and reuses metadata for binary checks", async () => {
		let stats = 0;
		let reads = 0;
		let probes = 0;
		let encodes = 0;
		const mock = createVsCodeMock({
			fsOverrides: {
				stat: async () => { stats++; return stat(1); },
				readFile: async () => { reads++; return Buffer.from("abc"); }
			}
		});
		const binary = load("../../utils/binary", {
			vscode: mock,
			"fs/promises": {
				open: async () => {
					probes++;
					return { read: async () => ({ bytesRead: 0 }), close: async () => {} };
				}
			}
		}) as typeof import("../../utils/binary");
		const { countTokens } = load("../../services/tokenCounter", {
			vscode: mock,
			"../utils/binary": binary,
			"./tokenizer": { tokenize: async () => { encodes++; return 1; } }
		}) as typeof import("../../services/tokenCounter");
		const paths = Array.from({ length: MAX_COLLECTED_FILES }, (_, i) => uri(String(i)).fsPath);
		assert.strictEqual(await countTokens(paths), paths.length);
		assert.strictEqual(await countTokens(paths), paths.length);
		assert.strictEqual(stats, paths.length * 2);
		assert.strictEqual(reads, paths.length);
		assert.strictEqual(encodes, paths.length);
		for (const file of paths) {
			assert.strictEqual(await binary.isBinary(file, stat(1)), false);
		}
		assert.strictEqual(probes, paths.length);
	});

	test("reuses regular file types, verifies ambiguous entries and stops in depth-first order", async () => {
		const inspected: string[] = [];
		const mock = createVsCodeMock({
			workspaceFolders: [root],
			fsOverrides: {
				readDirectory: async dir => dir.fsPath === root
					? [["regular", 1], ["dir", 2], ["ignored", 1], ["unknown", 0], ["last", 1]]
					: [["inner", 1]],
				stat: async entry => {
					inspected.push(entry.fsPath);
					return stat(entry.fsPath === uri("unknown").fsPath ? 1 : 2);
				}
			}
		});
		const { collectFiles } = load("../../services/fileCollector", { vscode: mock }) as typeof import("../../services/fileCollector");
		const files = await collectFiles(uri(""), ignore().add("ignored"), uri(""), undefined, 3);
		assert.deepStrictEqual(files, ["regular", "dir/inner", "unknown"].map(name => uri(name).fsPath));
		assert.deepStrictEqual(inspected, ["", "dir", "unknown"].map(name => uri(name).fsPath));
	});

	test("bounds direct selection stats and stops scheduling batches after cancellation", async () => {
		const controller = new AbortController();
		const selections = Array.from({ length: 100 }, (_, i) => uri(String(i)));
		let calls = 0;
		const mock = createVsCodeMock({
			fsOverrides: { stat: async () => {
				calls++;
				await Promise.resolve();
				controller.abort();
				return stat(1);
			} }
		});
		const { collectFiles } = load("../../services/fileCollector", { vscode: mock }) as typeof import("../../services/fileCollector");
		assert.deepStrictEqual(await collectFiles(selections, ignore(), uri(""), controller.signal), []);
		assert.ok(calls > 1 && calls <= 24);
	});
});
