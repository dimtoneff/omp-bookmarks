import type { ExtensionCommandContext } from "@oh-my-pi/pi-coding-agent";
import { buildViewerBranch } from "./session";
import { padPlain, stripControlSequences, truncatePlain, wrapText } from "./text";
import type { SessionSnapshot, ThemeLike, TranscriptMessage, ViewerBranch } from "./types";
import { clamp, parseInputChunk } from "./ui-utils";

export interface TranscriptViewerArgs {
	ctx: ExtensionCommandContext;
	snapshot: SessionSnapshot;
	targetEntryId: string;
}

interface ViewerLayout {
	lines: string[];
	targetStart: number;
}

interface ViewerRows {
	render(width: number): string[];
	handleInput(data: string): void;
	dispose(): void;
}

interface ViewerRowsArgs {
	ui: { requestRender(): void; size(): { columns: number; rows: number } };
	theme: ThemeLike;
	branch: ViewerBranch;
	snapshot: SessionSnapshot;
	done: (result: void) => void;
}

function buildLayout(
	messages: TranscriptMessage[],
	targetIndex: number,
	width: number,
	theme: ThemeLike,
): ViewerLayout {
	const lines: string[] = [];
	let targetStart = 0;
	for (let index = 0; index < messages.length; index++) {
		const message = messages[index];
		if (index > 0) lines.push("");
		const isTarget = index === targetIndex;
		if (isTarget) targetStart = lines.length;

		const label = message.role === "prompt" ? "PROMPT" : "ANSWER";
		const headerText = `${isTarget ? "▶ " : ""}${label}${isTarget ? " (bookmarked)" : ""}`;
		const header = truncatePlain(headerText, width);
		if (isTarget) {
			lines.push(theme.bg("selectedBg", theme.bold(padPlain(header, width))));
		} else {
			lines.push(theme.fg(message.role === "prompt" ? "accent" : "muted", header));
		}

		const text = stripControlSequences(message.text ?? "").replace(/\r\n?/g, "\n");
		const wrapped = text
			.split("\n")
			.flatMap(part => (part.length === 0 ? [""] : wrapText(part, width)));
		for (const line of wrapped) {
			if (isTarget) lines.push(theme.bg("selectedBg", padPlain(line, width)));
			else if (message.role === "prompt") lines.push(theme.fg("accent", line));
			else lines.push(line);
		}
	}
	return { lines, targetStart };
}

function createViewerRows(args: ViewerRowsArgs): ViewerRows {
	const { ui, theme, branch, snapshot, done } = args;
	let cachedWidth = -1;
	let cachedLayout: ViewerLayout | undefined;
	const headerRows = branch.mode === "off-branch" ? 2 : 1;
	let scroll = 0;

	const title = stripControlSequences(snapshot.title ?? "").replace(/\s+/g, " ").trim() || "Session";

	function header(width: number): string[] {
		const lines = [theme.bold(truncatePlain(`Bookmarks · ${title}`, width))];
		if (branch.mode === "off-branch") {
			lines.push(theme.fg("warning", truncatePlain("Older branch (session history unchanged)", width)));
		}
		return lines;
	}

	function footer(width: number): string[] {
		const full = "Up/Down  PgUp/PgDn  Home/End  Esc";
		const compact = "Up/Dn PgUp/Dn Esc";
		const text = width >= full.length ? full : width >= compact.length ? compact : "Esc";
		return [theme.fg("dim", truncatePlain(text, width))];
	}

	function bodyHeight(): number {
		const rows = Math.max(1, ui.size().rows);
		const head = Math.min(headerRows, Math.max(0, rows - 1));
		return Math.max(0, rows - head - 1);
	}

	function layoutFor(width: number): ViewerLayout {
		const safeWidth = Math.max(1, width);
		if (!cachedLayout || cachedWidth !== safeWidth) {
			cachedLayout = buildLayout(branch.messages, branch.targetIndex, safeWidth, theme);
			cachedWidth = safeWidth;
		}
		return cachedLayout;
	}

	function maxScroll(width: number): number {
		return Math.max(0, layoutFor(width).lines.length - bodyHeight());
	}

	function scrollBy(delta: number): void {
		const width = Math.max(1, ui.size().columns);
		scroll = clamp(scroll + delta, 0, maxScroll(width));
	}

	const initialWidth = Math.max(1, ui.size().columns);
	scroll = clamp(
		layoutFor(initialWidth).targetStart - Math.floor(bodyHeight() / 3),
		0,
		maxScroll(initialWidth),
	);

	return {
		render(width: number): string[] {
			const safeWidth = Math.max(1, width);
			const rows = Math.max(1, ui.size().rows);
			const foot = footer(safeWidth);
			const head = header(safeWidth).slice(0, Math.max(0, rows - foot.length));
			const bodyRows = Math.max(0, rows - head.length - foot.length);
			const layout = layoutFor(safeWidth);
			scroll = clamp(scroll, 0, Math.max(0, layout.lines.length - bodyRows));

			const out = [...head];
			for (let row = 0; row < bodyRows; row++) {
				out.push(layout.lines[scroll + row] ?? "");
			}
			out.push(...foot);
			return out;
		},

		handleInput(data: string): void {
			let changed = false;
			for (const input of parseInputChunk(data)) {
				const width = Math.max(1, ui.size().columns);
				switch (input.type) {
					case "up":
						scrollBy(-1);
						changed = true;
						break;
					case "down":
						scrollBy(1);
						changed = true;
						break;
					case "page-up":
						scrollBy(-bodyHeight());
						changed = true;
						break;
					case "page-down":
						scrollBy(bodyHeight());
						changed = true;
						break;
					case "home":
						scroll = 0;
						changed = true;
						break;
					case "end":
						scroll = maxScroll(width);
						changed = true;
						break;
					case "escape":
					case "ctrl-c":
						done(undefined);
						return;
					default:
						break;
				}
			}
			if (changed) ui.requestRender();
		},

		dispose(): void {},
	};
}

export async function showTranscriptViewer(args: TranscriptViewerArgs): Promise<void> {
	const { ctx, snapshot, targetEntryId } = args;
	let branch: ViewerBranch;
	try {
		branch = buildViewerBranch(snapshot, targetEntryId);
	} catch (error) {
		ctx.ui.notify(`Bookmarks: ${error instanceof Error ? error.message : String(error)}`, "error");
		return;
	}

	const target = branch.messages[branch.targetIndex];
	if (!target || target.entryId !== targetEntryId) {
		ctx.ui.notify("Bookmarks: bookmark entry is not part of this session transcript.", "error");
		return;
	}

	await ctx.ui.custom<void>(
		(ui, theme, _keybindings, done) =>
			createViewerRows({ ui, theme: theme as ThemeLike, branch, snapshot, done }),
		{ overlay: true, fullscreen: true, mouse: "off" },
	);
}
