# omp-bookmarks

Bookmark prompts and answers, then browse them across sessions and projects. A bookmark is a plain JSON file in the agent directory, so it survives restarts and outlives the session it came from.

`omp` is oh-my-pi, and this is a plugin for it.

## Commands

### `/bookmark`

Pick a message from the current session and toggle its bookmark.

```
★ prompt   Can you fix the parser?
  answer   The bug is in the tokenizer.

type to filter · ↑↓ move · Enter toggle · Esc close
```

### `/bookmarks`

Browse every stored bookmark.

```
prompt   Can you fix the parser?
         omp-bookmarks · <project> · 2026-12-21
answer   The bug is in the tokenizer.
         omp-rewrite · <project> · 2026-12-20

Tab scope · Enter open · Delete remove · Esc close
```

`Tab` switches between the current project and all projects. `Enter` opens a bookmark in the transcript viewer. `Delete` pressed twice removes it.

Bookmarks live in `<agentDir>/bookmarks/`, one JSON file per bookmark.

## Install

```bash
omp plugin link <path-to-omp-bookmarks>
```
