# Markdown Sticky Notes

## Compatibility

GNOME Shell 49 and 50 are the standard targets.

**Experimental and untested.** You can also enable the extension on [Ubuntu 24.04 LTS (GNOME 46)](https://documentation.ubuntu.com/release-notes/24.04/) and [Ubuntu 24.10 (GNOME 47)](https://documentation.ubuntu.com/release-notes/24.10/). Runtime behavior on both Ubuntu 24 releases is unverified.

The note app uses X11 on Xorg sessions and requires XWayland in Wayland sessions. Both paths let it request that note windows stay out of the taskbar.

## Install

Paste the whole block into a terminal in your GNOME session. It downloads the extension from GitHub and enables it for your account. You’ll need `curl`, `tar`, GJS, and the GTK 4 introspection bindings.

```sh
bash <<'INSTALL'
set -eu
uuid=md-sticky-notes@abish
extension_dir="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/$uuid"
archive=$(mktemp)
trap 'rm -- "$archive"' EXIT

curl -fsSL https://codeload.github.com/abishmangal/MD-Sticky-Notes/tar.gz/refs/heads/main \
  -o "$archive"
mkdir -p -- "$extension_dir"
tar -xzf "$archive" -C "$extension_dir" --strip-components=1 \
  MD-Sticky-Notes-main/{metadata.json,extension.js,LICENSE,README.md,app}

gjs -c '
const {Gio} = imports.gi;
const [uuid] = ARGV;
const settings = new Gio.Settings({schema_id: "org.gnome.shell"});
const disabled = settings.get_strv("disabled-extensions").filter(id => id !== uuid);
const enabled = settings.get_strv("enabled-extensions");
if (!enabled.includes(uuid)) enabled.push(uuid);
if (!settings.set_strv("disabled-extensions", disabled) ||
    !settings.set_strv("enabled-extensions", enabled))
    throw new Error("Could not enable Markdown Sticky Notes in GNOME settings.");
Gio.Settings.sync();
' "$uuid"

printf '%s\n' 'Installed. Log out and back in to load Sticky Notes.'
INSTALL
```

After logging back in, open **Sticky Notes** from the top bar to create a note.

## Uninstall

Paste the whole block into a terminal. Your notes, attachments, and preferences are kept.

```sh
bash <<'UNINSTALL'
set -eu
uuid=md-sticky-notes@abish
extension_dir="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/$uuid"

gjs -c '
const {Gio} = imports.gi;
const [uuid] = ARGV;
const settings = new Gio.Settings({schema_id: "org.gnome.shell"});
for (const key of ["enabled-extensions", "disabled-extensions"]) {
    const extensions = settings.get_strv(key).filter(id => id !== uuid);
    if (!settings.set_strv(key, extensions))
        throw new Error("Could not remove Markdown Sticky Notes from GNOME settings.");
}
Gio.Settings.sync();
' "$uuid"

if [ -d "$extension_dir" ] && ! gnome-extensions uninstall "$uuid" 2>/dev/null; then
  if ! gio trash -- "$extension_dir" 2>/dev/null; then
    backup_dir=$(mktemp -d "${extension_dir%/*}/../removed-sticky-notes.XXXXXX")
    mv -- "$extension_dir" "$backup_dir/"
  fi
fi
printf '%s\n' 'Uninstalled. Log out and back in to close any remaining note windows.'
UNINSTALL
```

## Note storage

Notes are plain Markdown files in `~/.local/share/sticky-notes/notes/`. When you save a note, its filename uses the heading followed by its stable note ID. Existing ID-only files take the new name on their next save. Images go in `~/.local/share/sticky-notes/attachments/`.
