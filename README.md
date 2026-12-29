# Vimput

Vimput adds Vim keybindings to text fields in Chromium. Type as usual. Press `Esc` or `Ctrl-[` to enter Normal mode and `i` to resume typing.

## Install

1. [Download the ZIP](https://github.com/lumertzg/vimput/archive/refs/heads/main.zip) and extract it, or clone this repository.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select the `extension/` directory inside the repository.
4. Reload any open tabs where you want to use Vimput.

For local HTML files, turn on **Allow access to file URLs** in Vimput's extension details.

## Edit a field

To replace a word, press `Esc`, move to the word and type `ciw`. Type the replacement and press `Esc` again. A single `u` restores the original word.

`Esc` keeps the field focused. In Normal mode, the page still handles `Enter`, so you can submit a search, send a message or insert a line break. Press `Tab` to leave the field.

The cursor is a bar in Insert mode and a block in Normal and Visual modes. An underline means a command like `d` is waiting for a motion. The page keeps its own font and focus styling.

You can undo the last 10 changes. Clicking or leaving the field ends the session and clears its Vim undo history.

## Common commands

| Keys | Action |
| --- | --- |
| `h`, `j`, `k`, `l` | Move left, down, up or right. Vertical motions follow logical lines. |
| `w`, `b`, `e` | Move to the next word, the previous word or the end of a word. |
| `0`, `$` | Go to the start or end of the line. |
| `gg`, `G` | Go to the first or last line. |
| `i`, `a`, `I`, `A` | Insert before or after the cursor, at the first nonblank character or at the end of the line. |
| `o`, `O` | Open a line below or above. |
| `dw`, `dd` | Delete to the next word or delete the whole line. |
| `yy`, `p` | Yank a line or paste after the cursor. In multiline fields, pasted lines go below the current line. |
| `v`, `V` | Select characters or whole lines. |
| `u`, `Ctrl-r`, `.` | Undo, redo or repeat the last change. |
| `/`, `?` | Search forward or backward with a regular expression. An uppercase letter makes the search case-sensitive. |
| `n`, `N` | Repeat the search in the same or opposite direction. |
| `J` in Normal mode | Join lines without moving the cursor. |
| `J`, `K` in Visual mode | Move selected lines down or up, keeping their indentation. |

### Copy to the system clipboard

Press `Space`, then `y` or `Y` within 300 ms. The page must allow clipboard access.

- Follow `Space y` with a motion or text object. For example, `Space yiw` copies the word under the cursor.
- In Visual mode, `Space y` copies the selection.
- `Space yy` copies the line.
- `Space Y` copies from the cursor to the end of the line.

## Supported fields

Vimput works in textareas and `text`, `search`, `url` and `tel` inputs. It skips password, email and number inputs.

Plain `contenteditable` fields can contain paragraphs, spans and line breaks. Vimput skips fields with rich formatting or embedded widgets. If a page rejects or rewrites an edit, Vimput may end the session.

## How it works

Vimput implements a subset of Neovim commands in JavaScript. It doesn't load your Lua configuration or plugins. Browser shortcuts can take precedence.

Chromium handles typing, paste and composition in Insert mode. When you press `Esc`, Vimput reads the field and its selection. It uses browser editing commands so the page receives input events. In editable HTML, Vimput maps text offsets to DOM nodes and reuses that mapping until the content changes.

Vimput runs locally, sends no telemetry and saves no edit history to disk. Vim registers can carry text between fields in the same frame.

## Optional minified build

You can load `extension/` directly. To build a minified copy, run these commands from the project root with Node.js and npm installed.

```sh
npm ci
npm run build
```

The build uses esbuild to combine the scripts in manifest order. Load `dist/` as an unpacked extension. After source changes, rebuild and reload the extension.
