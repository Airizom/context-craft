import * as assert from "assert";
import { evictOldestCacheEntries } from "../../utils/cache";

suite("evictOldestCacheEntries()", () => {
	test("leaves the cache untouched when within the limit", () => {
		const cache = new Map<string, number>([["a", 1], ["b", 2]]);
		evictOldestCacheEntries(cache, 2);
		assert.deepStrictEqual(Array.from(cache.keys()), ["a", "b"]);
	});

	test("removes only the oldest excess entries", () => {
		const cache = new Map<string, number>([["a", 1], ["b", 2], ["c", 3], ["d", 4]]);
		evictOldestCacheEntries(cache, 2);
		assert.deepStrictEqual(Array.from(cache.keys()), ["c", "d"]);
	});

	test("visits only the evicted keys without materializing all entries", () => {
		const cache = new Map<string, number>();
		for (let i = 0; i <= 5000; i++) {
			cache.set(`k${i}`, i);
		}
		let visited = 0;
		const originalKeys = cache.keys.bind(cache);
		cache.keys = function () {
			const iterator = originalKeys();
			return {
				next() {
					const result = iterator.next();
					if (!result.done) {
						visited++;
					}
					return result;
				},
				[Symbol.iterator]() {
					return this;
				},
			} as unknown as ReturnType<typeof originalKeys>;
		};
		cache.entries = () => {
			throw new Error("entries() should not be used for eviction");
		};

		evictOldestCacheEntries(cache, 5000);

		assert.strictEqual(visited, 1);
		assert.strictEqual(cache.size, 5000);
		assert.strictEqual(cache.has("k0"), false);
		assert.strictEqual(cache.has("k1"), true);
		assert.strictEqual(cache.has("k5000"), true);
	});
});
