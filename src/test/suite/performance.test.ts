import * as assert from "assert";
import { EventEmitter } from "node:events";
import * as sinon from "sinon";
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
	test("a stalled worker is terminated and the next queued job can complete", async () => {
		const clock = sinon.useFakeTimers();
		try {
			let terminations = 0;
			class FakeWorker extends EventEmitter {
				ref() {}
				unref() {}
				terminate() { terminations++; }
				postMessage(text: string) {
					if (text === "ready") {
						this.emit("message", 1);
					}
				}
			}
			const tokenizer = load("../../services/tokenizer", {
				"node:worker_threads": { Worker: FakeWorker }
			}) as typeof import("../../services/tokenizer");
			const failure = assert.rejects(tokenizer.tokenize("stalled"), /timed out/);
			const next = tokenizer.tokenize("ready");
			await clock.tickAsync(5000);
			await failure;
			assert.strictEqual(await next, 1);
			assert.strictEqual(terminations, 1);
			tokenizer.disposeTokenizer();
		} finally {
			clock.restore();
		}
	});

	test("direct selections share metadata and retry failed reads, including same-size saves", async () => {
		let stats = 0;
		let reads = 0;
		const mock = createVsCodeMock({
			workspaceFolders: [root],
			fsOverrides: {
				stat: async () => { stats++; return stat(1); },
				readFile: async () => {
					if (++reads === 1) {
						throw new Error("Transient failure");
					}
					return reads === 2 ? Buffer.from([0, 1, 2]) : Buffer.from("abc");
				}
			}
		});
		const { collectFiles } = load("../../services/fileCollector", { vscode: mock }) as typeof import("../../services/fileCollector");
		const { countTokens, cachedCount, invalidateTokenCount } = load("../../services/tokenCounter", {
			vscode: mock, "./tokenizer": { tokenize: async () => 7 }
		}) as typeof import("../../services/tokenCounter");
		const metadata = new Map<string, vscode.FileStat>();
		const files = await collectFiles(uri("a"), ignore(), uri(""), undefined, 1, metadata);
		const contributions = new Map<string, number | undefined>();
		await countTokens(files, undefined, { metadata, contributions });
		assert.strictEqual(contributions.get(files[0]), undefined);
		assert.strictEqual(cachedCount(files[0], stat(1)), undefined);
		assert.strictEqual(await countTokens(files, undefined, { metadata }), 0);
		assert.strictEqual(cachedCount(files[0], stat(1)), 0);
		assert.strictEqual(cachedCount(files[0], { ...stat(1), size: 4 }), undefined);
		invalidateTokenCount(files[0]);
		assert.strictEqual(await countTokens(files, undefined, { metadata }), 7);
		assert.strictEqual(stats, 1);
		assert.strictEqual(reads, 3);
	});

	test("a full selection fits the token cache and uses a single read for binary checks", async () => {
		let stats = 0;
		let reads = 0;
		let encodes = 0;
		const mock = createVsCodeMock({
			fsOverrides: {
				stat: async () => { stats++; return stat(1); },
				readFile: async () => { reads++; return Buffer.from("abc"); }
			}
		});
		const { countTokens } = load("../../services/tokenCounter", {
			vscode: mock,
			"./tokenizer": { tokenize: async () => { encodes++; return 1; } }
		}) as typeof import("../../services/tokenCounter");
		const paths = Array.from({ length: MAX_COLLECTED_FILES }, (_, i) => uri(String(i)).fsPath);
		assert.strictEqual(await countTokens(paths), paths.length);
		assert.strictEqual(await countTokens(paths), paths.length);
		assert.strictEqual(stats, paths.length * 2);
		assert.strictEqual(reads, paths.length);
		assert.strictEqual(encodes, paths.length);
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
