import * as assert from "assert";
import { execSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

interface PackageJson {
	scripts: Record<string, string>;
}

const repoRoot: string = path.resolve(__dirname, "..", "..", "..");

function readScripts(): Record<string, string> {
	const raw: string = fs.readFileSync(path.join(repoRoot, "package.json"), "utf8");
	return (JSON.parse(raw) as PackageJson).scripts;
}

suite("package build scripts", () => {
	test("build:tests clears compiled tests before compiling", () => {
		const scripts: Record<string, string> = readScripts();
		const buildTests: string = scripts["build:tests"];
		const cleanIndex: number = buildTests.indexOf("npm run clean:tests");
		const compileIndex: number = buildTests.indexOf("npm run compile");
		assert.ok(cleanIndex >= 0, "build:tests should run clean:tests");
		assert.ok(compileIndex > cleanIndex, "clean:tests should run before compile");
	});

	test("clean:tests removes stale compiled tests but keeps other output", () => {
		const scripts: Record<string, string> = readScripts();
		const tempRoot: string = fs.mkdtempSync(path.join(os.tmpdir(), "context-craft-clean-"));
		try {
			const staleTest: string = path.join(tempRoot, "out", "test", "suite", "removed.test.js");
			const extensionOutput: string = path.join(tempRoot, "out", "extension.js");
			fs.mkdirSync(path.dirname(staleTest), { recursive: true });
			fs.writeFileSync(staleTest, "");
			fs.writeFileSync(extensionOutput, "");

			execSync(scripts["clean:tests"], { cwd: tempRoot, stdio: "pipe" });

			assert.strictEqual(fs.existsSync(path.join(tempRoot, "out", "test")), false);
			assert.strictEqual(fs.existsSync(extensionOutput), true);

			// Running again with nothing to remove must not fail.
			execSync(scripts["clean:tests"], { cwd: tempRoot, stdio: "pipe" });
		} finally {
			fs.rmSync(tempRoot, { recursive: true, force: true });
		}
	});
});
