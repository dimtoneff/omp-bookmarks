import type { OverlayKey } from "./types";

const ESC = "\x1b";
const BRACKETED_PASTE_END = `${ESC}[201~`;
const MOD_SHIFT = 1;
const MOD_ALT = 2;
const MOD_CTRL = 4;
const KITTY_KP_0 = 57399;
const KITTY_FUNCTIONAL_START = 57344;
const KITTY_FUNCTIONAL_END = 57427;

export function clamp(value: number, min: number, max: number): number {
	return Math.min(Math.max(value, min), max);
}

export function plainLength(text: string): number {
	return Array.from(text).length;
}

interface EscapeParse {
	key?: OverlayKey;
	next: number;
	pasteStart?: boolean;
}

function key(type: Exclude<OverlayKey["type"], "text">): OverlayKey {
	return { type };
}

function cleanText(input: string): string {
	return input.replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
}

function normalizePaste(input: string): string {
	return cleanText(input.replace(/[\r\n\t]/g, " "));
}

function modifierState(field: string | undefined): { bits: number; event: number } {
	const [modsPart, eventPart] = (field ?? "1").split(":");
	const mods = Number.parseInt(modsPart, 10);
	const event = Number.parseInt(eventPart ?? "1", 10);
	return {
		bits: Number.isFinite(mods) ? Math.max(0, mods - 1) : 0,
		event: Number.isFinite(event) ? event : 1,
	};
}

function textFromField(field: string | undefined): string | undefined {
	if (!field) return undefined;
	const parts = field.split(":");
	const codes = parts.map(part => Number.parseInt(part, 10));
	if (codes.length > 0 && codes.every(code => Number.isFinite(code) && code >= 0 && code <= 0x10ffff)) {
		return String.fromCodePoint(...codes);
	}
	return field;
}

function unicodeKey(cp: number, bits: number, text?: string): OverlayKey | undefined {
	switch (cp) {
		case 27:
		case 57344:
			return key("escape");
		case 13:
		case 57345:
		case 57414:
			return key("enter");
		case 9:
		case 57346:
			return key("tab");
		case 8:
		case 127:
		case 57347:
			return key("backspace");
		case 3:
			return key("ctrl-c");
		case 99:
			if ((bits & MOD_CTRL) !== 0) return key("ctrl-c");
			break;
		case 57349:
		case 57426:
			return key("delete");
		case 57352:
		case 57419:
			return key("up");
		case 57353:
		case 57420:
			return key("down");
		case 57354:
		case 57421:
			return key("page-up");
		case 57355:
		case 57422:
			return key("page-down");
		case 57356:
		case 57423:
		case 57427:
			return key("home");
		case 57357:
		case 57424:
			return key("end");
		default:
			break;
	}

	if (cp >= KITTY_KP_0 && cp <= KITTY_KP_0 + 9) {
		return (bits & (MOD_ALT | MOD_CTRL)) === 0
			? { type: "text", text: String(cp - KITTY_KP_0) }
			: undefined;
	}
	if (cp >= KITTY_FUNCTIONAL_START && cp <= KITTY_FUNCTIONAL_END) return undefined;
	if ((bits & (MOD_ALT | MOD_CTRL)) !== 0) return undefined;
	if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f)) return undefined;

	const raw = text && text.length > 0 ? text : String.fromCodePoint(cp);
	const cleaned = cleanText(raw);
	return cleaned.length > 0 ? { type: "text", text: cleaned } : undefined;
}

function kittyKey(params: string): OverlayKey | undefined {
	const [keyField = "", modsField, textFieldValue] = params.split(";");
	const [cpPart, shiftedPart] = keyField.split(":");
	const cp = Number.parseInt(cpPart, 10);
	if (!Number.isFinite(cp)) return undefined;
	const { bits, event } = modifierState(modsField);
	if (event === 3) return undefined;

	let effective = cp;
	if ((bits & MOD_SHIFT) !== 0 && shiftedPart) {
		const shifted = Number.parseInt(shiftedPart, 10);
		if (Number.isFinite(shifted)) effective = shifted;
	}
	return unicodeKey(effective, bits, textFromField(textFieldValue));
}

function modifyOtherKeys(params: string): OverlayKey | undefined {
	const parts = params.split(";");
	if (parts.length < 3) return undefined;
	const { bits } = modifierState(parts[1]);
	const cp = Number.parseInt(parts[2], 10);
	return Number.isFinite(cp) ? unicodeKey(cp, bits) : undefined;
}

function csiKey(final: string, params: string): OverlayKey | undefined {
	if (params.startsWith("<")) {
		const button = Number.parseInt(params.slice(1), 10);
		if (Number.isFinite(button) && final === "M") {
			const base = button & 0b1100011;
			if (base === 64) return key("up");
			if (base === 65) return key("down");
		}
		return undefined;
	}
	if (final === "u") return kittyKey(params);

	const parts = params.split(";");
	const number = parts[0];
	const event = (parts[1] ?? "").split(":")[1];
	if (event === "3") return undefined;

	if (final === "~") {
		if (number === "27") return modifyOtherKeys(params);
		if (number === "1" || number === "7") return key("home");
		if (number === "4" || number === "8") return key("end");
		if (number === "5") return key("page-up");
		if (number === "6") return key("page-down");
		if (number === "3") return key("delete");
		return undefined;
	}

	switch (final) {
		case "A":
			return key("up");
		case "B":
			return key("down");
		case "H":
			return key("home");
		case "F":
			return key("end");
		default:
			return undefined;
	}
}

function parseCsi(data: string, start: number): EscapeParse {
	let index = start;
	while (index < data.length) {
		const code = data.charCodeAt(index);
		if (code >= 0x40 && code <= 0x7e) {
			const final = data[index];
			const params = data.slice(start, index);
			const next = index + 1;
			if (final === "~" && params === "200") return { pasteStart: true, next };
			if (final === "M" && params === "") {
				const available = Math.min(3, data.length - next);
				if (available > 0) {
					const base = (data.charCodeAt(next) - 32) & 0b1100011;
					if (base === 64) return { key: key("up"), next: next + available };
					if (base === 65) return { key: key("down"), next: next + available };
				}
				return { next: next + available };
			}
			return { key: csiKey(final, params), next };
		}
		index++;
	}
	return { next: data.length };
}

function parseSs3(data: string, start: number): EscapeParse {
	if (start >= data.length) return { next: start };
	const next = start + 1;
	switch (data[start]) {
		case "A":
			return { key: key("up"), next };
		case "B":
			return { key: key("down"), next };
		case "H":
			return { key: key("home"), next };
		case "F":
			return { key: key("end"), next };
		default:
			return { next };
	}
}

function parseEscape(data: string, start: number): EscapeParse {
	const after = start + 1;
	if (after >= data.length) return { key: key("escape"), next: after };
	if (data[after] === "[") return parseCsi(data, after + 1);
	if (data[after] === "O") return parseSs3(data, after + 1);
	return { next: after };
}

export function parseInputChunk(data: string): OverlayKey[] {
	const keys: OverlayKey[] = [];
	let index = 0;
	let textStart = 0;

	const flushText = (end: number) => {
		if (end > textStart) {
			const text = cleanText(data.slice(textStart, end));
			if (text.length > 0) keys.push({ type: "text", text });
		}
		textStart = end;
	};

	while (index < data.length) {
		const char = data[index];
		const code = data.charCodeAt(index);
		if (char === ESC) {
			flushText(index);
			const parsed = parseEscape(data, index);
			if (parsed.pasteStart) {
				const marker = data.indexOf(BRACKETED_PASTE_END, parsed.next);
				const bodyEnd = marker === -1 ? data.length : marker;
				const body = normalizePaste(data.slice(parsed.next, bodyEnd));
				if (body.length > 0) keys.push({ type: "text", text: body });
				index = marker === -1 ? data.length : marker + BRACKETED_PASTE_END.length;
			} else {
				if (parsed.key) keys.push(parsed.key);
				index = parsed.next;
			}
			textStart = index;
			continue;
		}
		if (code === 0x03) {
			flushText(index);
			keys.push(key("ctrl-c"));
			index++;
			textStart = index;
			continue;
		}
		if (char === "\r" || char === "\n") {
			flushText(index);
			keys.push(key("enter"));
			index++;
			textStart = index;
			continue;
		}
		if (char === "\t") {
			flushText(index);
			keys.push(key("tab"));
			index++;
			textStart = index;
			continue;
		}
		if (code === 0x7f || code === 0x08) {
			flushText(index);
			keys.push(key("backspace"));
			index++;
			textStart = index;
			continue;
		}
		if (code < 0x20) {
			flushText(index);
			index++;
			textStart = index;
			continue;
		}
		index++;
	}
	flushText(data.length);
	return keys;
}
