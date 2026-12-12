import * as fs from "fs/promises";
import * as vscode from "vscode";
import { evictOldestCacheEntries } from "./cache";

interface BinaryCacheEntry {
	isBinary: boolean;
	mtime: number;
	size: number;
}

const MAX_BINARY_CACHE_SIZE = 5000;
const BINARY_SNIFF_BYTES = 512;
const isBinaryCache = new Map<string, BinaryCacheEntry>();

function evictOldestBinaryCacheEntries() {
	evictOldestCacheEntries(isBinaryCache, MAX_BINARY_CACHE_SIZE);
}

async function hasNulInPrefix(absPath: string): Promise<boolean> {
	const handle = await fs.open(absPath, "r");
	try {
		const buffer = Buffer.alloc(BINARY_SNIFF_BYTES);
		const { bytesRead } = await handle.read(buffer, 0, BINARY_SNIFF_BYTES, 0);
		return buffer.subarray(0, bytesRead).includes(0);
	} finally {
		await handle.close();
	}
}

export async function isBinary(absPath: string): Promise<boolean> {
	let stats: vscode.FileStat | undefined;

	try {
		stats = await vscode.workspace.fs.stat(vscode.Uri.file(absPath));
		const cached = isBinaryCache.get(absPath);
		if (cached && cached.mtime === stats.mtime && cached.size === stats.size) {
			return cached.isBinary;
		}
	} catch {
		// If we can't stat the file, fall through to the binary check
	}

	try {
		const result = await hasNulInPrefix(absPath);

		if (stats) {
			isBinaryCache.set(absPath, { isBinary: result, mtime: stats.mtime, size: stats.size });
			evictOldestBinaryCacheEntries();
		}
		return result;
	} catch {
		// Do not cache failures: a transient read error must not pin the file as binary.
		return true;
	}
}
