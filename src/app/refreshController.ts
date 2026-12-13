import * as vscode from "vscode";
import { debounce } from "../utils/debounce";
import { FileTreeProvider } from "../tree/FileTreeProvider";
import type { StatusUi } from "./statusUi";

export interface RefreshController extends vscode.Disposable {
	scheduleWatcherRefresh: (recount: boolean) => void;
	refreshAndUpdate: () => Promise<void>;
	debouncedRefreshAndUpdate: () => void;
	handleWorkspaceFoldersChanged: () => Promise<void>;
}

export interface RefreshControllerOptions {
	fileTreeProvider: FileTreeProvider;
	resolveSelectedFiles: (fileTree: FileTreeProvider, root?: vscode.Uri, signal?: AbortSignal) => Promise<string[]>;
	countTokens: (paths: string[], signal?: AbortSignal) => Promise<number>;
	statusUi: StatusUi;
	pruneSelectionsOutsideWorkspace: (fileTreeProvider: FileTreeProvider) => boolean;
	persistSelections: () => Promise<void>;
}

export function createRefreshController(options: RefreshControllerOptions): RefreshController {
	const {
		fileTreeProvider,
		resolveSelectedFiles,
		countTokens,
		statusUi,
		pruneSelectionsOutsideWorkspace,
		persistSelections
	} = options;

	let currentAbort: AbortController | undefined;
	let refreshSeq = 0;

	let disposed = false;
	const refreshTree = debounce(() => fileTreeProvider.refresh(), 200);

	const refreshAndUpdate = async () => {
		if (disposed) {
			return;
		}
		refreshTree.cancel();
		debouncedRefreshAndUpdate.cancel();
		const mySeq = ++refreshSeq;
		currentAbort?.abort();
		currentAbort = new AbortController();
		fileTreeProvider.refresh();
		const hasWorkspace = (vscode.workspace.workspaceFolders?.length ?? 0) > 0;
		if (!hasWorkspace) {
			statusUi.setNoWorkspace();
			return;
		}

		const checkedCount = fileTreeProvider.checkedPaths.size;
		console.log(`[ContextCraft] refresh start seq=${mySeq} checked=${checkedCount}`);
		statusUi.setCalculating(checkedCount > 0 ? `${checkedCount} selected` : undefined);
		const signal = currentAbort.signal;
		try {
			const t0 = Date.now();
			const resolvedFiles = await resolveSelectedFiles(fileTreeProvider, undefined, signal);
			if (mySeq !== refreshSeq) {
				return;
			}
			const t1 = Date.now();
			console.log(`[ContextCraft] resolveSelectedFiles seq=${mySeq} files=${resolvedFiles.length} in ${t1 - t0}ms`);
			const filesCount = resolvedFiles.length;
			const t2 = Date.now();
			const tokens = await countTokens(resolvedFiles, signal);
			if (mySeq !== refreshSeq) {
				return;
			}
			const t3 = Date.now();
			console.log(`[ContextCraft] countTokens seq=${mySeq} totalTokens=${tokens} in ${t3 - t2}ms (total ${t3 - t0}ms)`);
			statusUi.updateCounts(filesCount, tokens);
		} catch (error) {
			if (mySeq !== refreshSeq) {
				return;
			}
			console.error(`[ContextCraft] refresh failed seq=${mySeq}`, error);
			statusUi.setError();
		}
	};

	const debouncedRefreshAndUpdate = debounce(refreshAndUpdate, 200);

	const handleWorkspaceFoldersChanged = async () => {
		console.log("[ContextCraft] Workspace folders changed, pruning selections and refreshing tree");
		const selectionsPruned = pruneSelectionsOutsideWorkspace(fileTreeProvider);
		try {
			if (selectionsPruned) {
				await persistSelections();
			}
		} catch (error) {
			// The event listener discards this promise, so report here instead of rejecting.
			console.error("[ContextCraft] failed to persist pruned selections", error);
		} finally {
			// Refresh regardless of persistence outcome.
			debouncedRefreshAndUpdate();
		}
	};

	return {
		refreshAndUpdate,
		debouncedRefreshAndUpdate,
		scheduleWatcherRefresh(recount) {
			// Unrelated tree events must never postpone or cancel a pending count.
			if (recount) {
				debouncedRefreshAndUpdate();
			} else {
				refreshTree();
			}
		},
		dispose() {
			disposed = true;
			refreshSeq++;
			refreshTree.cancel();
			debouncedRefreshAndUpdate.cancel();
			currentAbort?.abort();
		},
		handleWorkspaceFoldersChanged
	};
}
