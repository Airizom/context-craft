import * as assert from "assert";
import * as path from "path";
import * as os from "os";
import * as fs from "fs/promises";
import proxyquire = require("proxyquire");
import type * as vscode from "vscode";
import ignore from "ignore";
import { isBinary } from "../../utils/binary";
import { createMockUri, createVsCodeMock } from "../mocks";

const proxyquireNoCallThru = proxyquire.noCallThru();
const vscodeMock = createVsCodeMock();
const { collectFiles } = proxyquireNoCallThru("../../services/fileCollector", {
	vscode: vscodeMock
}) as typeof import("../../services/fileCollector");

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

	test("binary detection inspects only the first 512 bytes of the exact view", () => {
		const bytes = Buffer.alloc(515, 65);
		bytes[0] = bytes[513] = 0;
		assert.strictEqual(isBinary(bytes.subarray(1)), false);
		bytes[512] = 0;
		assert.strictEqual(isBinary(bytes.subarray(1)), true);
		assert.strictEqual(isBinary(Buffer.alloc(0)), false);
		assert.strictEqual(isBinary(Buffer.from([0])), true);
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
