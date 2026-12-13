import * as vscode from "vscode";
import * as path from "path";
import type { FileTreeProvider } from "../tree/FileTreeProvider";

export function toggleSelection(target: vscode.Uri, checked: boolean, tree: FileTreeProvider): Promise<void> {
	return toggleSelections([[target, checked]], tree);
}

/** Combine adjacent siblings with the same intent. Parent/child changes and
 * changes of direction still take effect in the order VS Code supplied. */
export async function toggleSelections(
	items: ReadonlyArray<[vscode.Uri, boolean]>,
	tree: FileTreeProvider
): Promise<void> {
	const snapshot = Array.from(tree.checkedPaths);
	try {
		let index = 0;
		while (index < items.length) {
			const [first, checked] = items[index++];
			const root = vscode.workspace.getWorkspaceFolder(first)?.uri.fsPath;
			const parent = path.dirname(first.fsPath);
			const targets = new Set([first.fsPath]);
			while (index < items.length) {
				const [next, state] = items[index];
				if (state !== checked || path.dirname(next.fsPath) !== parent ||
					vscode.workspace.getWorkspaceFolder(next)?.uri.fsPath !== root) {
					break;
				}
				targets.add(next.fsPath);
				index++;
			}
			// An explicit ancestor can become partial on the first check, then
			// become full again. Preserve its position in the saved selection.
			if (checked && targets.size > 1 && hasSelectedAncestor(first.fsPath, root, tree.checkedPaths)) {
				await applySiblings(first, new Set([first.fsPath]), checked, root, tree);
				targets.delete(first.fsPath);
			}
			await applySiblings(first, targets, checked, root, tree);
		}
	} catch (error) {
		// Roll back the entire event if a tree lookup fails.
		tree.checkedPaths.clear();
		for (const selected of snapshot) {
			tree.checkedPaths.add(selected);
		}
		throw error;
	}
}

function hasSelectedAncestor(current: string, root: string | undefined, selected: Set<string>): boolean {
	while (current !== root) {
		const parent = path.dirname(current);
		if (parent === current) {
			break;
		}
		if (selected.has(parent)) {
			return true;
		}
		current = parent;
	}
	return false;
}

async function applySiblings(
	first: vscode.Uri, targets: Set<string>, checked: boolean, root: string | undefined, tree: FileTreeProvider
): Promise<void> {
	// Remove redundant descendants in one pass, without crossing nested roots.
	const parentPath = targets.size === 1 && targets.has(first.fsPath) ? first.fsPath : path.dirname(first.fsPath);
	const prefix = parentPath.endsWith(path.sep) ? parentPath : parentPath + path.sep;
	for (const selected of tree.checkedPaths) {
		if (selected.startsWith(prefix) && hasSelectedAncestor(selected, root, targets) &&
			vscode.workspace.getWorkspaceFolder(vscode.Uri.file(selected))?.uri.fsPath === root) {
			tree.checkedPaths.delete(selected);
		}
	}

	if (checked) {
		for (const target of targets) {
			tree.checkedPaths.add(target);
		}
	} else {
		let current = first.fsPath;
		let highest: string | undefined;
		while (current !== root) {
			const parent = path.dirname(current);
			if (parent === current) {
				break;
			}
			if (tree.checkedPaths.delete(parent)) {
				highest = parent;
			}
			current = parent;
		}
		if (highest !== undefined) {
			await reselectSiblingsExcept(vscode.Uri.file(highest), first.fsPath, tree);
		}
		for (const target of targets) {
			tree.checkedPaths.delete(target);
		}
	}

	let cursor = await tree.getParent(first);
	while (cursor) {
		const children = await tree.getChildren(cursor);
		if (children.length && children.every(child => tree.checkedPaths.has(child.fsPath))) {
			tree.checkedPaths.add(cursor.fsPath);
		} else {
			tree.checkedPaths.delete(cursor.fsPath);
		}
		cursor = await tree.getParent(cursor);
	}
}

async function reselectSiblingsExcept(
	parent: vscode.Uri, excludedPath: string, tree: FileTreeProvider
): Promise<void> {
	for (const child of await tree.getChildren(parent)) {
		if (excludedPath.startsWith(child.fsPath + path.sep)) {
			await reselectSiblingsExcept(child, excludedPath, tree);
		} else if (child.fsPath !== excludedPath) {
			tree.checkedPaths.add(child.fsPath);
		}
	}
}
