import * as assert from "assert";
import * as path from "path";
import * as os from "os";
import * as fs from "fs/promises";
import proxyquire = require("proxyquire");
import type * as vscode from "vscode";
import ignore from "ignore";
import { createMockUri, createVsCodeMock } from "../mocks";

const proxyquireNoCallThru = proxyquire.noCallThru();
const vscodeMock = createVsCodeMock();
const { collectFiles } = proxyquireNoCallThru("../../services/fileCollector", {
	vscode: vscodeMock
}) as typeof import("../../services/fileCollector");
const { isBinary } = proxyquireNoCallThru("../../utils/binary", {
	vscode: vscodeMock
}) as typeof import("../../utils/binary");

suite("utils helpers", () => {
	let tempRoot: string;
	const toUri = (target: string): vscode.Uri => createMockUri(target);

	suiteSetup(async () => {
		tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "context-craft-"));
	});

	suiteTeardown(async () => {
		await fs.rm(tempRoot, { recursive: true, force: true });
	});

	setup(async () => {
		await fs.rm(tempRoot, { recursive: true, force: true });
		await fs.mkdir(tempRoot, { recursive: true });
	});

	teardown(async () => {
		await fs.rm(tempRoot, { recursive: true, force: true });
	});

	test("collectFiles() respects ignore rules", async function () {
		this.timeout(3000);
		const subDir: string = path.join(tempRoot, "subdir");
		await fs.mkdir(subDir);
		
		const included: string = path.join(subDir, "included.txt");
		const ignored: string   = path.join(subDir, "ignored.txt");

		await fs.writeFile(included, "hello");
		await fs.writeFile(ignored, "good-bye");

		const ignoreParser = ignore().add("ignored.txt");
		const collected: string[] = await collectFiles(
			toUri(subDir),
			ignoreParser,
			toUri(tempRoot)
		);

		assert.deepStrictEqual(collected, [included]);
	});

	test("isBinary() detects NUL bytes", async function () {
		this.timeout(3000);
		const textFile: string   = path.join(tempRoot, "plain.txt");
		const binaryFile: string = path.join(tempRoot, "binary.bin");

		await fs.writeFile(textFile,  Buffer.from("just ascii"));
		await fs.writeFile(binaryFile, Buffer.from([0, 1, 2, 3, 4]));

		assert.strictEqual(await isBinary(textFile),  false, "ascii file mis-classified");
		assert.strictEqual(await isBinary(binaryFile), true,  "binary file mis-classified");
	});

	test("isBinary() reads at most 512 bytes and closes the handle", async function () {
		this.timeout(3000);
		const requestedLengths: number[] = [];
		let closeCount = 0;
		const fsStub = {
			open: async () => ({
				read: async (buffer: Buffer, offset: number, length: number, position: number) => {
					requestedLengths.push(length);
					assert.strictEqual(offset, 0);
					assert.strictEqual(position, 0);
					buffer.fill(0x61, offset, offset + length);
					buffer[length - 1] = 0;
					return { bytesRead: length, buffer };
				},
				close: async () => { closeCount++; }
			})
		};
		const { isBinary: isBinaryWithStub } = proxyquireNoCallThru("../../utils/binary", {
			vscode: vscodeMock,
			"fs/promises": fsStub
		}) as typeof import("../../utils/binary");

		const result = await isBinaryWithStub(path.join(tempRoot, "huge-file.bin"));

		assert.strictEqual(result, true, "NUL byte in prefix not detected");
		assert.deepStrictEqual(requestedLengths, [512]);
		assert.strictEqual(closeCount, 1, "file handle was not closed");
	});

	test("isBinary() does not cache a failed read", async function () {
		this.timeout(3000);
		let openCount = 0;
		const fsStub = {
			open: async () => {
				openCount++;
				if (openCount === 1) {
					throw new Error("EBUSY");
				}
				return {
					read: async (buffer: Buffer, offset: number, length: number) => {
						const text = Buffer.from("plain text");
						text.copy(buffer, offset);
						return { bytesRead: Math.min(text.length, length), buffer };
					},
					close: async () => { /* noop */ }
				};
			}
		};
		const vscodeStub = {
			...vscodeMock,
			workspace: {
				...vscodeMock.workspace,
				fs: { ...vscodeMock.workspace.fs, stat: async () => ({ mtime: 42, size: 10 }) }
			}
		};
		const { isBinary: isBinaryWithStub } = proxyquireNoCallThru("../../utils/binary", {
			vscode: vscodeStub,
			"fs/promises": fsStub
		}) as typeof import("../../utils/binary");
		const target = path.join(tempRoot, "flaky.txt");

		assert.strictEqual(await isBinaryWithStub(target), true, "failed read should be treated as binary");
		assert.strictEqual(await isBinaryWithStub(target), false, "recovered read should be re-evaluated");
		assert.strictEqual(openCount, 2, "second call should attempt the read again");
	});

	test("isBinary() re-evaluates when size changes but mtime is preserved", async function () {
		this.timeout(3000);
		let openCount = 0;
		const fsStub = {
			open: async () => {
				openCount++;
				const content = openCount === 1 ? Buffer.from("plain text") : Buffer.from([0x61, 0, 0x62]);
				return {
					read: async (buffer: Buffer, offset: number, length: number) => {
						content.copy(buffer, offset);
						return { bytesRead: Math.min(content.length, length), buffer };
					},
					close: async () => { /* noop */ }
				};
			}
		};
		let statSize = 10;
		const vscodeStub = {
			...vscodeMock,
			workspace: {
				...vscodeMock.workspace,
				fs: { ...vscodeMock.workspace.fs, stat: async () => ({ mtime: 42, size: statSize }) }
			}
		};
		const { isBinary: isBinaryWithStub } = proxyquireNoCallThru("../../utils/binary", {
			vscode: vscodeStub,
			"fs/promises": fsStub
		}) as typeof import("../../utils/binary");
		const target = path.join(tempRoot, "replaced.txt");

		assert.strictEqual(await isBinaryWithStub(target), false, "initial text file mis-classified");
		statSize = 3;
		assert.strictEqual(await isBinaryWithStub(target), true, "replacement with different size should be re-evaluated");
		assert.strictEqual(openCount, 2, "second call should reread the file");
	});

	test("collectFiles() handles deep directory nesting with ignore rules", async function () {
		this.timeout(3000);
		const nestedDir = path.join(tempRoot, "nested", "a", "b");
		await fs.mkdir(nestedDir, { recursive: true });
		
		const deepFile = path.join(nestedDir, "c.txt");
		await fs.writeFile(deepFile, "deep content");

		const ignoreParser = ignore().add("nested/");
		const collected: string[] = await collectFiles(
			toUri(nestedDir),
			ignoreParser,
			toUri(tempRoot)
		);

		assert.deepStrictEqual(collected, [], "nested directory should be ignored");
	});

	test("collectFiles() traverses directories deeper than the fsLimit concurrency", async function () {
		this.timeout(3000);
		let currentDir = tempRoot;
		const depth = 30;
		for (let i = 0; i < depth; i++) {
			currentDir = path.join(currentDir, `level-${i}`);
			await fs.mkdir(currentDir);
		}

		const deepFile = path.join(currentDir, "deep.txt");
		await fs.writeFile(deepFile, "deep content");

		const collected: string[] = await collectFiles(
			toUri(tempRoot),
			ignore(),
			toUri(tempRoot)
		);

		assert.ok(collected.includes(deepFile), "deeply nested file should be collected");
	});

	test("collectFiles() skips symbolic-link directories instead of emitting them as files", async function () {
		this.timeout(3000);
		const linkedDir = path.join(tempRoot, "linked");
		await fs.mkdir(linkedDir);
		await fs.writeFile(path.join(linkedDir, "inner.txt"), "inner");
		const regular = path.join(tempRoot, "regular.txt");
		await fs.writeFile(regular, "regular");

		const baseMock = createVsCodeMock();
		const baseFs = baseMock.workspace.fs;
		const linkMock = createVsCodeMock({
			fsOverrides: {
				stat: async (uri: vscode.Uri) => {
					const result = await baseFs.stat(uri);
					if (uri.fsPath === path.resolve(linkedDir)) {
						return { ...result, type: baseMock.FileType.Directory | baseMock.FileType.SymbolicLink };
					}
					return result;
				}
			}
		});
		const { collectFiles: collectWithLinks } = proxyquireNoCallThru("../../services/fileCollector", {
			vscode: linkMock
		}) as typeof import("../../services/fileCollector");

		const collected: string[] = await collectWithLinks(toUri(tempRoot), ignore(), toUri(tempRoot));

		assert.deepStrictEqual(collected, [path.resolve(regular)]);
	});
});
