export type BookmarkRole = "prompt" | "answer";

export interface BookmarkRecord {
	version: 1;
	sessionId: string;
	entryId: string;
	sessionFile: string;
	projectPath: string;
	sessionDir?: string;
	role: BookmarkRole;
	snippet: string;
	messageTimestamp?: number | string;
	sessionTitle?: string;
	createdAt: string;
}

export interface TranscriptMessage {
	entryId: string;
	parentId: string | null;
	role: BookmarkRole;
	text: string;
	snippet: string;
	timestamp?: number | string;
	hasImages: boolean;
	order: number;
	messageIndex: number;
}

export interface SessionSnapshot {
	sessionFile: string;
	sessionId: string;
	cwd: string;
	sessionDir?: string;
	title?: string;
	messages: TranscriptMessage[];
	messageById: Map<string, TranscriptMessage>;
	activeBranchMessageIds: string[];
	activeLeafId: string | null;
	allEntryIds: Set<string>;
	parentById: Map<string, string | null>;
	orderById: Map<string, number>;
}

export interface ViewerBranch {
	messages: TranscriptMessage[];
	targetIndex: number;
	mode: "active-branch" | "off-branch";
}

export interface LoadedBookmark {
	record: BookmarkRecord;
	available: boolean;
	sessionFile: string | null;
	title: string;
	projectPath: string;
	sessionDir?: string;
	snapshot?: SessionSnapshot;
	error?: string;
}

export interface ReadonlySessionManagerLike {
	getCwd(): string;
	getRecordedCwd?(): string | undefined;
	getSessionDir?(): string;
	getSessionId(): string;
	getSessionFile?(): string | undefined;
	getSessionName?(): string | undefined;
	getLeafId?(): string | null;
	getEntries(): readonly unknown[];
}

export interface OverlaySize {
	readonly columns: number;
	readonly rows: number;
}

export interface ExtensionUiHostLike {
	requestRender(): void;
	size(): OverlaySize;
}

export interface ThemeLike {
	fg(color: string, text: string): string;
	bg(color: string, text: string): string;
	style(tokens: string | undefined, text: string): string;
	bold(text: string): string;
	italic(text: string): string;
	underline?(text: string): string;
	strikethrough?(text: string): string;
	inverse?(text: string): string;
}

export type OverlayKey =
	| {
			type:
				| "up"
				| "down"
				| "page-up"
				| "page-down"
				| "home"
				| "end"
				| "enter"
				| "escape"
				| "backspace"
				| "tab"
				| "delete"
				| "ctrl-c";
	  }
	| { type: "text"; text: string };
