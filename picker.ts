import type { ExtensionCommandContext } from "@oh-my-pi/pi-coding-agent";
import { buildBookmarkRecord } from "./session";
import type { BookmarkStore } from "./store";
import { collapseSnippet, formatDate, padPlain, stripControlSequences, truncatePlain, wrapText } from "./text";
import type { BookmarkRecord, SessionSnapshot, TranscriptMessage } from "./types";
import { clamp, parseInputChunk, plainLength } from "./ui-utils";

export interface BookmarkPickerArgs {
	ctx: ExtensionCommandContext;
	store: BookmarkStore;
	snapshot: SessionSnapshot;
}

interface PickerEntry {
	message: TranscriptMessage;
	haystack: string;
}

const FOOTER = "↑↓ move · PgUp/PgDn · Enter toggle bookmark · Esc close";

function sourceMessages(snapshot: SessionSnapshot): TranscriptMessage[] {
	const seen = new Set<string>();
	const messages: TranscriptMessage[] = [];
	for (const entryId of snapshot.activeBranchMessageIds) {
		if (seen.has(entryId)) continue;
		const message = snapshot.messageById.get(entryId);
		if (!message) continue;
		seen.add(entryId);
		messages.push(message);
	}
	return messages;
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

export async function showBookmarkPicker(args: BookmarkPickerArgs): Promise<void> {
	const { ctx, store, snapshot } = args;
	const entries: PickerEntry[] = sourceMessages(snapshot).map(message => ({
		message,
		haystack: `${message.role} ${stripControlSequences(message.text)} ${stripControlSequences(
			message.snippet,
		)}`.toLowerCase(),
	}));
	const existing = new Map<string, BookmarkRecord>();
	for (const record of await store.list()) {
		if (record.sessionId === snapshot.sessionId) existing.set(record.entryId, record);
	}
	const title = singleLine(snapshot.title?.trim() || snapshot.sessionId);

	await ctx.ui.custom<void>(
		(ui, theme, _keybindings, done) => {
			let query = "";
			let filtered = entries;
			let selected = filtered.length - 1;
			let listHeight = 10;
			let offset = 0;
			let pendingToggle = false;
			let closePending = false;
			let settled = false;
			let disposed = false;
			let previewWidth = 0;
			let previewCache = new Map<string, string[]>();

			const finish = (): void => {
				if (settled) return;
				settled = true;
				done(undefined);
			};

			const requestClose = (): void => {
				if (settled || closePending) return;
				if (pendingToggle) {
					closePending = true;
					return;
				}
				finish();
			};

			const previewLinesFor = (message: TranscriptMessage, width: number): string[] => {
				if (width !== previewWidth) {
					previewWidth = width;
					previewCache = new Map();
				}
				let lines = previewCache.get(message.entryId);
				if (!lines) {
					const text = stripControlSequences(message.text).replace(/\r\n?/g, "\n");
					lines = text.trim()
						? text.split("\n").flatMap(part => (part.length === 0 ? [""] : wrapText(part, width)))
						: ["(empty message)"];
					previewCache.set(message.entryId, lines);
				}
				return lines;
			};

			const appendQuery = (text: string): void => {
				query += stripControlSequences(text).replace(/[\r\n\t]+/g, " ");
			};

			const refilter = (): void => {
				const previous = filtered[selected]?.message.entryId;
				const needle = query.trim().toLowerCase();
				filtered = needle ? entries.filter(entry => entry.haystack.includes(needle)) : entries;
				if (filtered.length === 0) {
					selected = 0;
					offset = 0;
					return;
				}
				const kept = previous ? filtered.findIndex(entry => entry.message.entryId === previous) : -1;
				selected = kept >= 0 ? kept : filtered.length - 1;
			};

			const moveTo = (index: number): void => {
				selected = clamp(index, 0, Math.max(0, filtered.length - 1));
			};

			const toggleSelected = async (): Promise<void> => {
				if (pendingToggle) return;
				const entry = filtered[selected];
				if (!entry) return;
				const message = entry.message;
				pendingToggle = true;
				try {
					const record = existing.get(message.entryId);
					if (record) {
						await store.remove(record.sessionId, record.entryId);
						existing.delete(message.entryId);
					} else {
						const created = buildBookmarkRecord(snapshot, message);
						await store.add(created);
						existing.set(message.entryId, created);
					}
				} catch (error) {
					ctx.ui.notify(
						`Bookmark failed: ${error instanceof Error ? error.message : String(error)}`,
						"error",
					);
				} finally {
					pendingToggle = false;
					if (closePending || disposed) finish();
					else ui.requestRender();
				}
			};

			return {
				render(width: number): string[] {
					const total = Math.max(3, ui.size().rows);
					const body = total - 3;
					const previewHeight = body >= 5 ? Math.min(8, Math.max(2, Math.floor(body / 3))) : 0;
					const separator = previewHeight > 0 ? 1 : 0;
					listHeight = Math.max(0, body - previewHeight - separator);

					const maxOffset = Math.max(0, filtered.length - listHeight);
					offset = clamp(offset, 0, maxOffset);
					if (listHeight === 0) offset = selected;
					else if (selected < offset) offset = selected;
					else if (selected >= offset + listHeight) offset = selected - listHeight + 1;

					const rows: string[] = [];
					rows.push(theme.bold(truncatePlain(`Bookmark a message — ${title}`, width)));
					const searchPrefix = "Search: ";
					const searchText = tailForWidth(
						singleLine(query) || "(type to filter)",
						Math.max(1, width - plainLength(searchPrefix)),
					);
					rows.push(truncatePlain(searchPrefix + searchText, width));

					const end = Math.min(filtered.length, offset + listHeight);
					for (let index = offset; index < end; index++) {
						const entry = filtered[index];
						if (!entry) continue;
						const message = entry.message;
						const star = existing.has(message.entryId) ? "★" : " ";
						const prefix = `${star} ${message.role} `;
						const available = Math.max(1, width - plainLength(prefix));
						const snippet = collapseSnippet(
							stripControlSequences(message.snippet || message.text),
							available,
						);
						const line = truncatePlain(prefix + snippet, width);
						rows.push(index === selected ? theme.bg("selectedBg", padPlain(line, width)) : line);
					}

					if (previewHeight > 0) {
						rows.push("");
						const preview = filtered[selected]?.message;
						const previewLines: string[] = [];
						if (!preview) {
							previewLines.push("No matching prompts or answers.");
						} else {
							previewLines.push(`${preview.role} · ${formatDate(preview.timestamp)}`);
							previewLines.push(...previewLinesFor(preview, Math.max(1, width)));
						}
						for (const line of previewLines.slice(0, previewHeight)) {
							rows.push(truncatePlain(line, width));
						}
					}

					rows.push(truncatePlain(FOOTER, width));
					return rows.slice(0, total);
				},
				handleInput(data: string): void {
					if (settled || closePending) return;
					let changed = false;
					for (const key of parseInputChunk(data)) {
						switch (key.type) {
							case "up":
								moveTo(selected - 1);
								changed = true;
								break;
							case "down":
								moveTo(selected + 1);
								changed = true;
								break;
							case "page-up":
								moveTo(selected - Math.max(1, listHeight));
								changed = true;
								break;
							case "page-down":
								moveTo(selected + Math.max(1, listHeight));
								changed = true;
								break;
							case "home":
								moveTo(0);
								changed = true;
								break;
							case "end":
								moveTo(filtered.length - 1);
								changed = true;
								break;
							case "enter":
								void toggleSelected();
								break;
							case "backspace":
								if (query.length > 0) {
									query = Array.from(query).slice(0, -1).join("");
									refilter();
									changed = true;
								}
								break;
							case "text":
								appendQuery(key.text);
								refilter();
								changed = true;
								break;
							case "escape":
							case "ctrl-c":
								requestClose();
								return;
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
