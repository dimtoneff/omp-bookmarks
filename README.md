# omp-bookmarks

An omp extension that adds two slash commands to the interactive terminal UI: `/bookmark` marks a prompt or assistant answer in the current session, and `/bookmarks` browses, searches, opens, and deletes bookmarks across every project and session. Bookmarks are plain JSON files kept in the agent directory, so they outlive the session they came from.

## Features

- `/bookmark` opens a picker over the current session's active branch, with type-to-filter search, a preview pane, and toggle-on/off bookmarking.
- `/bookmarks` opens a manager over all stored bookmarks, newest first, with a current-project scope that can be switched to all projects.
- Opening a bookmark loads its session file, optionally switches to that session, and shows the surrounding transcript with the bookmarked message highlighted.
- Deleting is two-step in the manager (press Delete again to confirm).
- Bookmarks survive restarts, project changes, and session deletion because they are stored per agent, not per session.
- Corrupt or unreadable bookmark files are quarantined instead of breaking the list.
- All rendering is control-sequence-safe: ANSI escapes and control characters are stripped before text is displayed.

## Commands / Usage

Both commands take no arguments; anything passed after the command name is ignored.

### `/bookmark`

Bookmark a prompt or assistant answer in this session.

1. Requires the interactive TUI of a main agent session (`agent.kind === "main"`, `hasUI`, `mode === "tui"`). In another UI it notifies `Bookmarks are only available in the interactive terminal UI of the main session.` and returns.
2. Requires a persistent session file; an in-memory session gets `Bookmarking requires a persistent session file; this session is in-memory.`
3. If the active branch has no user prompts or assistant answers, it notifies and returns.
4. Otherwise it opens the picker overlay:
   - Lists the messages of the active branch, newest selected first.
   - Typing filters over role, text, and snippet; Backspace edits the query.
   - `Up`/`Down`, `PgUp`/`PgDn`, `Home`/`End` move; `Enter` toggles the bookmark on the selected message (adds or removes); `Esc`/`Ctrl-C` closes.
   - A `★` marks messages that are already bookmarked.
   - A preview pane shows the selected message's role, date, and wrapped text when the terminal is tall enough.
   - Footer: `↑↓ move · PgUp/PgDn · Enter toggle bookmark · Esc close`.

### `/bookmarks`

Manage bookmarks across projects.

1. Same TUI/main-session requirement as `/bookmark`.
2. Opens the manager overlay listing every stored bookmark, sorted newest first:
   - Scope starts at `Current project`; `Tab` switches to `All projects` and back. Project matching compares the current working directory with the bookmark's project path (falling back to session directories), case-insensitively on Windows.
   - Typing filters; every whitespace-separated token must match the role, snippet, session title, project path, or session id. Backspace edits the query.
   - `Up`/`Down`, `PgUp`/`PgDn`, `Home`/`End` move; `Enter` opens; `Delete` twice removes; `Esc`/`Ctrl-C` closes.
   - Each row shows the role and snippet on the first line and title, project path, and creation date on the second. Unavailable bookmarks are marked `[unavailable]`.
   - Footer: `↑↓ move · Tab scope · Enter open · Delete remove · Esc close` (Delete confirmation swaps in `Press Delete again to remove bookmark · Esc cancel`).
3. Opening an available bookmark:
   - If it belongs to the current session, the transcript viewer opens directly.
   - Otherwise, when the current session is busy (not idle or has pending messages), a `Switch sessions?` confirmation warns that switching aborts the active turn. The session file is then loaded with `switchSession`, and a cancelled switch reports `Session switch cancelled.`
   - The viewer is a full-screen overlay of the bookmarked message's branch. The target message is highlighted with `▶` and `(bookmarked)`. `Up`/`Down`, `PgUp`/`PgDn`, `Home`/`End` scroll; `Esc`/`Ctrl-C` closes. Off-branch targets show the warning `Older branch (session history unchanged)`.
4. Unavailable bookmarks notify the stored reason instead of opening.

## Installation

The plugin is source-linked: omp loads `index.ts` directly.

```
omp plugin link <path-to-omp-bookmarks>
```

The plugin's only manifest is `package.json`, which declares `"omp": { "extensions": ["./index.ts"] }`. No build step or generated bundle is required.

## Configuration & State

No settings, no environment variables specific to the plugin, and no timers or background work.

**Agent directory** resolution order:

1. `pi.getAgentDir()`
2. `PI_CODING_AGENT_DIR` environment variable
3. `~/.omp/agent`

**Bookmarks** live in `<agentDir>/bookmarks/`, one JSON file per bookmark named `sha256("<sessionId>\0<entryId>").json`. Each record contains:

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

Writes are atomic (temp file plus rename). On list, every file is validated; unparsable or invalid records are renamed to `<file>.corrupt` (or `<file>.<timestamp>.corrupt`) and skipped. Removing a bookmark deletes its file; a missing file is not an error.

**Session lookup** for opening bookmarks uses `<agentDir>/sessions` on Windows. On other platforms it uses `$XDG_DATA_HOME/omp/sessions` (default `~/.local/share/omp/sessions`) when that directory exists, otherwise `<agentDir>/sessions`. The resolver first tries the stored session file, then searches the sessions tree for `${sessionId}.jsonl` files (capped at 20,000 visited files), caching parsed snapshots.

## Architecture

| File | Responsibility |
| --- | --- |
| `index.ts` | Extension entry point: resolves the agent dir and store, registers `/bookmark` and `/bookmarks`, guards for the main TUI, and opens the viewer after an optional session switch. |
| `manager.ts` | The `/bookmarks` manager overlay: scope toggle, filtering, two-step delete, selection. |
| `picker.ts` | The `/bookmark` picker overlay: active-branch message list, search, preview, add/remove toggle. |
| `viewer.ts` | The transcript viewer overlay: renders a branch with the target highlighted, handles scrolling. |
| `session.ts` | Session snapshot building from a live session manager or a session file, bookmark record creation, viewer branch selection, and `SessionResolver` for finding a bookmark's session on disk. |
| `store.ts` | Agent dir and sessions root resolution, path comparison, bookmark validation, and `BookmarkStore` (`list`, `add`, `remove`) with atomic writes and quarantine. |
| `text.ts` | ANSI/control-sequence stripping, snippet collapsing, terminal-width-aware wrapping, truncation, padding, and date formatting. |
| `types.ts` | Shared types: bookmark record, transcript message, session snapshot, loaded bookmark, overlay key and UI/theme interfaces. |
| `ui-utils.ts` | `parseInputChunk` for raw terminal input (CSI, SS3, Kitty keyboard protocol, modifyOtherKeys, bracketed paste) plus `clamp` and `plainLength`. |
| `package.json` | Plugin manifest: name, version, description, and the `omp.extensions` entry. |

## Development

- Edit the TypeScript sources in place; omp loads `index.ts` through `package.json`.
- Verify it bundles with Bun:

  ```
  bun build index.ts --target=bun --outfile=/tmp/omp-bookmarks.js
  ```

- Width calculations use `Bun.stringWidth` when the runtime exposes it, falling back to a per-code-point count.
- The overlays are plain `ctx.ui.custom` components with `render`, `handleInput`, and `dispose`, opened with `{ overlay: true, fullscreen: true, mouse: "off" }`.
