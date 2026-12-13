import * as assert from "assert";
import * as path from "path";
import * as os from "os";
import * as fs from "fs/promises";
import proxyquire = require("proxyquire");
import { encode } from "gpt-tokenizer/encoding/cl100k_base";
import { createVsCodeMock } from "../mocks";

const proxyquireNoCallThru = proxyquire.noCallThru();
const vscodeMock = createVsCodeMock();
const asyncLimitModule = proxyquireNoCallThru("../../utils/asyncLimit", {}) as typeof import("../../utils/asyncLimit");
const cacheModule = proxyquireNoCallThru("../../utils/cache", {}) as typeof import("../../utils/cache");
const binaryModule = proxyquireNoCallThru("../../utils/binary", {
	vscode: vscodeMock
}) as typeof import("../../utils/binary");
const { countTokens } = proxyquireNoCallThru("../../services/tokenCounter", {
	vscode: vscodeMock,
	"../utils/asyncLimit": asyncLimitModule,
	"../utils/binary": binaryModule,
	"../utils/cache": cacheModule
}) as typeof import("../../services/tokenCounter");

suite("countTokens()", () => {
	let tempRoot: string;
	let tempFile: string;

	suiteSetup(async () => {
		tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "context-craft-"));
	});

	suiteTeardown(async () => {
		await fs.rm(tempRoot, { recursive: true, force: true });
	});

	setup(async () => {
		await fs.rm(tempRoot, { recursive: true, force: true });
		await fs.mkdir(tempRoot, { recursive: true });
		tempFile = path.join(tempRoot, "sample.txt");
		await fs.writeFile(tempFile, "Hello world – token test");
	});

	test("returns the same value as the reference tokenizer for a small text file", async function () {
		this.timeout(3000);
		const expectedTokenCount: number = encode("Hello world – token test").length;
		const actualTokenCount: number   = await countTokens([tempFile]);

		assert.strictEqual(actualTokenCount, expectedTokenCount);
	});

	test("counts tokenizer control markers in file contents as plain text", async function () {
		this.timeout(3000);
		const markerFile: string = path.join(tempRoot, "marker.txt");
		const content = "Docs mention <|endoftext|> as a marker.";
		await fs.writeFile(markerFile, content);

		const expectedTokenCount: number = encode(content, { disallowedSpecial: new Set() }).length;
		const actualTokenCount: number = await countTokens([markerFile]);

		assert.ok(expectedTokenCount > 0);
		assert.strictEqual(actualTokenCount, expectedTokenCount);
	});

	test("a tokenizer failure skips only that file and is retried on the next scan", async () => {
		const other = path.join(tempRoot, "other.txt");
		await fs.writeFile(other, "other");
		let attempts = 0;
		const { countTokens: scan } = proxyquireNoCallThru("../../services/tokenCounter", {
			vscode: vscodeMock,
			"../utils/binary": binaryModule,
			"./tokenizer": {
				tokenize: async (text: string) => {
					if (text === "other" && ++attempts === 1) {
						throw new Error("Tokenizer failed");
					}
					return 3;
				}
			}
		}) as typeof import("../../services/tokenCounter");

		assert.strictEqual(await scan([other, tempFile]), 3);
		assert.strictEqual(await scan([other, tempFile]), 6);
		assert.strictEqual(attempts, 2);
	});

	test("caches results until the file changes", async function () {
		this.timeout(3000);
		const cacheFile: string = path.join(tempRoot, "cache-probe.txt");
		const initialContent = "Hello world – token test";
		const updatedContent = "A much longer replacement sentence with many more tokens than before.";
		await fs.writeFile(cacheFile, initialContent);

		const workspaceFs = vscodeMock.workspace.fs as unknown as { readFile: (uri: { fsPath: string }) => Promise<Uint8Array> };
		const originalReadFile = workspaceFs.readFile;
		let reads = 0;
		workspaceFs.readFile = async (uri) => {
			if (uri.fsPath === path.resolve(cacheFile)) {
				reads++;
			}
			return originalReadFile.call(workspaceFs, uri);
		};

		try {
			const first: number = await countTokens([cacheFile]);
			assert.strictEqual(first, encode(initialContent).length);
			assert.strictEqual(reads, 1, "first count should read the file");

			const second: number = await countTokens([cacheFile]);
			assert.strictEqual(second, first);
			assert.strictEqual(reads, 1, "unchanged file should be served from cache without a read");

			await fs.writeFile(cacheFile, updatedContent);
			const { mtimeMs } = await fs.stat(cacheFile);
			const bumped = (mtimeMs + 5000) / 1000;
			await fs.utimes(cacheFile, bumped, bumped);

			const third: number = await countTokens([cacheFile]);
			assert.strictEqual(reads, 2, "changed file should be read again");
			assert.notStrictEqual(encode(updatedContent).length, first);
			assert.strictEqual(third, encode(updatedContent).length, "count should reflect updated content");
		} finally {
			workspaceFs.readFile = originalReadFile;
		}
	});

	test("returns 0 for oversized files", async function () {
		this.timeout(3000);
		const largeFile: string = path.join(tempRoot, "large.txt");

		const largeContent = "x".repeat(210 * 1024);
		await fs.writeFile(largeFile, largeContent);

		const tokenCount: number = await countTokens([largeFile]);
		assert.strictEqual(tokenCount, 0, "oversized file should return 0 tokens");
	});

	test("returns 0 for binary files", async function () {
		this.timeout(3000);
		const binaryFile: string = path.join(tempRoot, "binary.bin");
		
		const binaryContent = Buffer.from([0, 1, 2, 3, 4]);
		await fs.writeFile(binaryFile, binaryContent);

		const tokenCount: number = await countTokens([binaryFile]);
		assert.strictEqual(tokenCount, 0, "binary file should return 0 tokens");
	});

	test("aborts processing when the AbortSignal fires", async function () {
		this.timeout(3000);
		const anotherFile: string = path.join(tempRoot, "another.txt");
		await fs.writeFile(anotherFile, "Some other content");

		const controller = new AbortController();
		const pending = countTokens([tempFile, anotherFile], controller.signal);
		controller.abort();
		const total: number = await pending;

		assert.strictEqual(total, 0, "aborted requests should short-circuit");

		const followUp = await countTokens([tempFile]);
		assert.ok(followUp > 0, "subsequent requests should still work after abort");
	});

	test("returns 0 when aborted while a file read is pending after another file finished", async function () {
		this.timeout(3000);
		const slowFile: string = path.join(tempRoot, "slow.txt");
		const fastFile: string = path.join(tempRoot, "fast.txt");
		await fs.writeFile(slowFile, "Slow file content");
		await fs.writeFile(fastFile, "Fast file content");

		const workspaceFs = vscodeMock.workspace.fs as unknown as { readFile: (uri: { fsPath: string }) => Promise<Uint8Array> };
		const originalReadFile = workspaceFs.readFile;
		let releaseSlowRead!: () => void;
		const slowReadGate = new Promise<void>(resolve => { releaseSlowRead = resolve; });
		let markSlowReadStarted!: () => void;
		const slowReadStarted = new Promise<void>(resolve => { markSlowReadStarted = resolve; });
		let markFastReadDone!: () => void;
		const fastReadDone = new Promise<void>(resolve => { markFastReadDone = resolve; });

		workspaceFs.readFile = async (uri) => {
			if (uri.fsPath === path.resolve(slowFile)) {
				markSlowReadStarted();
				await slowReadGate;
				return originalReadFile.call(workspaceFs, uri);
			}
			const result = await originalReadFile.call(workspaceFs, uri);
			if (uri.fsPath === path.resolve(fastFile)) {
				markFastReadDone();
			}
			return result;
		};

		try {
			const controller = new AbortController();
			const pending = countTokens([slowFile, fastFile], controller.signal);
			await Promise.all([slowReadStarted, fastReadDone]);
			// Let the fast worker finish encoding and contribute its count.
			await new Promise(resolve => setImmediate(resolve));
			controller.abort();
			releaseSlowRead();
			const total: number = await pending;
			assert.strictEqual(total, 0, "a request canceled mid-read should return 0");
		} finally {
			workspaceFs.readFile = originalReadFile;
		}

		const slowFollowUp = await countTokens([slowFile]);
		assert.strictEqual(slowFollowUp, encode("Slow file content").length);
	});
});
