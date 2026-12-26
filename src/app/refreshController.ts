import * as vscode from "vscode";
import { debounce } from "../utils/debounce";
import type { FileTreeProvider } from "../tree/FileTreeProvider";
import type { StatusUi } from "./statusUi";

export interface RefreshController extends vscode.Disposable {
	scheduleWatcherRefresh: (recount: boolean, changedFile?: string, parent?: vscode.Uri) => void;
	refreshAndUpdate: () => Promise<void>;
	debouncedRefreshAndUpdate: () => void;
	handleWorkspaceFoldersChanged: () => Promise<void>;
}

export interface RefreshControllerOptions {
	fileTreeProvider: FileTreeProvider;
	resolveSelectedFiles: typeof import("../selection/selectionResolver").resolveSelectedFiles;
	countTokens: typeof import("../services/tokenCounter").countTokens;
	statusUi: StatusUi;
	pruneSelectionsOutsideWorkspace: (fileTreeProvider: FileTreeProvider) => boolean;
	persistSelections: () => Promise<void>;
}

export function createRefreshController(options: RefreshControllerOptions): RefreshController {
	const { fileTreeProvider, resolveSelectedFiles, countTokens, statusUi } = options;
	let currentAbort: AbortController | undefined;
	let disposed = false;
	let updating = false;
	let contributions = new Map<string, number | undefined>();
	let total = 0;
	let missing = 0;
	const dirty = new Set<string>();
	const parents = new Set<vscode.Uri>();
	let refreshAll = false;

	function flushTree() {
		if (refreshAll) {
			fileTreeProvider.refresh();
		} else if (parents.size) {
			fileTreeProvider.refreshMany([...parents]);
		}
		parents.clear();
		refreshAll = false;
	}
	const refreshTree = debounce(flushTree, 200);

	// Only update a completed snapshot. Keep events arriving during a scan for
	// the next pass, including a second save of the same file.
	const recountChanges = debounce(async () => {
		const signal = currentAbort?.signal;
		if (!signal || signal.aborted || !dirty.size) {
			return;
		}
		updating = true;
		const files = [...dirty];
		dirty.clear();
		const updates = new Map<string, number | undefined>();
		try {
			const tokens = await countTokens(files, signal, { contributions: updates, forceRead: true });
			if (signal.aborted) {
				return;
			}
			for (const [file, count] of updates) {
				const previous = contributions.get(file);
				total -= previous ?? 0;
				missing += Number(count === undefined) - Number(previous === undefined);
				contributions.set(file, count);
			}
			total += tokens;
			statusUi.updateCounts(contributions.size, total, missing);
		} catch (error) {
			if (!signal.aborted) {
				console.error("[ContextCraft] Incremental recount failed", error);
				debouncedRefreshAndUpdate();
			}
		} finally {
			finishUpdate(signal);
		}
	}, 200);

	function finishUpdate(signal: AbortSignal) {
		if (!signal.aborted) {
			updating = false;
			if (dirty.size) {
				recountChanges();
			}
		}
	}

	function cancelScan() {
		currentAbort?.abort();
		recountChanges.cancel();
		updating = false;
		dirty.clear();
		contributions = new Map();
	}

	const runFullScan = async () => {
		if (disposed) {
			return;
		}
		fullScan.cancel();
		refreshTree.cancel();
		cancelScan();
		flushTree();
		if (!vscode.workspace.workspaceFolders?.length) {
			statusUi.setNoWorkspace();
			return;
		}
		currentAbort = new AbortController();
		const { signal } = currentAbort;
		const checked = fileTreeProvider.checkedPaths.size;
		statusUi.setCalculating(checked ? `${checked} selected` : undefined);
		try {
			const metadata = new Map<string, vscode.FileStat>();
			const files = await resolveSelectedFiles(fileTreeProvider, metadata, signal);
			if (signal.aborted) {
				return;
			}
			// Once membership is known, queue saves during the initial count
			// instead of repeatedly starting traversal from scratch.
			updating = true;
			for (const file of files) {
				contributions.set(file, 0);
			}
			const tokens = await countTokens(files, signal, { metadata, contributions });
			if (signal.aborted) {
				return;
			}
			total = tokens;
			missing = 0;
			for (const count of contributions.values()) {
				if (count === undefined) {
					missing++;
				}
			}
			statusUi.updateCounts(files.length, total, missing);
		} catch (error) {
			if (!signal.aborted) {
				console.error("[ContextCraft] Refresh failed", error);
				cancelScan();
				statusUi.setError();
			}
		} finally {
			finishUpdate(signal);
		}
	};
	const fullScan = debounce(runFullScan, 200);
	function debouncedRefreshAndUpdate() {
		refreshAll = true;
		cancelScan();
		fullScan();
	}

	return {
		refreshAndUpdate() {
			refreshAll = true;
			return runFullScan();
		},
		debouncedRefreshAndUpdate,
		scheduleWatcherRefresh(recount, changedFile, parent) {
			if (disposed) {
				return;
			}
			if (changedFile && contributions.has(changedFile)) {
				dirty.add(changedFile);
				if (!updating) {
					recountChanges();
				}
				return;
			}
			if (!changedFile) {
				if (!parent || parents.size >= 32) {
					refreshAll = true;
				} else {
					parents.add(parent);
				}
			}
			if (recount) {
				cancelScan();
				fullScan();
			} else {
				refreshTree();
			}
		},
		dispose() {
			disposed = true;
			refreshTree.cancel();
			fullScan.cancel();
			cancelScan();
		},
		async handleWorkspaceFoldersChanged() {
			cancelScan();
			try {
				if (options.pruneSelectionsOutsideWorkspace(fileTreeProvider)) {
					await options.persistSelections();
				}
			} catch (error) {
				console.error("[ContextCraft] Failed to persist pruned selections", error);
			} finally {
				debouncedRefreshAndUpdate();
			}
		}
	};
}
