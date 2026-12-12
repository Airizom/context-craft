import * as assert from "assert";
import { readFileSync } from "fs";
import { resolve } from "path";

suite("Command Palette contributions", () => {
	test("groups every view title command under Context Craft in the palette", () => {
		const { contributes } = JSON.parse(readFileSync(resolve(__dirname, "../../../package.json"), "utf8"));
		for (const { command } of contributes.menus["view/title"]) {
			const entry = contributes.commands.find((item: { command: string }) => item.command === command);
			assert.strictEqual(entry?.category, "Context Craft", command);
		}
	});

	test("hides tree-item commands and preserves their context menu conditions", () => {
		const manifest = JSON.parse(readFileSync(resolve(__dirname, "../../../package.json"), "utf8"));
		const menus = manifest.contributes.menus;
		const view = "view == contextCraftFileBrowser";
		const treeItemConditions = {
			openFile: `viewItem == file && ${view}`,
			openToSide: `viewItem == file && ${view}`,
			revealInOS: view,
			openInTerminal: `viewItem == folder && ${view}`,
			copyPath: view,
			copyRelativePath: view,
			renameFile: view,
			deleteFile: view
		};

		for (const [name, when] of Object.entries(treeItemConditions)) {
			const command = `contextCraft.${name}`;
			const paletteEntry = menus.commandPalette?.find((entry: { command: string }) => entry.command === command);
			const contextEntry = menus["view/item/context"].find((entry: { command: string }) => entry.command === command);
			assert.strictEqual(paletteEntry?.when, "false", command);
			assert.strictEqual(contextEntry?.when, when, command);
		}
	});
});
