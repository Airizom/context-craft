import * as path from "node:path";
import { Worker } from "node:worker_threads";
import { createLimit } from "../utils/asyncLimit";

// One lazy worker keeps the vocabulary off the extension host and avoids loading
// a separate copy per file. Only send the next string once the worker is free.
const serialize = createLimit(1);
let worker: Worker | undefined;
let pending: ((result: number | Error) => void) | undefined;

function startWorker(): Worker {
	const instance = new Worker(path.join(__dirname, "tokenWorker.js"));
	instance.on("message", (result: number | Error) => {
		if (worker === instance) {
			pending?.(result);
		}
	});
	function failed(error: Error) {
		if (worker === instance) {
			worker = undefined;
			pending?.(error);
		}
	}
	instance.on("error", failed);
	instance.on("exit", code => failed(new Error(`Tokenizer exited with code ${code}`)));
	return instance;
}

export function disposeTokenizer(): void {
	const instance = worker;
	worker = undefined;
	pending?.(new Error("Tokenizer stopped"));
	void instance?.terminate();
}

export function tokenize(text: string, signal?: AbortSignal): Promise<number> {
	return serialize(async () => {
		if (signal?.aborted) {
			return 0;
		}
		const instance = worker ??= startWorker();
		instance.ref();
		try {
			return await new Promise<number>((resolve, reject) => {
				pending = result => {
					if (signal?.aborted) {
						resolve(0);
					} else if (result instanceof Error) {
						reject(result);
					} else {
						resolve(result);
					}
				};
				// Interrupt even a single long-running synchronous merge.
				signal?.addEventListener("abort", disposeTokenizer, { once: true });
				instance.postMessage(text);
			});
		} finally {
			signal?.removeEventListener("abort", disposeTokenizer);
			pending = undefined;
			instance.unref();
		}
	});
}
