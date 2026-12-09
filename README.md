# Markdown Sticky Notes

## Compatibility

The extension targets GNOME Shell 49 and 50. It uses the desktop session's native Wayland or X11 backend. The GNOME Shell version and distribution determine whether native Wayland notes can be hidden from the taskbar and window switcher.

Text notes work without image dependencies. After installing the extension, choose **Set up image support…** in the Sticky Notes panel menu. This checks whether sandboxed image decoding works. If dependencies are missing on Ubuntu, Debian, Fedora, or Arch, choose **Install packages** to let PackageKit install them from your configured repositories. You may be asked to authenticate. Reopen Sticky Notes after installation. Where PackageKit is unavailable, the setup dialog gives the equivalent package-manager command.

Image attachments and previews require the Gly 2.0 and GlyGtk4 2.0 introspection bindings, glycin loaders, and bubblewrap. On supported Ubuntu releases, the packages are `gir1.2-gly-2`, `gir1.2-glygtk4-2`, `glycin-loaders`, and `bubblewrap`.

## Install

Paste the whole block into a terminal in your GNOME session. It downloads the extension from GitHub and enables it for your account. You’ll need `curl`, `tar`, GJS, and the GTK 4 introspection bindings.

```sh
bash <<'INSTALL'
set -eu
uuid=md-sticky-notes@abish
extension_dir="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/$uuid"
archive=$(mktemp)
trap 'rm -- "$archive"' EXIT

if ! command -v gjs >/dev/null || ! gjs -c 'imports.gi.versions.Gtk = "4.0"; void imports.gi.Gtk;'; then
  printf '%s\n' 'Sticky Notes requires GJS and the GTK 4 introspection bindings. On Ubuntu, install gjs and gir1.2-gtk-4.0.' >&2
  exit 1
fi

curl -fsSL https://codeload.github.com/abishmangal/MD-Sticky-Notes/tar.gz/refs/heads/main \
  -o "$archive"
mkdir -p -- "$extension_dir"
tar -xzf "$archive" -C "$extension_dir" --strip-components=1 \
  MD-Sticky-Notes-main/{metadata.json,extension.js,LICENSE,README.md,app,schemas}
glib-compile-schemas --strict "$extension_dir/schemas"

if ! gjs -m "$extension_dir/app/main.js" --check-images; then
  printf '%s\n' 'For image support, choose Set up image support in the Sticky Notes panel menu after logging back in.'
fi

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

After logging back in, open **Sticky Notes** from the top bar. Create a note or type its title in **Search notes**. Scroll the list to browse more results, or press Enter in the search field to open the first match.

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

Notes are plain Markdown files in `~/.local/share/sticky-notes/notes/`. When you save a note, its filename uses the heading followed by its stable note ID. Existing ID-only files take the new name on their next save. Images go in `~/.local/share/sticky-notes/attachments/`. Previews load image filenames from those two directories. Use **Insert image** to copy an image from elsewhere into a note.

Notes can be up to 2 MiB. Image files can be up to 16 MiB and 16 megapixels, with a maximum of 8,192 pixels on either edge.
