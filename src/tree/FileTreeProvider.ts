import * as vscode from "vscode";
import * as path from "path";
import { evictOldestCacheEntries } from "../utils/cache";

const MAX_TREE_ENTRIES = 50_000;
const MAX_INVALIDATIONS = 1024;
const ignoredDirs = new Set([".git", "node_modules", ".vscode", "dist", "build", "out", "target", ".next", ".nuxt"]);

export class FileTreeProvider implements vscode.TreeDataProvider<vscode.Uri> {
	public readonly checkedPaths: Set<string>;
	private readonly onDidChangeTreeDataEmitter = new vscode.EventEmitter<vscode.Uri | undefined>();
	public readonly onDidChangeTreeData = this.onDidChangeTreeDataEmitter.event;
	public readonly kindCache = new Map<string, vscode.FileType>();
	public readonly childrenCache = new Map<string, vscode.Uri[]>();
	private readonly listingUris = new Map<string, vscode.Uri>();
	private readonly cachedAncestors = new Set<string>();
	private listingWeight = 0;
	private selectionParents?: Set<string>;
	private pendingSubtreeInvalidations = new Set<string>();
	/**
	 * Invalidation bookkeeping used to stop in-flight filesystem reads from
	 * committing results that a watcher event has already invalidated. Only
	 * recorded while reads are in flight, so the maps stay bounded.
	 */
	private invalidationSeq = 0;
	private lastFullInvalidation = 0;
	private inFlightReads = 0;
	private readonly pathInvalidations = new Map<string, number>();
	private readonly subtreeInvalidations = new Map<string, number>();

	public constructor(
		initialChecked: Set<string>,
		context: vscode.ExtensionContext,
		private readonly scheduleRefresh: (recount: boolean, changedFile?: string, parent?: vscode.Uri) => void,
		private readonly isIgnored: (root: string, relative: string) => boolean = () => false,
		private readonly invalidateFile: (file: string) => void = () => {}
	) {
		this.checkedPaths = initialChecked;
		const watcher = vscode.workspace.createFileSystemWatcher(
			"**/*",
			false,
			false,
			false
		);
		watcher.onDidCreate((uri) => this.handleWatcherEvent(uri, true));
		watcher.onDidDelete((uri) => this.handleWatcherEvent(uri, true));
		watcher.onDidChange((uri) => this.handleWatcherEvent(uri, false));
		context.subscriptions.push(watcher);
	}

	public async getChildren(element?: vscode.Uri): Promise<vscode.Uri[]> {
		this.flushSubtreeInvalidations();
		if (!element) {
			const roots = vscode.workspace.workspaceFolders ?? [];
			// For multi-root workspaces, show workspace folders as top-level items
			if (roots.length > 1) {
				// Cache workspace folders as directories
				for (const ws of roots) {
					this.kindCache.set(ws.uri.fsPath, vscode.FileType.Directory);
				}
				evictOldestCacheEntries(this.kindCache, MAX_TREE_ENTRIES);
				return roots.map(ws => ws.uri);
			}
			if (!roots.length) {
				return [];
			}
			element = roots[0].uri;
		}
		const cacheKey = element.fsPath;
		const cachedChildren = this.childrenCache.get(cacheKey);
		if (cachedChildren !== undefined) {
			return cachedChildren;
		}

		const startSeq = this.beginRead();
		let children: [string, vscode.FileType][];
		let stale: boolean;
		try {
			children = await vscode.workspace.fs.readDirectory(element);
			stale = this.wasInvalidatedSince(cacheKey, startSeq);
		} finally {
			this.endRead();
		}
		const visible = [] as vscode.Uri[];
		const types = new Map<string, vscode.FileType>();
		for (const [name, type] of children) {
			const candidate = vscode.Uri.joinPath(element, name);
			// Configured roots already appear at the top level.
			if (this.hasDirectoryFlag(type) && vscode.workspace.getWorkspaceFolder(candidate)?.uri.fsPath === candidate.fsPath) {
				continue;
			}
			types.set(candidate.fsPath, type);
			visible.push(candidate);
		}
		const sorted = this.sortUris(visible, types);
		if (!stale) {
			for (const [key, type] of types) {
				this.kindCache.set(key, type);
			}
			evictOldestCacheEntries(this.kindCache, MAX_TREE_ENTRIES);
			this.dropListing(cacheKey);
			if (sorted.length < MAX_TREE_ENTRIES) {
				this.childrenCache.set(cacheKey, sorted);
				this.listingUris.set(cacheKey, element);
				this.listingWeight += sorted.length + 1;
				while (this.listingWeight > MAX_TREE_ENTRIES) {
					this.dropListing(this.childrenCache.keys().next().value!);
				}
			}
			this.rememberAncestors(cacheKey);
		}
		return sorted;
	}

	// Keep a conservative index of paths that could have cached descendants.
	// Stale positives cost a scan, but new files in uncached build trees cost nothing.
	private rememberAncestors(dir: string): void {
		while (!this.cachedAncestors.has(dir)) {
			this.cachedAncestors.add(dir);
			if (this.cachedAncestors.size > MAX_TREE_ENTRIES) {
				this.invalidateFileSystemCache();
				return;
			}
			dir = path.dirname(dir);
		}
	}

	private dropListing(key: string): void {
		const children = this.childrenCache.get(key);
		if (children) {
			this.listingWeight -= children.length + 1;
			this.childrenCache.delete(key);
			this.listingUris.delete(key);
		}
	}

	private beginRead(): number {
		this.inFlightReads++;
		return this.invalidationSeq;
	}

	private endRead(): void {
		this.inFlightReads--;
		if (this.inFlightReads === 0) {
			this.pathInvalidations.clear();
			this.subtreeInvalidations.clear();
		}
	}

	private recordInvalidation(uri: vscode.Uri): void {
		this.invalidationSeq++;
		if (this.inFlightReads === 0) {
			return;
		}
		const seq = this.invalidationSeq;
		this.pathInvalidations.set(uri.fsPath, seq);
		this.pathInvalidations.set(path.dirname(uri.fsPath), seq);
		this.subtreeInvalidations.set(uri.fsPath, seq);
		if (this.pathInvalidations.size > MAX_INVALIDATIONS) {
			this.lastFullInvalidation = seq;
			this.pathInvalidations.clear();
			this.subtreeInvalidations.clear();
		}
	}

	/**
	 * True if a watcher event since `startSeq` touched `fsPath` itself, one of
	 * its direct children, or replaced a directory containing it. Must be called
	 * before the matching endRead(), which may clear the recorded invalidations.
	 */
	private wasInvalidatedSince(fsPath: string, startSeq: number): boolean {
		if (this.lastFullInvalidation > startSeq) {
			return true;
		}
		if (this.invalidationSeq === startSeq) {
			return false;
		}
		if ((this.pathInvalidations.get(fsPath) ?? 0) > startSeq) {
			return true;
		}
		let current = fsPath;
		while (true) {
			if ((this.subtreeInvalidations.get(current) ?? 0) > startSeq) {
				return true;
			}
			const parent = path.dirname(current);
			if (parent === current) {
				return false;
			}
			current = parent;
		}
	}

	private handleWatcherEvent(uri: vscode.Uri, structural: boolean): void {
		this.invalidateFile(uri.fsPath);
		if (!structural) {
			if (this.affectsSelection(uri, false)) {
				// Ignore rules can change membership even if the ignore file is selected.
				const rulesChanged = path.basename(uri.fsPath) === ".gitignore" && this.isWorkspaceRootPath(path.dirname(uri.fsPath));
				this.scheduleRefresh(true, rulesChanged ? undefined : uri.fsPath);
			}
			return;
		}

		const parentPath = path.dirname(uri.fsPath);
		const atRoot = this.isWorkspaceRootPath(parentPath);
		const rootListing = atRoot && vscode.workspace.workspaceFolders?.length === 1;
		const parent = rootListing ? undefined : this.listingUris.get(parentPath);
		const affectsListing = atRoot || parent || this.childrenCache.has(uri.fsPath);
		this.recordInvalidation(uri);
		this.kindCache.delete(uri.fsPath);
		this.dropListing(parentPath);
		this.dropListing(uri.fsPath);
		if (this.cachedAncestors.has(uri.fsPath)) {
			this.pendingSubtreeInvalidations.add(uri.fsPath);
			if (this.pendingSubtreeInvalidations.size > MAX_INVALIDATIONS) {
				this.invalidateFileSystemCache();
			}
		}
		const recount = this.affectsSelection(uri, true);
		if (recount || affectsListing || !this.shouldIgnoreWatcherEvent(uri)) {
			this.scheduleRefresh(recount, undefined, parent);
		}
	}

	// Build once per selection, so a burst of create/delete events doesn't scan
	// every checked path for each possible ancestor.
	private hasSelectedDescendant(fsPath: string): boolean {
		if (!this.selectionParents) {
			this.selectionParents = new Set();
			for (const selected of this.checkedPaths) {
				const root = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(selected))?.uri.fsPath;
				let current = selected;
				while (current !== root) {
					const parent = path.dirname(current);
					if (parent === current || this.selectionParents.has(parent)) {
						break;
					}
					this.selectionParents.add(parent);
					current = parent;
				}
			}
		}
		return this.selectionParents.has(fsPath);
	}

	private affectsSelection(uri: vscode.Uri, structural: boolean): boolean {
		if (!this.checkedPaths.size) {
			return false;
		}
		const root = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
		if (!root) {
			return false;
		}
		const relative = path.relative(root, uri.fsPath).split(path.sep).join("/");
		if (relative === ".gitignore") {
			return this.checkedPaths.has(root) || this.hasSelectedDescendant(root);
		}
		if (structural && this.hasSelectedDescendant(uri.fsPath)) {
			return true;
		}
		if (this.computeCheckboxState(uri) !== vscode.TreeItemCheckboxState.Checked) {
			return false;
		}
		return !relative || !this.isIgnored(root, relative);
	}

	/**
	 * Evicts cached entries beneath every queued subtree root in one pass. Queued
	 * rather than run per event so a burst of watcher events (installs, branch
	 * switches) costs a single scan before the next cache read.
	 */
	private flushSubtreeInvalidations(): void {
		if (this.pendingSubtreeInvalidations.size === 0) {
			return;
		}
		const roots = this.pendingSubtreeInvalidations;
		this.pendingSubtreeInvalidations = new Set<string>();
		for (const cache of [this.kindCache, this.childrenCache] as Map<string, unknown>[]) {
			for (const key of cache.keys()) {
				let current = path.dirname(key);
				while (true) {
					if (roots.has(current)) {
						if (cache === this.childrenCache) {
							this.dropListing(key);
						} else {
							cache.delete(key);
						}
						break;
					}
					const parent = path.dirname(current);
					if (parent === current) {
						break;
					}
					current = parent;
				}
			}
		}
	}

	private isWorkspaceRootPath(fsPath: string): boolean {
		return (vscode.workspace.workspaceFolders ?? []).some(ws => ws.uri.fsPath === fsPath);
	}

	private shouldIgnoreWatcherEvent(uri: vscode.Uri): boolean {
		const root = vscode.workspace.getWorkspaceFolder(uri);
		if (!root) {
			return false;
		}
		const relativePath = path.relative(root.uri.fsPath, uri.fsPath);
		const pathSegments = relativePath.split(path.sep);
		return pathSegments.some(segment => ignoredDirs.has(segment));
	}

	private sortUris(uris: vscode.Uri[], types: Map<string, vscode.FileType>): vscode.Uri[] {
		return uris.sort((a, b) => {
			const aIsDir = this.hasDirectoryFlag(types.get(a.fsPath));
			const bIsDir = this.hasDirectoryFlag(types.get(b.fsPath));
			if (aIsDir && !bIsDir) {
				return -1;
			}
			if (!aIsDir && bIsDir) {
				return 1;
			}
			return a.fsPath.localeCompare(b.fsPath);
		});
	}

	public async getTreeItem(element: vscode.Uri): Promise<vscode.TreeItem> {
		const isDirectory: boolean = await this.isDirectory(element);
		const treeItem: vscode.TreeItem = new vscode.TreeItem(
			element,
			isDirectory ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None
		);

		treeItem.label = path.basename(element.fsPath);
		treeItem.resourceUri = element;
		treeItem.contextValue = isDirectory ? "folder" : "file";

		treeItem.checkboxState = this.computeCheckboxState(element);

		if (!isDirectory) {
			treeItem.command = {
				title: "Open File",
				command: "vscode.open",
				arguments: [element]
			};
		}
		return treeItem;
	}

	private computeCheckboxState(
		element: vscode.Uri
	): vscode.TreeItemCheckboxState {
		const root = vscode.workspace.getWorkspaceFolder(element)?.uri.fsPath;
		let current = element.fsPath;
		while (true) {
			if (this.checkedPaths.has(current)) {
				return vscode.TreeItemCheckboxState.Checked;
			}
			const parent = path.dirname(current);
			if (current === root || parent === current) {
				break;
			}
			current = parent;
		}
		return vscode.TreeItemCheckboxState.Unchecked;
	}

	public getParent(element: vscode.Uri): vscode.ProviderResult<vscode.Uri> {
		const workspaceFolders = vscode.workspace.workspaceFolders ?? [];
		const elementKey = element.toString();
		// If element is a workspace root in multi-root mode, it has no parent
		if (workspaceFolders.length > 1) {
			for (const ws of workspaceFolders) {
				if (elementKey === ws.uri.toString()) {
					return undefined;
				}
			}
		}
		// Derive the parent from the URI path so scheme and authority are preserved
		// (remote and virtual workspaces must not be turned into file: URIs).
		const parent = element.with({ path: path.posix.dirname(element.path) });
		const parentKey = parent.toString();
		// Check if parent is the workspace root
		for (const ws of workspaceFolders) {
			if (parentKey === ws.uri.toString()) {
				// In multi-root, return the workspace folder as parent
				// In single-root, return undefined (no parent)
				return workspaceFolders.length > 1 ? ws.uri : undefined;
			}
		}
		return parent;
	}

	public invalidateFileSystemCache(): void {
		this.lastFullInvalidation = ++this.invalidationSeq;
		this.childrenCache.clear();
		this.listingUris.clear();
		this.cachedAncestors.clear();
		this.listingWeight = 0;
		this.kindCache.clear();
		this.pendingSubtreeInvalidations.clear();
	}

	public refresh(uri?: vscode.Uri): void {
		this.selectionParents = undefined;
		this.onDidChangeTreeDataEmitter.fire(uri);
	}

	public refreshMany(uris: vscode.Uri[]): void {
		const seen = new Set<string>();
		for (const uri of uris) {
			if (!uri) { continue; }
			const key = uri.fsPath;
			if (seen.has(key)) { continue; }
			seen.add(key);
			this.onDidChangeTreeDataEmitter.fire(uri);
		}
	}

	private async isDirectory(uri: vscode.Uri): Promise<boolean> {
		this.flushSubtreeInvalidations();
		const cached = this.kindCache.get(uri.fsPath);
		if (cached !== undefined) {
			return this.hasDirectoryFlag(cached);
		}
		const startSeq = this.beginRead();
		let type: vscode.FileType;
		let stale: boolean;
		try {
			try {
				type = (await vscode.workspace.fs.stat(uri)).type;
			} catch {
				type = vscode.FileType.Unknown;
			}
			stale = this.wasInvalidatedSince(uri.fsPath, startSeq);
		} finally {
			this.endRead();
		}
		if (!stale) {
			this.kindCache.set(uri.fsPath, type);
			evictOldestCacheEntries(this.kindCache, MAX_TREE_ENTRIES);
			this.rememberAncestors(path.dirname(uri.fsPath));
		}
		return this.hasDirectoryFlag(type);
	}

	private hasDirectoryFlag(type: vscode.FileType | undefined): boolean {
		return type !== undefined && (type & vscode.FileType.Directory) !== 0;
	}
}
