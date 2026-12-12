import * as vscode from "vscode";
import { FileTreeProvider } from "../tree/FileTreeProvider";
import { STATE_KEY_SELECTED } from "../constants";
import { beginBulkSelection } from "./bulkSelection";

export function registerUnselectAllCommand(
    context: vscode.ExtensionContext,
    fileTreeProvider: FileTreeProvider,
    debouncedRefreshAndUpdate: () => void
): void {
    context.subscriptions.push(
        vscode.commands.registerCommand("contextCraft.unselectAll", async () => {
            beginBulkSelection(fileTreeProvider);
            fileTreeProvider.checkedPaths.clear();
            await context.workspaceState.update(STATE_KEY_SELECTED, []);
            debouncedRefreshAndUpdate();
        })
    );
} 