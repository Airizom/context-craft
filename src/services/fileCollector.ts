import * as path from "path";
import * as vscode from "vscode";
import { MAX_COLLECTED_FILES } from "../constants";

const STAT_BATCH_SIZE = 24;

interface Entry {
	uri: vscode.Uri;
	type?: vscode.FileType;
}

/**
 * Read metadata in bounded batches, then consume results in depth-first order.
 * Only regular files are trusted from listings. Recheck directories and links
 * before descending, even on providers that omit the symbolic-link flag.
 */
export async function collectFiles(
	selections: vscode.Uri | vscode.Uri[],
	ignoreParser: { ignores(relative: string): boolean },
	root: vscode.Uri,
	signal?: AbortSignal,
	maxFiles = MAX_COLLECTED_FILES,
	metadata?: Map<string, vscode.FileStat>
): Promise<string[]> {
	const files: string[] = [];
	const multiRoot = (vscode.workspace.workspaceFolders?.length ?? 0) > 1;
	const stopped = () => signal?.aborted || files.length >= maxFiles;

	async function inspect({ uri, type }: Entry) {
		if (multiRoot && vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath !== root.fsPath) {
			return;
		}
		try {
			if (type !== vscode.FileType.File) {
				const stats = await vscode.workspace.fs.stat(uri);
				return { uri, type: stats.type, stats };
			}
			return { uri, type };
		} catch (error) {
			console.error("[ContextCraft] Unable to inspect selection", error);
			return;
		}
	}

	async function visit(length: number, entryAt: (index: number) => Entry): Promise<void> {
		let offset = 0;
		while (offset < length && !stopped()) {
			const size = Math.min(STAT_BATCH_SIZE, length - offset, maxFiles - files.length);
			const batch = Array.from({ length: size }, (_, i) => inspect(entryAt(offset + i)));
			offset += size;
			for (const entry of await Promise.all(batch)) {
				if (stopped()) {
					return;
				}
				if (!entry) {
					continue;
				}
				const { uri, type } = entry;
				const rel = path.relative(root.fsPath, uri.fsPath).split(path.sep).join("/");
				if ((type & vscode.FileType.Directory) === 0) {
					if (!rel || !ignoreParser.ignores(rel)) {
						files.push(uri.fsPath);
						if (entry.stats) {
							metadata?.set(uri.fsPath, entry.stats);
						}
					}
					continue;
				}
				if ((type & vscode.FileType.SymbolicLink) !== 0 || (rel && ignoreParser.ignores(rel + "/"))) {
					continue;
				}
				let children: [string, vscode.FileType][];
				try {
					children = await vscode.workspace.fs.readDirectory(uri);
				} catch (error) {
					console.error("[ContextCraft] Unable to read directory", error);
					continue;
				}
				await visit(children.length, i => ({
					uri: vscode.Uri.joinPath(uri, children[i][0]),
					type: children[i][1]
				}));
			}
		}
	}

	const uris = Array.isArray(selections) ? selections : [selections];
	await visit(uris.length, i => ({ uri: uris[i] }));
	return files;
}
