# Markdown Sticky Notes

## Compatibility

GNOME Shell 49 and 50 are the standard targets.

**Experimental and untested.** You can also enable the extension on [Ubuntu 24.04 LTS (GNOME 46)](https://documentation.ubuntu.com/release-notes/24.04/) and [Ubuntu 24.10 (GNOME 47)](https://documentation.ubuntu.com/release-notes/24.10/). Runtime behavior on both Ubuntu 24 releases is unverified.

The note app uses X11 on Xorg sessions and requires XWayland in Wayland sessions. Both paths let it request that note windows stay out of the taskbar.

## Install

```sh
unzip md-sticky-notes@abish.zip -d ~/.local/share/gnome-shell/extensions/
# Log out and back in, then run:
gnome-extensions enable md-sticky-notes@abish
```

Notes are plain Markdown files in `~/.local/share/sticky-notes/notes/`. When you save a note, its filename uses the heading followed by its stable note ID. Existing ID-only files take the new name on their next save. Images go in `~/.local/share/sticky-notes/attachments/`.
