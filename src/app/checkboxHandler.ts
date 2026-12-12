import type * as vscode from "vscode";

export interface CheckboxHandlerDeps<P> {
	provider: P;
	checkedState: vscode.TreeItemCheckboxState;
	toggleSelection: (target: vscode.Uri, isChecked: boolean, provider: P) => Promise<void>;
	persistSelections: () => Promise<void>;
	refresh: () => Promise<void>;
	getSelectionSize?: () => number;
}

/**
 * Creates a checkbox-change handler that applies toggles strictly in event order and
 * serializes successive events, so concurrent rebalancing cannot resurrect a path that
 * a later toggle removed. Selection is persisted after each batch completes.
 */
export function createCheckboxHandler<P>(
	deps: CheckboxHandlerDeps<P>
): (event: vscode.TreeCheckboxChangeEvent<vscode.Uri>) => Promise<void> {
	let queue: Promise<void> = Promise.resolve();

	const processBatch = async (items: ReadonlyArray<[vscode.Uri, vscode.TreeItemCheckboxState]>): Promise<void> => {
		try {
			console.log(`[ContextCraft] checkbox change items=${items.length}`);
			for (const [element, checkboxState] of items) {
				await deps.toggleSelection(element, checkboxState === deps.checkedState, deps.provider);
			}
			if (deps.getSelectionSize) {
				console.log(`[ContextCraft] checkbox toggled; checkedPaths.size=${deps.getSelectionSize()}`);
			}
		} catch (error) {
			console.error("[ContextCraft] Checkbox handler failed:", error);
		}
		try {
			await deps.persistSelections();
		} catch (err) {
			console.error("[ContextCraft] workspaceState update failed", err);
		}
	};

	return async (event) => {
		const items = [...event.items];
		const batch = queue.then(() => processBatch(items));
		queue = batch;
		await batch;
		await deps.refresh();
	};
}
