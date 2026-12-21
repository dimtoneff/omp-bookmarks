const ANSI_OSC = /(?:\u001b\]|\u009d)[\s\S]*?(?:\u0007|\u001b\\|\u009c|$)/g;
const ANSI_STRING = /(?:\u001b[P^_]|[\u0090\u009e\u009f])[\s\S]*?(?:\u001b\\|\u009c|$)/g;
const ANSI_CSI = /(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]/g;
const ANSI_CHARSET = /\u001b[()#][0-9A-Za-z]/g;
const ANSI_ESCAPE = /\u001b[\u0020-\u007e]/g;
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
const TAB_WIDTH = 4;
// Bun exposes stringWidth at runtime; bun-types is not a dependency of this extension.
const runtimeBun = globalThis as unknown as { Bun?: { stringWidth?: (value: string) => number } };

function cellWidth(text: string): number {
	const bun = runtimeBun.Bun;
	return bun && typeof bun.stringWidth === "function" ? bun.stringWidth(text) : Array.from(text).length;
}

function expandTabs(line: string): string {
	if (!line.includes("\t")) return line;
	let expanded = "";
	let column = 0;
	for (const char of Array.from(line)) {
		if (char === "\t") {
			const spaces = TAB_WIDTH - (column % TAB_WIDTH);
			expanded += " ".repeat(spaces);
			column += spaces;
		} else {
			expanded += char;
			column += cellWidth(char);
		}
	}
	return expanded;
}

function breakToken(token: string, limit: number): string[] {
	const chunks: string[] = [];
	let chunk = "";
	let chunkWidth = 0;
	for (const char of Array.from(token)) {
		const charWidth = cellWidth(char);
		if (chunkWidth > 0 && chunkWidth + charWidth > limit) {
			chunks.push(chunk);
			chunk = "";
			chunkWidth = 0;
		}
		chunk += char;
		chunkWidth += charWidth;
	}
	if (chunk.length > 0) chunks.push(chunk);
	return chunks;
}

export function stripControlSequences(input: string): string {
	return input
		.replace(/\r\n/g, "\n")
		.replace(ANSI_OSC, "")
		.replace(ANSI_STRING, "")
		.replace(ANSI_CSI, "")
		.replace(ANSI_CHARSET, "")
		.replace(ANSI_ESCAPE, "")
		.replace(CONTROL_CHARS, "");
}

export function collapseSnippet(input: string, maxChars = 160): string {
	const limit = Math.max(0, Math.floor(maxChars));
	const snippet = stripControlSequences(input).replace(/\s+/g, " ").trim();
	const chars = Array.from(snippet);
	if (chars.length <= limit) return snippet;
	if (limit === 0) return "";
	return `${chars.slice(0, limit - 1).join("")}…`;
}

export function wrapText(input: string, width: number): string[] {
	const limit = Math.max(1, Math.floor(width));
	const lines = stripControlSequences(input.replace(/\r\n?/g, "\n")).split("\n");
	const wrapped: string[] = [];

	for (const rawLine of lines) {
		const line = expandTabs(rawLine);
		if (line.length === 0) {
			wrapped.push("");
			continue;
		}

		let current = "";
		let currentWidth = 0;
		const flush = () => {
			wrapped.push(current);
			current = "";
			currentWidth = 0;
		};
		const appendChunks = (chunks: string[]) => {
			for (let index = 0; index < chunks.length; index += 1) {
				const chunk = chunks[index] ?? "";
				if (index < chunks.length - 1) {
					wrapped.push(chunk);
				} else {
					current = chunk;
					currentWidth = cellWidth(chunk);
				}
			}
		};

		for (const token of line.match(/\s+|\S+/g) ?? []) {
			const tokenWidth = cellWidth(token);
			if (currentWidth + tokenWidth <= limit) {
				current += token;
				currentWidth += tokenWidth;
				continue;
			}
			if (/^\s+$/.test(token)) {
				if (currentWidth > 0) flush();
				continue;
			}
			if (currentWidth > 0) flush();
			appendChunks(breakToken(token, limit));
		}
		if (currentWidth > 0) wrapped.push(current);
	}

	return wrapped;
}

export function truncatePlain(input: string, width: number): string {
	const limit = Math.max(0, Math.floor(width));
	if (cellWidth(input) <= limit) return input;
	if (limit === 0) return "";
	if (limit === 1) return "…";
	const chars = Array.from(input);
	let low = 0;
	let high = chars.length;
	while (low < high) {
		const middle = Math.ceil((low + high) / 2);
		if (cellWidth(chars.slice(0, middle).join("")) + 1 <= limit) low = middle;
		else high = middle - 1;
	}
	return `${chars.slice(0, low).join("")}…`;
}

export function padPlain(input: string, width: number): string {
	const limit = Math.max(0, Math.floor(width));
	const length = cellWidth(input);
	return length >= limit ? input : input + " ".repeat(limit - length);
}

export function formatDate(input: string | number | undefined): string {
	if (input === undefined) return "—";
	const date = typeof input === "number" ? new Date(input) : new Date(input.trim());
	if (Number.isNaN(date.getTime())) return "—";
	const pad = (value: number) => String(value).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
