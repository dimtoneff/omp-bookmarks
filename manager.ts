import type { ExtensionCommandContext } from "@oh-my-pi/pi-coding-agent";
import type { SessionResolver } from "./session";
import { isSameProject } from "./store";
import type { BookmarkStore } from "./store";
import { collapseSnippet, formatDate, padPlain, stripControlSequences, truncatePlain } from "./text";
import type { LoadedBookmark } from "./types";
import { clamp, parseInputChunk, plainLength } from "./ui-utils";

export interface BookmarkManagerArgs {
	ctx: ExtensionCommandContext;
	store: BookmarkStore;
	resolver: SessionResolver;
	currentSessionId: string;
	currentCwd: string;
	currentSessionDir?: string;
}

type Scope = "project" | "all";

interface ManagerEntry {
	row: LoadedBookmark;
	key: string;
	haystack: string;
	inProject: boolean;
}

const FOOTER = "↑↓ move · Tab scope · Enter open · Delete remove · Esc close";
const PENDING_DELETE_FOOTER = "Press Delete again to remove bookmark · Esc cancel";

function bookmarkKey(row: LoadedBookmark): string {
	return `${row.record.sessionId}\u0000${row.record.entryId}`;
}

function singleLine(text: string): string {
	return stripControlSequences(text)
		.replace(/[\r\n\t]+/g, " ")
		.replace(/\s{2,}/g, " ")
		.trim();
}

function tailForWidth(text: string, max: number): string {
	if (max <= 0) return "";
	const chars = Array.from(text);
	if (chars.length <= max) return text;
	if (max === 1) return "…";
	return `…${chars.slice(chars.length - (max - 1)).join("")}`;
}

function sortNewestFirst(rows: LoadedBookmark[]): LoadedBookmark[] {
	return [...rows].sort((a, b) => {
		const aTime = Date.parse(a.record.createdAt);
		const bTime = Date.parse(b.record.createdAt);
		const delta = (Number.isNaN(bTime) ? 0 : bTime) - (Number.isNaN(aTime) ? 0 : aTime);
		return delta !== 0 ? delta : b.record.createdAt.localeCompare(a.record.createdAt);
	});
}

export async function showBookmarkManager(args: BookmarkManagerArgs): Promise<LoadedBookmark | undefined> {
	const { ctx, store, resolver, currentCwd, currentSessionDir } = args;
	const records = await store.list();
	const resolved = await Promise.all(records.map(record => resolver.resolve(record)));
	const projectRef = { cwd: currentCwd, sessionDir: currentSessionDir };
	const prepared: ManagerEntry[] = sortNewestFirst(resolved).map(row => ({
		row,
		key: bookmarkKey(row),
		haystack: [
			row.record.role,
			singleLine(row.record.snippet),
			singleLine(row.title),
			singleLine(row.projectPath),
			row.record.sessionId,
		]
			.join(" ")
			.toLowerCase(),
		inProject: isSameProject(projectRef, {
			projectPath: row.projectPath,
			sessionDir: row.sessionDir ?? row.record.sessionDir,
		}),
	}));

	return await ctx.ui.custom<LoadedBookmark | undefined>(
		(ui, theme, _keybindings, done) => {
			let entries = prepared;
			let scope: Scope = "project";
			let query = "";
			let filtered = entries;
			let selected = 0;
			let listHeight = 0;
			let offset = 0;
			let pendingDeleteKey: string | null = null;
			let deleting = false;
			let closePending = false;
			let pendingResult: LoadedBookmark | undefined;
			let settled = false;
			let disposed = false;

			const finish = (result: LoadedBookmark | undefined): void => {
				if (settled) return;
				settled = true;
				done(result);
			};

			const requestClose = (result: LoadedBookmark | undefined): void => {
				if (settled || closePending) return;
				if (deleting) {
					closePending = true;
					pendingResult = result;
					return;
				}
				finish(result);
			};

			const applyFilter = (): void => {
				const previous = filtered[selected];
				const previousKey = previous?.key;
				const previousIndex = selected;
				const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
				filtered = entries.filter(entry => {
					if (scope === "project" && !entry.inProject) return false;
					return tokens.every(token => entry.haystack.includes(token));
				});
				if (filtered.length === 0) {
					selected = 0;
					offset = 0;
					return;
				}
				const kept = previousKey ? filtered.findIndex(entry => entry.key === previousKey) : -1;
				selected = kept >= 0 ? kept : clamp(previousIndex, 0, filtered.length - 1);
			};
			applyFilter();

			const appendQuery = (text: string): void => {
				query += stripControlSequences(text).replace(/[\r\n\t]+/g, " ");
			};

			const deleteSelected = async (): Promise<void> => {
				if (deleting) return;
				const entry = filtered[selected];
				if (!entry) return;
				if (pendingDeleteKey !== entry.key) {
					pendingDeleteKey = entry.key;
					if (!disposed) ui.requestRender();
					return;
				}
				deleting = true;
				try {
					await store.remove(entry.row.record.sessionId, entry.row.record.entryId);
					entries = entries.filter(candidate => candidate.key !== entry.key);
					applyFilter();
				} catch (error) {
					ctx.ui.notify(`Delete failed: ${error instanceof Error ? error.message : String(error)}`, "error");
				} finally {
					deleting = false;
					pendingDeleteKey = null;
					if (closePending || disposed) finish(pendingResult);
					else ui.requestRender();
				}
			};

			return {
				render(width: number): string[] {
					const total = Math.max(3, ui.size().rows);
					const body = Math.max(0, total - 3);
					const visibleCount = body >= 2 ? Math.floor(body / 2) : 0;
					listHeight = visibleCount;

					const maxOffset = Math.max(0, filtered.length - visibleCount);
					offset = clamp(offset, 0, maxOffset);
					if (visibleCount === 0) offset = selected;
					else if (selected < offset) offset = selected;
					else if (selected >= offset + visibleCount) offset = selected - visibleCount + 1;

					const rows: string[] = [];
					const scopeLabel = scope === "project" ? "Current project" : "All projects";
					const counts =
						filtered.length === entries.length
							? `${entries.length}`
							: `${filtered.length}/${entries.length}`;
					rows.push(theme.bold(truncatePlain(`Bookmarks — ${scopeLabel} · ${counts}`, width)));
					const searchPrefix = "Search: ";
					const searchText = tailForWidth(
						singleLine(query) || "(type to filter)",
						Math.max(1, width - plainLength(searchPrefix)),
					);
					rows.push(truncatePlain(searchPrefix + searchText, width));

					if (filtered.length === 0) {
						rows.push(
							truncatePlain(entries.length === 0 ? "No bookmarks yet." : "No matching bookmarks.", width),
						);
					} else {
						const end = Math.min(filtered.length, offset + visibleCount);
						for (let index = offset; index < end; index++) {
							const entry = filtered[index];
							if (!entry) continue;
							const row = entry.row;
							const marker = row.available ? "" : " [unavailable]";
							const prefix = `${row.record.role} `;
							const available = Math.max(1, width - plainLength(prefix) - plainLength(marker));
							const snippet = truncatePlain(
								collapseSnippet(stripControlSequences(row.record.snippet)),
								available,
							);
							const first = `${prefix}${snippet}${marker}`;
							const second = `${singleLine(row.title)} · ${singleLine(row.projectPath)} · ${formatDate(
								row.record.createdAt,
							)}`;
							const isSelected = index === selected;
							const firstLine = truncatePlain(first, width);
							const secondLine = truncatePlain(second, width);
							if (isSelected) {
								rows.push(theme.bg("selectedBg", padPlain(firstLine, width)));
								rows.push(theme.bg("selectedBg", padPlain(secondLine, width)));
							} else {
								rows.push(firstLine);
								rows.push(theme.fg("dim", secondLine));
							}
						}
					}

					rows.push(truncatePlain(pendingDeleteKey ? PENDING_DELETE_FOOTER : FOOTER, width));
					return rows.slice(0, total);
				},
				handleInput(data: string): void {
					if (settled || closePending) return;
					let changed = false;
					for (const key of parseInputChunk(data)) {
						if (key.type === "escape") {
							if (deleting) {
								requestClose(undefined);
								return;
							}
							if (pendingDeleteKey) {
								pendingDeleteKey = null;
								changed = true;
								continue;
							}
							requestClose(undefined);
							return;
						}
						if (key.type === "ctrl-c") {
							requestClose(undefined);
							return;
						}
						if (key.type !== "delete" && pendingDeleteKey) {
							pendingDeleteKey = null;
							changed = true;
						}
						switch (key.type) {
							case "up":
								selected = clamp(selected - 1, 0, Math.max(0, filtered.length - 1));
								changed = true;
								break;
							case "down":
								selected = clamp(selected + 1, 0, Math.max(0, filtered.length - 1));
								changed = true;
								break;
							case "page-up":
								selected = clamp(selected - Math.max(1, listHeight), 0, Math.max(0, filtered.length - 1));
								changed = true;
								break;
							case "page-down":
								selected = clamp(selected + Math.max(1, listHeight), 0, Math.max(0, filtered.length - 1));
								changed = true;
								break;
							case "home":
								selected = 0;
								changed = true;
								break;
							case "end":
								selected = Math.max(0, filtered.length - 1);
								changed = true;
								break;
							case "tab":
								scope = scope === "project" ? "all" : "project";
								applyFilter();
								changed = true;
								break;
							case "enter": {
								const entry = filtered[selected];
								if (!entry) break;
								if (entry.row.available) {
									requestClose(entry.row);
									return;
								}
								ctx.ui.notify(entry.row.error ?? "Bookmark is unavailable.", "warning");
								break;
							}
							case "delete":
								void deleteSelected();
								break;
							case "backspace":
								if (query.length > 0) {
									query = Array.from(query).slice(0, -1).join("");
									applyFilter();
									changed = true;
								}
								break;
							case "text":
								appendQuery(key.text);
								applyFilter();
								changed = true;
								break;
							default:
								break;
						}
					}
					if (changed && !disposed) ui.requestRender();
				},
				dispose(): void {
					disposed = true;
				},
			};
		},
		{ overlay: true, fullscreen: true, mouse: "off" },
	);
}
