import * as assert from "assert";
import { createLimit, mapConcurrent } from "../../utils/asyncLimit";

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

suite("mapConcurrent()", () => {
	test("stops scheduling after cancellation and returns the started prefix in order", async () => {
		let canceled = false;
		const results = await mapConcurrent([1, 2, 3, 4], 2, async value => {
			if (value === 1) {
				await new Promise(resolve => setImmediate(resolve));
			} else {
				canceled = true;
			}
			return value;
		}, () => !canceled);
		assert.deepStrictEqual(results, [1, 2]);
	});

	test("does not start more work after a failure", async () => {
		let calls = 0;
		await assert.rejects(mapConcurrent([1, 2, 3], 1, async () => {
			calls++;
			throw new Error("failed");
		}), /failed/);
		assert.strictEqual(calls, 1);
	});
});
