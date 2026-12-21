import { promises as fs } from "node:fs";
import * as path from "node:path";
import { collapseSnippet, stripControlSequences } from "./text";
import type {
	BookmarkRecord,
	LoadedBookmark,
	ReadonlySessionManagerLike,
	SessionSnapshot,
	TranscriptMessage,
	ViewerBranch,
} from "./types";

type RawEntry = Record<string, unknown>;

function asId(value: unknown): string | undefined {
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

function timestampOf(value: unknown): number | string | undefined {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string" && value.length > 0) return value;
	return undefined;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function displayTextOf(message: RawEntry): { text: string; hasImages: boolean } {
	const content = message.content;
	const parts: string[] = [];
	let hasImages = false;

	if (typeof content === "string") {
		parts.push(content);
	} else if (Array.isArray(content)) {
		for (const block of content) {
			if (block === null || typeof block !== "object" || Array.isArray(block)) continue;
			const typedBlock = block as RawEntry;
			if (typedBlock.type === "text" && typeof typedBlock.text === "string" && typedBlock.text.length > 0) {
				parts.push(typedBlock.text);
			} else if (typedBlock.type === "image") {
				hasImages = true;
			}
		}
	}

	if (hasImages && parts.every((part) => part.trim().length === 0)) parts.push("[image]");
	return { text: parts.join("\n"), hasImages };
}

interface ParsedSessionContent {
	header: RawEntry | null;
	entries: RawEntry[];
	title: string | undefined;
}

function parseSessionContent(content: string): ParsedSessionContent {
	const entries: RawEntry[] = [];
	for (const line of content.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		try {
			const parsed: unknown = JSON.parse(trimmed);
			if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) entries.push(parsed as RawEntry);
		} catch {
			// Malformed lines are skipped so one bad write cannot hide the session.
		}
	}

	let header: RawEntry | null = null;
	let titleSlot: string | undefined;
	let titleChange: string | undefined;
	for (const entry of entries) {
		if (entry.type === "session" && !header) header = entry;
		if (typeof entry.title !== "string" || !entry.title.trim()) continue;
		if (entry.type === "title" && titleSlot === undefined) titleSlot = entry.title.trim();
		if (entry.type === "title_change") titleChange = entry.title.trim();
	}
	const headerTitle = header && typeof header.title === "string" && header.title.trim() ? header.title.trim() : undefined;
	return { header, entries, title: titleSlot ?? headerTitle ?? titleChange };
}

function rawChain(leafId: string | null, parentById: Map<string, string | null>): string[] {
	const chain: string[] = [];
	const seen = new Set<string>();
	let current = leafId;
	while (current && !seen.has(current)) {
		seen.add(current);
		chain.push(current);
		current = parentById.get(current) ?? null;
	}
	return chain.reverse();
}

function isDescendantOf(entryId: string, ancestorId: string, parentById: Map<string, string | null>): boolean {
	const seen = new Set<string>();
	let current = parentById.get(entryId) ?? null;
	while (current && !seen.has(current)) {
		if (current === ancestorId) return true;
		seen.add(current);
		current = parentById.get(current) ?? null;
	}
	return false;
}

interface BuildSnapshotArgs {
	sessionFile: string;
	sessionId: string;
	cwd: string;
	entries: readonly unknown[];
	sessionDir?: string | undefined;
	title?: string | undefined;
	activeLeafId?: string | null | undefined;
}

function buildSnapshot(args: BuildSnapshotArgs): SessionSnapshot {
	const rawEntries = args.entries;
	const parentById = new Map<string, string | null>();
	const orderById = new Map<string, number>();
	const allEntryIds = new Set<string>();

	rawEntries.forEach((value, index) => {
		if (value === null || typeof value !== "object" || Array.isArray(value)) return;
		const entry = value as RawEntry;
		const id = asId(entry.id);
		if (!id) return;
		allEntryIds.add(id);
		orderById.set(id, index);
		parentById.set(id, asId(entry.parentId) ?? null);
	});

	const messages: TranscriptMessage[] = [];
	const messageById = new Map<string, TranscriptMessage>();

	rawEntries.forEach((value, index) => {
		if (value === null || typeof value !== "object" || Array.isArray(value)) return;
		const entry = value as RawEntry;
		const rawMessage = entry.message;
		if (entry.type !== "message" || rawMessage === null || typeof rawMessage !== "object" || Array.isArray(rawMessage)) return;
		const message = rawMessage as RawEntry;
		const role = message.role === "user" ? "prompt" : message.role === "assistant" ? "answer" : null;
		if (!role) return;
		const entryId = asId(entry.id);
		if (!entryId) return;
		const display = displayTextOf(message);
		const text = stripControlSequences(display.text).trim();
		if (!text) return;
		const timestamp = timestampOf(message.timestamp) ?? timestampOf(entry.timestamp);
		const record: TranscriptMessage = {
			entryId,
			parentId: parentById.get(entryId) ?? null,
			role,
			text,
			snippet: collapseSnippet(text),
			hasImages: display.hasImages,
			order: index,
			messageIndex: messages.length,
			...(timestamp !== undefined ? { timestamp } : {}),
		};
		messages.push(record);
		messageById.set(entryId, record);
	});

	let activeLeafId: string | null = null;
	for (const value of rawEntries) {
		if (value === null || typeof value !== "object" || Array.isArray(value)) continue;
		const entry = value as RawEntry;
		if ("activeLeafId" in entry) {
			activeLeafId = asId(entry.activeLeafId) ?? null;
		} else {
			activeLeafId = asId(entry.id) ?? activeLeafId;
		}
	}
	if (args.activeLeafId !== undefined) activeLeafId = asId(args.activeLeafId) ?? null;
	if (activeLeafId && !allEntryIds.has(activeLeafId)) {
		activeLeafId = null;
		for (let index = rawEntries.length - 1; index >= 0; index -= 1) {
			const value = rawEntries[index];
			if (value === null || typeof value !== "object" || Array.isArray(value)) continue;
			const entry = value as RawEntry;
			if (!asId(entry.id)) continue;
			if (entry.activeLeafId === undefined || entry.activeLeafId === entry.id) {
				activeLeafId = asId(entry.id) ?? null;
				break;
			}
		}
	}

	const snapshot: SessionSnapshot = {
		sessionFile: args.sessionFile,
		sessionId: args.sessionId,
		cwd: args.cwd,
		messages,
		messageById,
		activeBranchMessageIds: rawChain(activeLeafId, parentById).filter((id) => messageById.has(id)),
		activeLeafId,
		allEntryIds,
		parentById,
		orderById,
	};
	if (args.sessionDir) snapshot.sessionDir = args.sessionDir;
	if (args.title && args.title.trim().length > 0) snapshot.title = args.title.trim();
	return snapshot;
}

export function snapshotFromSessionManager(sm: ReadonlySessionManagerLike): SessionSnapshot {
	return buildSnapshot({
		sessionFile: sm.getSessionFile?.() ?? "",
		sessionId: sm.getSessionId(),
		cwd: sm.getRecordedCwd?.() ?? sm.getCwd(),
		sessionDir: sm.getSessionDir?.(),
		title: sm.getSessionName?.(),
		entries: sm.getEntries(),
		activeLeafId: sm.getLeafId?.(),
	});
}

export async function readSessionSnapshot(file: string): Promise<SessionSnapshot> {
	const resolved = path.resolve(file);
	let content: string;
	try {
		content = await fs.readFile(resolved, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			throw new Error(`Session file not found: ${resolved}`);
		}
		throw new Error(`Could not read session file ${resolved}: ${errorMessage(error)}`);
	}

	const parsed = parseSessionContent(content);
	if (!parsed.header) throw new Error(`Not a session file (missing session header): ${resolved}`);
	const sessionId = asId(parsed.header.id);
	if (!sessionId) throw new Error(`Session file has no session id: ${resolved}`);
	return buildSnapshot({
		sessionFile: resolved,
		sessionId,
		cwd: typeof parsed.header.cwd === "string" ? parsed.header.cwd : "",
		sessionDir: path.dirname(resolved),
		title: parsed.title,
		entries: parsed.entries,
	});
}

export function buildBookmarkRecord(snapshot: SessionSnapshot, message: TranscriptMessage): BookmarkRecord {
	const record: BookmarkRecord = {
		version: 1,
		sessionId: snapshot.sessionId,
		entryId: message.entryId,
		sessionFile: snapshot.sessionFile,
		projectPath: snapshot.cwd,
		role: message.role,
		snippet: message.snippet,
		createdAt: new Date().toISOString(),
	};
	if (snapshot.sessionDir) record.sessionDir = snapshot.sessionDir;
	if (message.timestamp !== undefined) record.messageTimestamp = message.timestamp;
	if (snapshot.title) record.sessionTitle = snapshot.title;
	return record;
}

export function buildViewerBranch(snapshot: SessionSnapshot, targetEntryId: string): ViewerBranch {
	const target = snapshot.messageById.get(targetEntryId);
	if (!target) throw new Error("Bookmark target message not found");

	if (snapshot.activeBranchMessageIds.includes(targetEntryId)) {
		const messages = snapshot.activeBranchMessageIds
			.map((id) => snapshot.messageById.get(id))
			.filter((message): message is TranscriptMessage => message !== undefined);
		return { messages, targetIndex: messages.findIndex((message) => message.entryId === targetEntryId), mode: "active-branch" };
	}

	const messages = rawChain(targetEntryId, snapshot.parentById)
		.map((id) => snapshot.messageById.get(id))
		.filter((message): message is TranscriptMessage => message !== undefined);

	if (target.role === "prompt") {
		const firstDescendant = snapshot.messages.find(
			(candidate) =>
				candidate.order > target.order && isDescendantOf(candidate.entryId, targetEntryId, snapshot.parentById),
		);
		if (firstDescendant && firstDescendant.role === "answer") messages.push(firstDescendant);
	}

	return { messages, targetIndex: messages.findIndex((message) => message.entryId === targetEntryId), mode: "off-branch" };
}

function loadedAvailable(record: BookmarkRecord, snapshot: SessionSnapshot): LoadedBookmark {
	const loaded: LoadedBookmark = {
		record,
		available: true,
		sessionFile: snapshot.sessionFile || record.sessionFile || null,
		title: snapshot.title ?? record.sessionTitle ?? "Untitled session",
		projectPath: snapshot.cwd || record.projectPath,
		snapshot,
	};
	if (snapshot.sessionDir) loaded.sessionDir = snapshot.sessionDir;
	return loaded;
}

function loadedUnavailable(
	record: BookmarkRecord,
	options: { error: string; sessionFile: string | null; snapshot?: SessionSnapshot | undefined },
): LoadedBookmark {
	const loaded: LoadedBookmark = {
		record,
		available: false,
		sessionFile: options.sessionFile,
		title: options.snapshot?.title ?? record.sessionTitle ?? "Unavailable session",
		projectPath: record.projectPath,
		error: options.error,
	};
	const sessionDir = record.sessionDir ?? options.snapshot?.sessionDir;
	if (sessionDir) loaded.sessionDir = sessionDir;
	if (options.snapshot) loaded.snapshot = options.snapshot;
	return loaded;
}

interface SearchResult {
	available?: SessionSnapshot;
	stale?: SessionSnapshot;
	error?: string;
}

export class SessionResolver {
	private readonly sessionsRoot: string;
	private readonly currentSnapshot: SessionSnapshot | undefined;
	private readonly cache = new Map<string, SessionSnapshot>();

	constructor(sessionsRoot: string, currentSnapshot?: SessionSnapshot) {
		this.sessionsRoot = sessionsRoot;
		this.currentSnapshot = currentSnapshot;
	}

	private cacheKey(file: string): string {
		const resolved = path.resolve(file);
		return process.platform === "win32" ? resolved.toLowerCase() : resolved;
	}

	private async snapshotForFile(file: string): Promise<SessionSnapshot> {
		const key = this.cacheKey(file);
		const cached = this.cache.get(key);
		if (cached) return cached;
		const snapshot = await readSessionSnapshot(key);
		this.cache.set(key, snapshot);
		return snapshot;
	}

	private async searchSessions(sessionId: string, entryId: string): Promise<SearchResult> {
		const suffix = `${sessionId}.jsonl`;
		const result: SearchResult = {};
		const maxVisited = 20000;
		let visited = 0;

		const consider = async (file: string): Promise<void> => {
			if (result.available) return;
			if (visited >= maxVisited) {
				result.error ??= "Session search stopped after visiting too many files.";
				return;
			}
			visited += 1;
			try {
				const snapshot = await this.snapshotForFile(file);
				if (snapshot.sessionId !== sessionId) return;
				if (snapshot.messageById.has(entryId)) {
					result.available = snapshot;
					return;
				}
				result.stale ??= snapshot;
			} catch (error) {
				result.error ??= errorMessage(error);
			}
		};

		const filesIn = async (dir: string): Promise<string[]> => {
			let entries;
			try {
				entries = await fs.readdir(dir, { withFileTypes: true });
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") result.error ??= errorMessage(error);
				return [];
			}
			return entries
				.filter((entry) => entry.isFile() && entry.name.endsWith(suffix))
				.map((entry) => path.join(dir, entry.name));
		};

		let projects;
		try {
			projects = await fs.readdir(this.sessionsRoot, { withFileTypes: true });
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") result.error ??= errorMessage(error);
			return result;
		}

		for (const project of projects) {
			if (!project.isDirectory()) continue;
			const projectDir = path.join(this.sessionsRoot, project.name);
			let children;
			try {
				children = await fs.readdir(projectDir, { withFileTypes: true });
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") result.error ??= errorMessage(error);
				continue;
			}
			const sessionDirs: string[] = [];
			for (const child of children) {
				if (child.isFile() && child.name.endsWith(suffix)) {
					await consider(path.join(projectDir, child.name));
					if (result.available) return result;
				} else if (child.isDirectory()) {
					sessionDirs.push(path.join(projectDir, child.name));
				}
			}
			for (const sessionDir of sessionDirs) {
				for (const file of await filesIn(sessionDir)) {
					await consider(file);
					if (result.available) return result;
				}
			}
		}
		return result;
	}

	async resolve(record: BookmarkRecord): Promise<LoadedBookmark> {
		const current = this.currentSnapshot;
		if (current && current.sessionId === record.sessionId && current.messageById.has(record.entryId)) {
			return loadedAvailable(record, current);
		}

		let known: SessionSnapshot | undefined;
		let foundFile: string | null = null;
		let lastError: string | undefined;

		if (record.sessionFile) {
			try {
				const stat = await fs.stat(record.sessionFile);
				if (stat.isFile()) {
					foundFile = path.resolve(record.sessionFile);
					const snapshot = await this.snapshotForFile(record.sessionFile);
					if (snapshot.sessionId === record.sessionId) {
						if (snapshot.messageById.has(record.entryId)) return loadedAvailable(record, snapshot);
						known = snapshot;
					}
				}
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") lastError = errorMessage(error);
			}
		}

		const searched = await this.searchSessions(record.sessionId, record.entryId);
		if (searched.available) return loadedAvailable(record, searched.available);
		if (!known && searched.stale) known = searched.stale;
		if (searched.stale) foundFile = searched.stale.sessionFile;
		if (searched.error && !lastError) lastError = searched.error;

		const error = known ? "Bookmarked message no longer exists in this session." : (lastError ?? "Session file not found.");
		return loadedUnavailable(record, { error, sessionFile: known?.sessionFile ?? foundFile, snapshot: known });
	}
}
