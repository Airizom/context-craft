/** Inspect the saved bytes before decoding, without opening the file a second time. */
export function isBinary(bytes: Uint8Array): boolean {
	return bytes.subarray(0, 512).includes(0);
}
