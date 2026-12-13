export function createLimit(concurrency: number) {
	if (!(concurrency >= 1)) {
		throw new RangeError(`concurrency must be a number >= 1, received ${concurrency}`);
	}
	const queue: Array<() => void> = [];
	let running = 0;
	return function limit<T>(fn: () => Promise<T>): Promise<T> {
		return new Promise((resolve, reject) => {
			const run = async () => {
				running++;
				try {
					const result = await fn();
					resolve(result);
				} catch (error) {
					reject(error);
				} finally {
					running--;
					if (queue.length > 0 && running < concurrency) {
						const next = queue.shift()!;
						next();
					}
				}
			};
			if (running < concurrency) {
				run();
			} else {
				queue.push(run);
			}
		});
	};
}

/** Keep only the active operations in flight and return results in input order. */
export async function mapConcurrent<T, R>(
	items: readonly T[],
	concurrency: number,
	fn: (item: T) => Promise<R>,
	shouldContinue: () => boolean = () => true
): Promise<R[]> {
	if (!Number.isInteger(concurrency) || concurrency < 1) {
		throw new RangeError("Expected a positive integer concurrency");
	}
	const results: R[] = [];
	let next = 0;
	async function run(): Promise<void> {
		while (next < items.length && shouldContinue()) {
			const index = next++;
			try {
				results[index] = await fn(items[index]);
			} catch (error) {
				next = items.length;
				throw error;
			}
		}
	}
	await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, run));
	return results;
}
