# Vimput

Edit the Manifest V3 extension in `extension/`. Load it unpacked in `chrome://extensions`. It must work without a build or runtime dependencies.

## Editing

- Chromium runs the content scripts in one isolated world. Preserve the order in `extension/manifest.json`. The optional build uses the same order.
- Use Neovim as the reference for commands. Check `README.md` for browser behavior and custom mappings.
- Let Chromium handle typing, paste and IME composition in Insert mode. Avoid scanning the field or measuring layout on each keystroke.
- Preserve the page's styling and focus behavior. `Esc` enters Normal mode without blurring the field. In Normal mode, pass `Enter` through to the page.
- Store repeatable commands as data and undo history as text deltas. Reuse the composer's offset index across motions.
- Keep field contents local. Avoid logging text, writing edit history to disk or adding permissions.

## Optional build

Run `npm ci` to install esbuild, then `npm run build` to generate `dist/`. Update `package.json` and `package-lock.json` together when changing dependencies. Keep `dist/` and `node_modules/` out of Git.

## Verification

- Reproduce bugs before fixing them. After code changes, reload the unpacked extension and refresh the test tab.
- Exercise affected commands in a single-line input, a textarea and a plain `contenteditable` field. Check text, selection, cursor and focus.
- For editing changes, check undo, repeat, native selection changes and emoji.
- For performance changes, compare typing and motions on the same fixture before and after.
- For build changes, load `dist/` in Chromium and check that it behaves like `extension/`.
- Report what you verified and what remains uncertain.
