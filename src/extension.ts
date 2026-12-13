import * as vscode from "vscode";
import { registerCommands } from "./commands";
import { updateSelectedPaths } from "./commands/commandUtils";
import { createCheckboxHandler } from "./app/checkboxHandler";
import { createRefreshController } from "./app/refreshController";
import { createStatusUi } from "./app/statusUi";
import { registerTreeViewFocus } from "./app/treeViewFocus";
import { STATE_KEY_SELECTED } from "./constants";
import { toggleSelections } from "./selection/selectionLogic";
import { pruneSelectionsOutsideWorkspace, resolveSelectedFiles } from "./selection/selectionResolver";
import { ignoreParserCache } from "./services/ignoreParser";
import { disposeTokenizer } from "./services/tokenizer";
import { countTokens } from "./services/tokenCounter";
import { FileTreeProvider } from "./tree/FileTreeProvider";

export async function activate(context: vscode.ExtensionContext): Promise<void> {
	let scheduleWatcherRefresh: (recount: boolean) => void = () => {};

	const persisted: string[] =
		context.workspaceState.get<string[]>(STATE_KEY_SELECTED) ?? [];
	const fileTreeProvider = new FileTreeProvider(
		new Set(persisted),
		context,
		recount => scheduleWatcherRefresh(recount),
		(root, relative) => ignoreParserCache.get(root)?.parser.ignores(relative) ?? false
	);

	const treeView = vscode.window.createTreeView("contextCraftFileBrowser", {
		treeDataProvider: fileTreeProvider,
		showCollapseAll: true,
		canSelectMany: true,
		manageCheckboxStateManually: true
	});
	context.subscriptions.push(treeView);

	const statusUi = createStatusUi(context, treeView);
	const refreshController = createRefreshController({
		fileTreeProvider,
		resolveSelectedFiles,
		countTokens,
		statusUi,
		pruneSelectionsOutsideWorkspace,
		persistSelections: () => updateSelectedPaths(context, fileTreeProvider)
	});
	scheduleWatcherRefresh = refreshController.scheduleWatcherRefresh;
	context.subscriptions.push(refreshController);

	registerCommands(context, {
		fileTreeProvider,
		resolveSelectedFiles,
		refresh: refreshController.debouncedRefreshAndUpdate
	});

	const handleCheckboxChange = createCheckboxHandler({
		provider: fileTreeProvider,
		checkedState: vscode.TreeItemCheckboxState.Checked,
		toggleSelections,
		persistSelections: () => updateSelectedPaths(context, fileTreeProvider),
		refresh: () => refreshController.refreshAndUpdate(),
		getSelectionSize: () => fileTreeProvider.checkedPaths.size
	});
	const checkboxDisposable = treeView.onDidChangeCheckboxState(handleCheckboxChange);
	context.subscriptions.push(checkboxDisposable);

	registerTreeViewFocus(context, treeView);

	refreshController.debouncedRefreshAndUpdate();

	context.subscriptions.push(
		vscode.workspace.onDidChangeWorkspaceFolders(event => {
			for (const folder of event.removed) {
				ignoreParserCache.delete(folder.uri.fsPath);
			}
			// A directory may have moved between a cached listing and the top level.
			fileTreeProvider.invalidateFileSystemCache();
			void refreshController.handleWorkspaceFoldersChanged();
		})
	);
}

export function deactivate(): void {
	disposeTokenizer();
}
