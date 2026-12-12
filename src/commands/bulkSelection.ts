/**
 * Tracks the latest bulk selection operation (Select Git Changes, Select Open
 * Editors, Unselect All) per selection owner so that an operation which awaits
 * before committing can detect that a newer one has started and drop its result.
 */
const generations = new WeakMap<object, number>();

/** Starts a new bulk selection operation and returns a check for whether it is still current. */
export function beginBulkSelection(owner: object): () => boolean {
	const generation = (generations.get(owner) ?? 0) + 1;
	generations.set(owner, generation);
	return () => generations.get(owner) === generation;
}
