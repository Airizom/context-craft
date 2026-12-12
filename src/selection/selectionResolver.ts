import * as vscode from "vscode";
import * as path from "path";
import { MAX_COLLECTED_FILES } from "../constants";
import { getIgnoreParser } from "../services/ignoreParser";
import { collectFiles } from "../services/fileCollector";
import { FileTreeProvider } from "../tree/FileTreeProvider";

const unreadableIgnoreRoots = new Set<string>();

function warnUnreadableIgnoreFile(root: vscode.Uri): void {
	if (unreadableIgnoreRoots.has(root.fsPath)) {
		return;
	}
	unreadableIgnoreRoots.add(root.fsPath);
	void vscode.window.showWarningMessage(
		`Context Craft skipped selected files in ${root.fsPath} because its .gitignore could not be read.`
	);
}

// Drop selections already covered by another selected ancestor so each subtree is collected once.
function dropCoveredSelections(uris: vscode.Uri[]): vscode.Uri[] {
	const paths = new Set(uris.map(uri => uri.fsPath));
	return uris.filter(uri => {
		let current = uri.fsPath;
		let parent = path.dirname(current);
		while (parent !== current) {
			if (paths.has(parent)) {
				return false;
			}
			current = parent;
			parent = path.dirname(current);
		}
		return true;
	});
}

export async function resolveSelectedFiles(
	fileTree: FileTreeProvider,
	_root?: vscode.Uri,
	signal?: AbortSignal
): Promise<string[]> {
	const selections = Array.from(fileTree.checkedPaths);
	console.log(`[ContextCraft] resolveSelectedFiles selections=${selections.length}`);
	const byRoot = new Map<string, { root: vscode.Uri; uris: vscode.Uri[] }>();
	for (const sel of selections) {
		const uri = vscode.Uri.file(sel);
		const ws = vscode.workspace.getWorkspaceFolder(uri);
		if (!ws) {
			continue;
		}
		const key = ws.uri.fsPath;
		if (!byRoot.has(key)) {
			byRoot.set(key, { root: ws.uri, uris: [] });
		}
		byRoot.get(key)!.uris.push(uri);
	}
	// Walk selections in a stable order so the status and clipboard use the same
	// subset when different roots or directories compete for the last slots.
	const counter = { count: 0 };
	const files = new Set<string>();
	for (const group of byRoot.values()) {
		if (signal?.aborted || counter.count >= MAX_COLLECTED_FILES) {
			break;
		}
		let ignoreParser: Awaited<ReturnType<typeof getIgnoreParser>>;
		try {
			ignoreParser = await getIgnoreParser(group.root);
			unreadableIgnoreRoots.delete(group.root.fsPath);
		} catch (error) {
			console.error(`[ContextCraft] skipping selections under ${group.root.fsPath}: .gitignore could not be read`, error);
			warnUnreadableIgnoreFile(group.root);
			continue;
		}

		for (const uri of dropCoveredSelections(group.uris)) {
			if (signal?.aborted || counter.count >= MAX_COLLECTED_FILES) {
				break;
			}
			try {
				const collected = await collectFiles(uri, ignoreParser, group.root, signal, MAX_COLLECTED_FILES, counter);
				for (const file of collected) {
					files.add(file);
				}
			} catch (error) {
				console.error("[ContextCraft] collectFiles failed for selection", uri.fsPath, error);
			}
		}
	}
	if (counter.count >= MAX_COLLECTED_FILES) {
		console.warn(`[ContextCraft] traversal reached the selection limit of ${MAX_COLLECTED_FILES} files`);
	}
	return Array.from(files);
}

export function pruneSelectionsOutsideWorkspace(fileTreeProvider: FileTreeProvider): boolean {
	const workspaceFolders = vscode.workspace.workspaceFolders ?? [];
	if (workspaceFolders.length === 0) {
		if (fileTreeProvider.checkedPaths.size === 0) {
			return false;
		}
		fileTreeProvider.checkedPaths.clear();
		return true;
	}
	let changed = false;
	for (const fsPath of Array.from(fileTreeProvider.checkedPaths)) {
		const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(fsPath));
		if (!folder) {
			fileTreeProvider.checkedPaths.delete(fsPath);
			changed = true;
		}
	}
	return changed;
}
