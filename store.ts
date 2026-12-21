import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import * as fs from "node:fs/promises";
import { homedir } from "node:os";
import * as path from "node:path";
import { collapseSnippet } from "./text";
import type { BookmarkRecord } from "./types";

function nonEmpty(value: string | undefined): string | undefined {
	return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

export function resolveAgentDir(piLike?: { pi?: { getAgentDir?: () => string } }): string {
	const base =
		nonEmpty(piLike?.pi?.getAgentDir?.()) ??
		nonEmpty(process.env.PI_CODING_AGENT_DIR) ??
		path.join(homedir(), ".omp", "agent");
	return path.resolve(base);
}

export function sessionsRootFor(agentDir: string): string {
	const local = path.join(agentDir, "sessions");
	if (process.platform === "win32") return local;
	const dataHome = process.env.XDG_DATA_HOME || path.join(homedir(), ".local", "share");
	const sharedRoot = path.join(dataHome, "omp");
	return existsSync(sharedRoot) ? path.join(sharedRoot, "sessions") : local;
}

export function normalizePathForCompare(input: string): string {
	let resolved = path.resolve(input);
	try {
		resolved = realpathSync.native(resolved);
	} catch {
		// Missing paths cannot be resolved; the lexical path is still comparable.
	}
	if (process.platform === "win32") resolved = resolved.toLowerCase();
	const trailingSeparators = /[\\/]+$/;
	if (resolved.length > 1 && trailingSeparators.test(resolved)) {
		const stripped = resolved.replace(trailingSeparators, "");
		resolved = /^[a-z]:$/.test(stripped) ? `${stripped}\\` : stripped;
	}
	return resolved;
}

function present(value: string | undefined): value is string {
	return typeof value === "string" && value.length > 0;
}

export function isSameProject(
	current: { cwd: string; sessionDir?: string },
	target: { projectPath: string; sessionDir?: string },
): boolean {
	if (present(current.cwd) && present(target.projectPath)) {
		return normalizePathForCompare(current.cwd) === normalizePathForCompare(target.projectPath);
	}
	if (present(current.sessionDir) && present(target.sessionDir)) {
		return normalizePathForCompare(current.sessionDir) === normalizePathForCompare(target.sessionDir);
	}
	return false;
}

function nonEmptyString(value: unknown): string | undefined {
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function validateBookmarkRecord(value: unknown): BookmarkRecord | null {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
	const raw = value as Record<string, unknown>;
	if (raw.version !== 1) return null;

	const sessionId = nonEmptyString(raw.sessionId);
	const entryId = nonEmptyString(raw.entryId);
	const sessionFile = nonEmptyString(raw.sessionFile);
	const projectPath = nonEmptyString(raw.projectPath);
	const createdAt = nonEmptyString(raw.createdAt);
	const role = raw.role === "prompt" || raw.role === "answer" ? raw.role : undefined;
	if (!sessionId || !entryId || !sessionFile || !projectPath || !createdAt || !role) return null;
	if (!path.isAbsolute(sessionFile)) return null;
	if (Number.isNaN(new Date(createdAt).getTime())) return null;
	if (typeof raw.snippet !== "string" || raw.snippet.length === 0) return null;
	const snippet = collapseSnippet(raw.snippet);
	if (!snippet) return null;

	const record: BookmarkRecord = {
		version: 1,
		sessionId,
		entryId,
		sessionFile,
		projectPath,
		role,
		snippet,
		createdAt,
	};

	if (raw.sessionDir !== undefined) {
		if (typeof raw.sessionDir !== "string") return null;
		if (raw.sessionDir.length > 0) {
			if (!path.isAbsolute(raw.sessionDir)) return null;
			record.sessionDir = raw.sessionDir;
		}
	}
	if (raw.messageTimestamp !== undefined) {
		if (typeof raw.messageTimestamp === "number") {
			if (!Number.isFinite(raw.messageTimestamp)) return null;
			record.messageTimestamp = raw.messageTimestamp;
		} else if (typeof raw.messageTimestamp === "string" && raw.messageTimestamp.length > 0) {
			record.messageTimestamp = raw.messageTimestamp;
		} else {
			return null;
		}
	}
	if (raw.sessionTitle !== undefined) {
		if (typeof raw.sessionTitle !== "string") return null;
		if (raw.sessionTitle.length > 0) record.sessionTitle = raw.sessionTitle;
	}
	return record;
}

function bookmarkFileName(sessionId: string, entryId: string): string {
	return `${createHash("sha256").update(`${sessionId}\u0000${entryId}`).digest("hex")}.json`;
}

async function quarantineFile(file: string): Promise<void> {
	let target = `${file}.corrupt`;
	try {
		await fs.access(target);
		target = `${file}.${Date.now()}.corrupt`;
	} catch {
		// No existing quarantine copy: use the plain suffix.
	}
	try {
		await fs.rename(file, target);
	} catch {
		// Quarantine is best effort; an unreadable record is still skipped.
	}
}

async function writeJsonAtomically(file: string, record: BookmarkRecord): Promise<void> {
	const dir = path.dirname(file);
	await fs.mkdir(dir, { recursive: true });
	const temp = path.join(
		dir,
		`.${path.basename(file)}.${process.pid}.${Date.now().toString(36)}.${Math.random().toString(36).slice(2)}.tmp`,
	);
	try {
		await fs.writeFile(temp, `${JSON.stringify(record, null, 2)}\n`, "utf8");
		await fs.rename(temp, file);
	} catch (error) {
		await fs.rm(temp, { force: true }).catch(() => undefined);
		throw error;
	}
}

export class BookmarkStore {
	private readonly dir: string;

	constructor(dir: string) {
		this.dir = dir;
	}

	private fileFor(sessionId: string, entryId: string): string {
		return path.join(this.dir, bookmarkFileName(sessionId, entryId));
	}

	async list(): Promise<BookmarkRecord[]> {
		let names: string[];
		try {
			names = await fs.readdir(this.dir);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
			throw error;
		}

		const records: BookmarkRecord[] = [];
		for (const name of names.sort()) {
			if (name.startsWith(".") || !name.endsWith(".json")) continue;
			const file = path.join(this.dir, name);
			let raw: string;
			try {
				raw = await fs.readFile(file, "utf8");
			} catch {
				continue;
			}
			let parsed: unknown;
			try {
				parsed = JSON.parse(raw);
			} catch {
				await quarantineFile(file);
				continue;
			}
			const record = validateBookmarkRecord(parsed);
			if (!record) {
				await quarantineFile(file);
				continue;
			}
			records.push(record);
		}
		return records;
	}

	async add(record: BookmarkRecord): Promise<void> {
		const normalized = validateBookmarkRecord(record);
		if (!normalized) throw new Error("Invalid bookmark record");
		await writeJsonAtomically(this.fileFor(normalized.sessionId, normalized.entryId), normalized);
	}

	async remove(sessionId: string, entryId: string): Promise<void> {
		try {
			await fs.unlink(this.fileFor(sessionId, entryId));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	}
}
