import * as vscode from "vscode";
import { MAX_COLLECTED_FILES, MAX_PREVIEW_BYTES } from "../constants";
import { mapConcurrent } from "../utils/asyncLimit";
import { isBinary } from "../utils/binary";
import { evictOldestCacheEntries } from "../utils/cache";
import { tokenize } from "./tokenizer";

interface TokenCacheEntry {
	tokens: number;
	mtime: number;
	size: number;
}

const tokenCache = new Map<string, TokenCacheEntry>();

function cachedCount(absPath: string, stats: vscode.FileStat): number | undefined {
	const cached = tokenCache.get(absPath);
	return cached && cached.mtime === stats.mtime && cached.size === stats.size ? cached.tokens : undefined;
}

/** Count already decoded, unescaped text from either a scan or Copy Selected. */
export async function countTextTokens(
	absPath: string, stats: vscode.FileStat, text: string, signal?: AbortSignal
): Promise<number> {
	const cached = cachedCount(absPath, stats);
	if (cached !== undefined) {
		return cached;
	}
	const tokens = await tokenize(text, signal);
	if (!signal?.aborted) {
		tokenCache.set(absPath, { tokens, mtime: stats.mtime, size: stats.size });
		evictOldestCacheEntries(tokenCache, MAX_COLLECTED_FILES);
	}
	return tokens;
}

export async function countTokens(paths: string[], signal?: AbortSignal): Promise<number> {
	if (signal?.aborted) {
		return 0;
	}
	const counts = await mapConcurrent(paths, 8, async absPath => {
		try {
			const uri = vscode.Uri.file(absPath);
			const stats = await vscode.workspace.fs.stat(uri);
			if (signal?.aborted || stats.size > MAX_PREVIEW_BYTES) {
				return 0;
			}
			const cached = cachedCount(absPath, stats);
			if (cached !== undefined) {
				return cached;
			}
			if (await isBinary(absPath, stats) || signal?.aborted) {
				return 0;
			}
			const bytes = await vscode.workspace.fs.readFile(uri);
			if (signal?.aborted || bytes.length > MAX_PREVIEW_BYTES) {
				return 0;
			}
			const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8");
			return await countTextTokens(absPath, stats, text, signal);
		} catch (error) {
			console.error("Error processing file for token count", error);
			return 0;
		}
	}, () => !signal?.aborted);
	return signal?.aborted ? 0 : counts.reduce((a, b) => a + b, 0);
}
