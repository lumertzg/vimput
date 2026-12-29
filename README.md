<h1 align="center"><img src="extension/options/vimput.svg" width="248" alt="Vimput"></h1>

<p align="center">Vim keybindings for text fields in Chromium.</p>

## Install

1. [Download the ZIP](https://github.com/lumertzg/vimput/archive/refs/heads/main.zip) and extract it.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked**, select the `extension/` folder and reload your tabs.

## Editing defaults

You start in Insert mode. <kbd>Esc</kbd> switches to Normal mode and keeps the field focused. The page still handles <kbd>Enter</kbd>, so you can submit a search or send a message.

You can undo up to 10 changes. Clicking anywhere on the page or leaving the field clears Vimput's undo history.

## Leader key

Press the leader key before a yank to copy text to the system clipboard. By default, <kbd>Space</kbd> followed by `yy` copies the current line. Press the first `y` within 300 ms of the leader. There's no time limit on the second.

To change the leader, open Vimput's toolbar menu or extension options. Click the current key and press a new one. The change applies to all tabs in this profile immediately. **Reset** restores <kbd>Space</kbd>.

## Privacy

Vimput stores only your leader key. It sends no telemetry and keeps edit history in memory.
