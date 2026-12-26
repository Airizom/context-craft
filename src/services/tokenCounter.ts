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

export function cachedCount(absPath: string, stats: vscode.FileStat): number | undefined {
	const cached = tokenCache.get(absPath);
	return cached && cached.mtime === stats.mtime && cached.size === stats.size ? cached.tokens : undefined;
}

export function invalidateTokenCount(absPath: string): void {
	tokenCache.delete(absPath);
}

interface ScanOptions {
	metadata?: ReadonlyMap<string, vscode.FileStat>;
	contributions?: Map<string, number | undefined>;
	forceRead?: boolean;
}

export async function countTokens(paths: string[], signal?: AbortSignal, options: ScanOptions = {}): Promise<number> {
	const counts = await mapConcurrent(paths, 8, async absPath => {
		try {
			const uri = vscode.Uri.file(absPath);
			const stats = options.metadata?.get(absPath) ?? await vscode.workspace.fs.stat(uri);
			if (signal?.aborted || stats.size > MAX_PREVIEW_BYTES) {
				return 0;
			}
			const cached = options.forceRead ? undefined : cachedCount(absPath, stats);
			if (cached !== undefined) {
				return cached;
			}
			const bytes = await vscode.workspace.fs.readFile(uri);
			if (signal?.aborted || bytes.length > MAX_PREVIEW_BYTES) {
				return 0;
			}
			const tokens = isBinary(bytes) ? 0 : await tokenize(
				Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8"), signal
			);
			if (!signal?.aborted && bytes.length === stats.size) {
				tokenCache.set(absPath, { tokens, mtime: stats.mtime, size: stats.size });
				evictOldestCacheEntries(tokenCache, MAX_COLLECTED_FILES);
			}
			return tokens;
		} catch (error) {
			console.error("Error processing file for token count", error);
			return undefined;
		}
	}, () => !signal?.aborted);
	if (signal?.aborted) {
		return 0;
	}
	let total = 0;
	for (const [index, count] of counts.entries()) {
		options.contributions?.set(paths[index], count);
		total += count ?? 0;
	}
	return total;
}
