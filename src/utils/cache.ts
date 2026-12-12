export function evictOldestCacheEntries<T>(cache: Map<string, T>, maxSize: number): void {
	let excess = cache.size - maxSize;
	if (excess <= 0) {
		return;
	}
	for (const key of cache.keys()) {
		cache.delete(key);
		if (--excess <= 0) {
			break;
		}
	}
}
