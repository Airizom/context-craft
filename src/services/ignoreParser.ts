import ignore from "ignore";
import * as vscode from "vscode";

// Apply workspace rules after the default dependency and build exclusions.
const defaultRules = ["node_modules/", "out/", "dist/"];

function createParser(workspaceRules: string) {
    return ignore().add(defaultRules).add(workspaceRules).add(".git");
}

export const ignoreParserCache: Map<string, { parser: ReturnType<typeof ignore>; mtime: number | undefined }> = new Map();

export async function getIgnoreParser(workspaceRootUri: vscode.Uri): Promise<ReturnType<typeof ignore>> {
    const gitIgnoreUri = vscode.Uri.joinPath(workspaceRootUri, ".gitignore");
    try {
        const stat = await vscode.workspace.fs.stat(gitIgnoreUri);
        const cacheKey = workspaceRootUri.fsPath;
        const cached = ignoreParserCache.get(cacheKey);
        if (cached && cached.mtime === stat.mtime) {
            console.log(`[ContextCraft] getIgnoreParser cache hit for ${cacheKey}`);
            return cached.parser;
        }
        const gitIgnoreBytes = await vscode.workspace.fs.readFile(gitIgnoreUri);
		let gitIgnoreContent: string;
		if (typeof TextDecoder !== "undefined") {
			const decoder = new TextDecoder("utf-8");
			gitIgnoreContent = decoder.decode(gitIgnoreBytes);
		} else {
			gitIgnoreContent = Buffer.from(gitIgnoreBytes).toString("utf-8");
		}
        const parser = createParser(gitIgnoreContent);
        ignoreParserCache.set(cacheKey, { parser, mtime: stat.mtime });
        console.log(`[ContextCraft] getIgnoreParser loaded .gitignore for ${cacheKey}`);
        return parser;
    } catch (error) {
        if (isFileNotFound(error)) {
            console.log(`[ContextCraft] getIgnoreParser no .gitignore for ${workspaceRootUri.fsPath}`);
            const parser = createParser("");
            ignoreParserCache.set(workspaceRootUri.fsPath, { parser, mtime: undefined });
            return parser;
        }
        ignoreParserCache.delete(workspaceRootUri.fsPath);
        console.error(`[ContextCraft] getIgnoreParser failed to load .gitignore for ${workspaceRootUri.fsPath}`, error);
        throw error;
    }
}

function isFileNotFound(error: unknown): boolean {
    const code = (error as { code?: unknown } | null | undefined)?.code;
    return code === "FileNotFound" || code === "ENOENT";
}
