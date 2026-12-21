import path from "node:path";
import type {
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionContext,
} from "@oh-my-pi/pi-coding-agent";
import { showBookmarkManager } from "./manager";
import { showBookmarkPicker } from "./picker";
import { SessionResolver, snapshotFromSessionManager } from "./session";
import { BookmarkStore, resolveAgentDir, sessionsRootFor } from "./store";
import type { SessionSnapshot } from "./types";
import { showTranscriptViewer } from "./viewer";

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function ensureInteractiveMain(ctx: ExtensionContext): boolean {
	if (ctx.agent.kind === "main" && ctx.hasUI && ctx.mode === "tui") return true;
	if (ctx.hasUI) {
		ctx.ui.notify(
			"Bookmarks are only available in the interactive terminal UI of the main session.",
			"warning",
		);
	}
	return false;
}

async function openBookmarkForSession(
	ctx: ExtensionCommandContext,
	selectedSessionId: string,
	selectedEntryId: string,
	selectedSnapshot: SessionSnapshot,
	sessionFile: string,
): Promise<void> {
	const currentSessionId = ctx.sessionManager.getSessionId();
	if (selectedSessionId === currentSessionId && selectedSnapshot.sessionId === currentSessionId) {
		await showTranscriptViewer({ ctx, snapshot: selectedSnapshot, targetEntryId: selectedEntryId });
		return;
	}
	if (!ctx.isIdle() || ctx.hasPendingMessages()) {
		const confirmed = await ctx.ui.confirm(
			"Switch sessions?",
			"The current session is busy. Switching will abort its active turn. Continue?",
		);
		if (!confirmed) return;
	}
	const switched = await ctx.switchSession(sessionFile);
	if (switched.cancelled) {
		ctx.ui.notify("Session switch cancelled.", "warning");
		return;
	}
	await showTranscriptViewer({ ctx, snapshot: selectedSnapshot, targetEntryId: selectedEntryId });
}

export default function ompBookmarksExtension(pi: ExtensionAPI) {
	const agentDir = resolveAgentDir(pi);
	const store = new BookmarkStore(path.join(agentDir, "bookmarks"));
	const sessionsRoot = sessionsRootFor(agentDir);

	pi.registerCommand("bookmark", {
		description: "Bookmark a prompt or assistant answer in this session",
		handler: async (_args, ctx) => {
			if (!ensureInteractiveMain(ctx)) return;
			try {
				if (!ctx.sessionManager.getSessionFile()) {
					ctx.ui.notify(
						"Bookmarking requires a persistent session file; this session is in-memory.",
						"warning",
					);
					return;
				}
				const snapshot = snapshotFromSessionManager(ctx.sessionManager);
				if (snapshot.activeBranchMessageIds.length === 0) {
					ctx.ui.notify("No user prompts or assistant answers to bookmark in this session.", "info");
					return;
				}
				await showBookmarkPicker({ ctx, store, snapshot });
			} catch (error) {
				ctx.ui.notify(`Bookmarks: ${errorMessage(error)}`, "error");
				pi.logger.warn("bookmark command failed", { error: errorMessage(error) });
			}
		},
	});

	pi.registerCommand("bookmarks", {
		description: "Manage bookmarks across projects",
		handler: async (_args, ctx) => {
			if (!ensureInteractiveMain(ctx)) return;
			try {
				const current = snapshotFromSessionManager(ctx.sessionManager);
				const resolver = new SessionResolver(sessionsRoot, current);
				const selected = await showBookmarkManager({
					ctx,
					store,
					resolver,
					currentSessionId: current.sessionId,
					currentCwd: current.cwd,
					currentSessionDir: current.sessionDir,
				});
				if (!selected) return;
				if (!selected.available || !selected.sessionFile || !selected.snapshot) {
					ctx.ui.notify(
						`Bookmarks: ${selected.error ?? "That bookmark's session is no longer available."}`,
						"warning",
					);
					return;
				}
				await openBookmarkForSession(
					ctx,
					selected.record.sessionId,
					selected.record.entryId,
					selected.snapshot,
					selected.sessionFile,
				);
			} catch (error) {
				ctx.ui.notify(`Bookmarks: ${errorMessage(error)}`, "error");
				pi.logger.warn("bookmarks command failed", { error: errorMessage(error) });
			}
		},
	});
}
