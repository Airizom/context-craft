import * as assert from "assert";
import { createLimit } from "../../utils/asyncLimit";

suite("createLimit()", () => {
	test("throws RangeError for zero, negative, or NaN concurrency", () => {
		for (const value of [0, -1, Number.NaN]) {
			assert.throws(() => createLimit(value), RangeError, `expected RangeError for ${value}`);
		}
	});

	test("a limiter with concurrency 1 runs submitted work", async () => {
		const limit = createLimit(1);
		const results = await Promise.all([
			limit(async () => 1),
			limit(async () => 2),
		]);
		assert.deepStrictEqual(results, [1, 2]);
	});
});
