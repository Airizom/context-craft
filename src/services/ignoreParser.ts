import ignore from "ignore";
import * as vscode from "vscode";
import { MAX_COLLECTED_FILES } from "../constants";

const defaultRules = ["node_modules/", "out/", "dist/"];

// ignore memoizes every path, including watcher events outside the traversal
// budget. Rotate the matcher without reading .gitignore again.
function createParser(workspaceRules: string) {
	const build = () => ignore().add(defaultRules).add(workspaceRules).add(".git");
	let matcher = build();
	let checks = 0;
	return {
		ignores(relative: string): boolean {
			if (++checks > MAX_COLLECTED_FILES * 2) {
				matcher = build();
				checks = 1;
			}
			return matcher.ignores(relative);
		}
	};
}

type Parser = ReturnType<typeof createParser>;
export const ignoreParserCache = new Map<string, { parser: Parser; mtime?: number }>();

export async function getIgnoreParser(root: vscode.Uri): Promise<Parser> {
	const uri = vscode.Uri.joinPath(root, ".gitignore");
	const cached = ignoreParserCache.get(root.fsPath);
	try {
		const stat = await vscode.workspace.fs.stat(uri);
		if (cached && cached.mtime === stat.mtime) {
			return cached.parser;
		}
		const parser = createParser(new TextDecoder().decode(await vscode.workspace.fs.readFile(uri)));
		ignoreParserCache.set(root.fsPath, { parser, mtime: stat.mtime });
		return parser;
	} catch (error) {
		const code = (error as { code?: unknown } | null)?.code;
		if (code === "FileNotFound" || code === "ENOENT") {
			if (cached && cached.mtime === undefined) {
				return cached.parser;
			}
			const parser = createParser("");
			ignoreParserCache.set(root.fsPath, { parser });
			return parser;
		}
		ignoreParserCache.delete(root.fsPath);
		throw error;
	}
}
