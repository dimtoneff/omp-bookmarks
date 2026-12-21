# omp-bookmarks

omp-bookmarks adds two slash commands to the omp terminal UI. `/bookmark` marks a prompt or an assistant answer in the current session. `/bookmarks` browses, searches, opens, and deletes bookmarks across every project and session. Each bookmark is a plain JSON file in the agent directory, so it survives restarts and project changes, and it outlives the session it came from.

## Install

The plugin is source-linked: omp loads `index.ts` directly.

```
omp plugin link <path-to-omp-bookmarks>
```

`package.json` is the only manifest. It declares `"omp": { "extensions": ["./index.ts"] }`. There is no build step and no generated bundle.

## Commands

Both commands take no arguments. Any text after the command name is ignored.

### /bookmark

Bookmark a prompt or an assistant answer in this session.

1. The command needs the interactive TUI of a main agent session (`agent.kind === "main"`, `hasUI`, `mode === "tui"`). Anywhere else it notifies `Bookmarks are only available in the interactive terminal UI of the main session.` and returns.
2. It needs a persistent session file. An in-memory session gets `Bookmarking requires a persistent session file; this session is in-memory.`
3. If the active branch has no user prompts or assistant answers, it notifies `No user prompts or assistant answers to bookmark in this session.` and returns.
4. Otherwise the picker opens:
   - The list shows the active branch's messages in branch order, with the newest selected.
   - Typing filters over role, text, and snippet. Backspace edits the query.
   - `Up`/`Down`, `PgUp`/`PgDn`, and `Home`/`End` move. `Enter` toggles the bookmark on the selected message, adding or removing it. `Esc` and `Ctrl-C` close.
   - `★` marks a message that is already bookmarked.
   - When the terminal is tall enough, a preview pane shows the selected message's role, date, and wrapped text.
   - Footer: `↑↓ move · PgUp/PgDn · Enter toggle bookmark · Esc close`.
   - A failed add or remove notifies `Bookmark failed: <message>`.

### /bookmarks

Manage bookmarks across projects.

1. Same TUI and main-session requirement as `/bookmark`.
2. The manager opens with every stored bookmark, newest first:
   - Scope starts at `Current project`. `Tab` switches to `All projects` and back. Project matching compares the current working directory with the bookmark's project path, case-insensitively on Windows, and falls back to session directories when either path is empty.
   - Typing filters. Every whitespace-separated token must match the role, snippet, session title, project path, or session id. Backspace edits the query.
   - `Up`/`Down`, `PgUp`/`PgDn`, and `Home`/`End` move. `Enter` opens. `Delete` twice removes. `Esc` and `Ctrl-C` close; while a delete waits for confirmation, `Esc` only cancels it.
   - Each row shows the role and snippet on the first line, and the title, project path, and creation date on the second. An unavailable bookmark is marked `[unavailable]`.
   - Footer: `↑↓ move · Tab scope · Enter open · Delete remove · Esc close`. During delete confirmation it reads `Press Delete again to remove bookmark · Esc cancel`.
   - A failed delete notifies `Delete failed: <message>`.
3. Opening an available bookmark:
   - If the bookmark belongs to the current session, the transcript viewer opens directly.
   - Otherwise, when the current session is busy (not idle, or with pending messages), a `Switch sessions?` confirmation warns that switching aborts the active turn. omp then loads the session file with `switchSession`, and a cancelled switch reports `Session switch cancelled.`
   - The viewer is a full-screen overlay of the bookmarked message's branch. The target message is marked `▶` and `(bookmarked)`. `Up`/`Down`, `PgUp`/`PgDn`, and `Home`/`End` scroll. `Esc`/`Ctrl-C` closes. An off-branch target shows `Older branch (session history unchanged)`.
4. An unavailable bookmark notifies its stored reason, or `Bookmark is unavailable.` when none was stored, instead of opening.

## Configuration and state

No settings, no plugin-specific environment variables, no timers, and no background work.

The agent directory is the first match of:

1. `pi.getAgentDir()`
2. `PI_CODING_AGENT_DIR`
3. `~/.omp/agent`

Bookmarks live in `<agentDir>/bookmarks/`, one JSON file per bookmark, named `sha256("<sessionId>\0<entryId>").json`. Each record holds:

| Field | Meaning |
| --- | --- |
| `version` | Always `1`. |
| `sessionId`, `entryId` | The session and message entry the bookmark points at. |
| `sessionFile` | Absolute path to the session `.jsonl` file. |
| `projectPath` | The session's working directory. |
| `sessionDir` | Optional absolute session directory. |
| `role` | `prompt` or `answer`. |
| `snippet` | Collapsed, control-sequence-free preview text (default cap 160 chars). |
| `messageTimestamp` | Optional number or string from the message. |
| `sessionTitle` | Optional session title. |
| `createdAt` | ISO timestamp of when the bookmark was made. |

Writes are atomic: a temp file, then a rename. On list, every file is validated; a file that does not parse or does not validate is renamed to `<file>.corrupt` (or `<file>.<timestamp>.corrupt` when that name is taken) and skipped. Removing a bookmark deletes its file, and a missing file is not an error.

Sessions are looked up under `<agentDir>/sessions` on Windows. On other platforms the root is `$XDG_DATA_HOME/omp/sessions` (default `~/.local/share/omp/sessions`) when `$XDG_DATA_HOME/omp` exists, otherwise `<agentDir>/sessions`. To find a bookmark's session, the resolver checks the current session first, then the stored `sessionFile`, then `<sessionsRoot>/<project>/` and its immediate subdirectories for `${sessionId}.jsonl` files. It stops after visiting 20,000 files, and it caches parsed snapshots per path (case-insensitively on Windows).

## How it works

- `/bookmark` builds a snapshot from the live session manager. The picker reads only that snapshot's active branch.
- `/bookmarks` resolves every stored record to a snapshot, from the current session or from files under the sessions root. This is why a bookmark opens even when its session is not current. The manager returns the chosen row; `index.ts` then switches sessions if needed and hands the snapshot to the viewer.
- All rendering is control-sequence-safe: ANSI escapes and control characters are stripped before text is displayed.

## Files

| File | Responsibility |
| --- | --- |
| `index.ts` | Extension entry point: resolves the agent dir and store, registers `/bookmark` and `/bookmarks`, guards for the main TUI, and opens the viewer after an optional session switch. |
| `manager.ts` | The `/bookmarks` manager overlay: scope toggle, filtering, two-step delete, selection. |
| `picker.ts` | The `/bookmark` picker overlay: active-branch message list, search, preview, add/remove toggle. |
| `viewer.ts` | The transcript viewer overlay: renders a branch with the target highlighted, handles scrolling. |
| `session.ts` | Session snapshot building from a live session manager or a session file, bookmark record creation, viewer branch selection, and `SessionResolver` for finding a bookmark's session on disk. |
| `store.ts` | Agent dir and sessions root resolution, path comparison, bookmark validation, and `BookmarkStore` (`list`, `add`, `remove`) with atomic writes and quarantine. |
| `text.ts` | ANSI/control-sequence stripping, snippet collapsing, terminal-width-aware wrapping, truncation, padding, and date formatting. |
| `types.ts` | Shared types: bookmark record, transcript message, session snapshot, loaded bookmark, overlay key, and UI/theme interfaces. |
| `ui-utils.ts` | `parseInputChunk` for raw terminal input (CSI, SS3, Kitty keyboard protocol, modifyOtherKeys, bracketed paste), plus `clamp` and `plainLength`. |
| `package.json` | Plugin manifest: name, version, description, and the `omp.extensions` entry. |
| `README.md` | This document. |

## Development

- Edit the TypeScript sources in place. omp loads `index.ts` through `package.json`.
- Check that it bundles with Bun:

  ```
  bun build index.ts --target=bun --outfile=/tmp/omp-bookmarks.js
  ```

- Width calculations use `Bun.stringWidth` when the runtime exposes it, and fall back to counting code points.
- The overlays are plain `ctx.ui.custom` components with `render`, `handleInput`, and `dispose`. They open with `{ overlay: true, fullscreen: true, mouse: "off" }`.
