import * as vscode from "vscode";
import * as path from "path";

export function ensureTrailingSep(fsPath: string): string {
	return fsPath.endsWith(path.sep) ? fsPath : `${fsPath}${path.sep}`;
}

/**
 * Validates a rename input as a single path component. Returns an error
 * message when invalid, or undefined when the name is acceptable.
 */
export function validateRenameInput(name: string): string | undefined {
	if (name.includes("/") || name.includes(path.sep)) {
		return "A name cannot contain path separators.";
	}
	if (name === "." || name === "..") {
		return `'${name}' is not a valid name.`;
	}
	return undefined;
}

/**
 * Returns true when `uri` is a configured workspace folder or an ancestor of one.
 * Renaming or deleting such a target would move or remove a workspace root.
 */
export function isWorkspaceRoot(uri: vscode.Uri): boolean {
	return (vscode.workspace.workspaceFolders ?? []).some(
		folder => isSameOrAncestor(uri, folder.uri)
	);
}

function isSameOrAncestor(candidate: vscode.Uri, target: vscode.Uri): boolean {
	if (candidate.scheme !== target.scheme || candidate.authority !== target.authority) {
		return false;
	}
	const relative = path.relative(candidate.fsPath, target.fsPath);
	if (relative === "") {
		return true;
	}
	return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`);
}
