import ignore from "ignore";
import * as assert from "assert";
import * as path from "path";
import * as os from "os";
import * as fs from "fs/promises";
import proxyquire = require("proxyquire");
import type * as vscode from "vscode";
import { createMockUri, createVsCodeMock } from "../mocks";

const proxyquireNoCallThru = proxyquire.noCallThru();
const vscodeMock = createVsCodeMock();
const { getIgnoreParser, ignoreParserCache } = proxyquireNoCallThru("../../services/ignoreParser", {
	vscode: vscodeMock
}) as typeof import("../../services/ignoreParser");

suite("getIgnoreParser", () => {
	let tempRoot: string;
	let gitignoreFile: string;
	const toUri = (target: string): vscode.Uri => createMockUri(target);

	suiteSetup(async () => {
		tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "context-craft-"));
	});

	suiteTeardown(async () => {
		await fs.rm(tempRoot, { recursive: true, force: true });
	});

	setup(async () => {
		ignoreParserCache.clear();
		await fs.rm(tempRoot, { recursive: true, force: true });
		await fs.mkdir(tempRoot, { recursive: true });
		gitignoreFile = path.join(tempRoot, ".gitignore");
	});

	teardown(async () => {
		await fs.rm(tempRoot, { recursive: true, force: true });
	});

	test("caches parser and refreshes when .gitignore changes", async function () {
		this.timeout(3000);
		await fs.writeFile(gitignoreFile, "*.log\n");
		
		const parser1 = await getIgnoreParser(toUri(tempRoot));
		const parser2 = await getIgnoreParser(toUri(tempRoot));
		
		assert.strictEqual(parser1, parser2, "should return cached parser for same mtime");
		
		await fs.writeFile(gitignoreFile, "*.log\n*.tmp\n");
		const nowSeconds = Date.now() / 1000;
		await fs.utimes(gitignoreFile, nowSeconds, nowSeconds + 1);
		
		const parser3 = await getIgnoreParser(toUri(tempRoot));
		
		assert.notStrictEqual(parser1, parser3, "should return new parser after file change");
		assert.ok(parser3.ignores("test.tmp"), "new parser should include updated rules");
	});

	test("applies default directory exclusions when .gitignore is missing", async function () {
		this.timeout(3000);
		const parser = await getIgnoreParser(toUri(tempRoot));
		assert.strictEqual(parser.ignores("anything.log"), false);
		for (const name of [".git", "node_modules", "out", "dist"]) {
			assert.ok(parser.ignores(`nested/${name}/file.txt`));
		}
	});

	test("combines workspace rules with defaults and keeps Git metadata excluded", async () => {
		await fs.writeFile(gitignoreFile, "*.tmp\n!dist/\n!.git/\n");
		const parser = await getIgnoreParser(toUri(tempRoot));
		assert.ok(parser.ignores("ignored.tmp"));
		assert.ok(parser.ignores(".git/config"));
		assert.ok(parser.ignores("nested/.git"));
		assert.ok(parser.ignores("node_modules/package/index.js"));
		assert.strictEqual(parser.ignores("dist/keep.txt"), false);
	});

	test("rotates the match cache without losing exclusions or rereading rules", async () => {
		let builds = 0;
		const { getIgnoreParser: getParser } = proxyquireNoCallThru("../../services/ignoreParser", {
			vscode: vscodeMock,
			"../constants": { MAX_COLLECTED_FILES: 2 },
			ignore: () => { builds++; return ignore(); }
		}) as typeof import("../../services/ignoreParser");
		await fs.writeFile(gitignoreFile, "*.log\n!dist/\n");
		const parser = await getParser(toUri(tempRoot));
		for (let i = 0; i < 9; i++) {
			assert.ok(parser.ignores(`file${i}.log`));
		}
		assert.strictEqual(builds, 3);
		assert.strictEqual(parser.ignores("dist/file.ts"), false);
		assert.ok(parser.ignores(".git/objects"));
		assert.strictEqual(await getParser(toUri(tempRoot)), parser);
	});

	test("rejects when .gitignore exists but cannot be read", async function () {
		this.timeout(3000);
		await fs.writeFile(gitignoreFile, "*.log\n");
		const workspaceFs = vscodeMock.workspace.fs as unknown as { readFile: (uri: vscode.Uri) => Promise<Uint8Array> };
		const originalReadFile = workspaceFs.readFile;
		workspaceFs.readFile = async () => {
			throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
		};
		try {
			await assert.rejects(getIgnoreParser(toUri(tempRoot)), /permission denied/);
		} finally {
			workspaceFs.readFile = originalReadFile;
		}
		assert.strictEqual(ignoreParserCache.size, 0, "failed loads should not be cached");
	});
});
