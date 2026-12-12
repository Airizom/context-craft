import * as assert from "assert";
import * as path from "path";
import proxyquire = require("proxyquire");

suite("Copy Relative Path", () => {
	test("copies a usable relative path for both workspace roots and children", async () => {
		const root = path.resolve("workspace");
		const written: string[] = [];
		let run!: (uri: { fsPath: string }) => Promise<void>;
		const { registerCopyRelativePathCommand } = proxyquire.noCallThru()("../../commands/copyRelativePath", {
			vscode: {
				commands: { registerCommand: (_id: string, callback: typeof run) => { run = callback; } },
				workspace: { getWorkspaceFolder: () => ({ uri: { fsPath: root } }) },
				env: { clipboard: { writeText: async (value: string) => { written.push(value); } } }
			}
		}) as typeof import("../../commands/copyRelativePath");
		registerCopyRelativePathCommand({ subscriptions: [] } as never);
		await run({ fsPath: root });
		await run({ fsPath: path.join(root, "src", "file.txt") });
		assert.deepStrictEqual(written, [".", path.join("src", "file.txt")]);
	});
});
