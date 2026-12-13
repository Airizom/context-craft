import { parentPort } from "node:worker_threads";
import { countTokens } from "gpt-tokenizer/encoding/cl100k_base";

// File contents can contain literal control markers. Count them as ordinary text.
const options = { disallowedSpecial: new Set<string>() };
const port = parentPort;
port?.on("message", (text: string) => {
	try {
		port.postMessage(countTokens(text, options));
	} catch (error) {
		port.postMessage(error instanceof Error ? error : new Error("Tokenization failed"));
	}
});
