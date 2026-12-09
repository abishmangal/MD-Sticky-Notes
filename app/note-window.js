import GObject from 'gi://GObject';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';
import Gdk from 'gi://Gdk?version=4.0';
import Pango from 'gi://Pango';

import * as Store from './store.js';
import {LiveEditor} from './live.js';
import {titleOf} from './note-files.js';
import {decodeImage, imageBindingsAvailable, readImageFile, readImageStream} from './images.js';

let GdkX11 = null;
try { GdkX11 = (await import('gi://GdkX11?version=4.0')).default; } catch (_e) { /* Wayland-only setup */ }
const CLIPBOARD_IMAGES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/tiff', 'image/bmp'];

export const NoteWindow = GObject.registerClass(
class NoteWindow extends Gtk.ApplicationWindow {
    constructor(app, id, text) {
        const meta = Store.getMeta(id);
        super({application: app, default_width: meta.w, default_height: meta.h});
        this._app = app;
        this.noteId = id;
        this._meta = meta;
        this._timers = {};
        this._imageRequests = new Gio.Cancellable();
        this.add_css_class('sticky');
        this.connect('realize', () => {
            const surface = this.get_surface();
            if (!GdkX11 || !(surface instanceof GdkX11.X11Surface)) return;

            this.refreshTaskbarHints();
            // Mutter can drop the hints across minimize and restore.
            surface.connect('notify::state', () => this.refreshTaskbarHints());
        });
        this.connect_after('map', () => this.refreshTaskbarHints());
        this._setColor(Object.hasOwn(Store.COLORS, meta.color) ? meta.color : 'white', false);
        this.set_opacity(Math.round(meta.opacity ?? 100) / 100);

        this._buildHeader();
        this._buildBody();
        this._buildWidget();
        const theme = Store.getTheme();
        this.applyTheme(theme, app.prefersDark(theme));

        this._buffer.set_text(text && !text.endsWith('\n') ? `${text}\n` : text, -1);
        this._buffer.set_enable_undo(true);
        this._live.refresh();
        this._updateTitle();
        this._buffer.connect('changed', () => {
            this._needsSave = true;
            this._debounce('save', 600, () => this._save());
        });
        this._setCollapsed(!!meta.collapsed);
        if (!text.trim() && !meta.collapsed) this._view.grab_focus();

        const adj = this._scroll.get_vadjustment();
        if (!meta.collapsed) this._restoreScroll(300);
        adj.connect('value-changed', () => {
            if (!this._scrollReady || meta.collapsed) return;
            meta.scroll = Math.round(adj.get_value());
            this._debounce('scroll', 500, () => Store.saveMeta());
        });

        for (const p of ['default-width', 'default-height'])
            this.connect(`notify::${p}`, () => {
                if (this.get_mapped())
                    this._debounce('size', 500, () => {
                        this._rememberSize();
                        Store.saveMeta();
                    });
            });
        this.connect('close-request', () => {
            if (!this._save()) return true;
            this._rememberSize();
            if (!this._deleted) {
                try {
                    if (this._scrollReady && !meta.collapsed) this._meta.scroll = Math.round(adj.get_value());
                    if (!this._text().trim()) Store.deleteNote(id);
                    else { this._meta.open = false; Store.saveMeta(); }
                } catch (error) {
                    this._showError('Could not close the note', error);
                    return true;
                }
            }
            this._finishEditing();
            this._app.forget(id);
            return false;
        });

        const keys = new Gtk.EventControllerKey();
        keys.set_propagation_phase(Gtk.PropagationPhase.CAPTURE);
        keys.connect('key-pressed', (_c, keyval, _code, state) => {
            if (keyval === Gdk.KEY_Escape && this.dismissOptions()) return true;
            if (!(state & Gdk.ModifierType.CONTROL_MASK)) return false;
            const shift = !!(state & Gdk.ModifierType.SHIFT_MASK);
            if (keyval === Gdk.KEY_n) { this._app.createNote(); return true; }
            if (this._meta.collapsed) return false;
            switch (keyval) {
            case Gdk.KEY_b: this._wrap('**', '**'); return true;
            case Gdk.KEY_i: this._wrap('*', '*'); return true;
            case Gdk.KEY_l: this._toggleTaskLine(); return true;          // Ctrl+L checklist
            case Gdk.KEY_Return: case Gdk.KEY_KP_Enter: this._toggleTaskLine(); return true; // Ctrl+Enter
            case Gdk.KEY_L: this._editLine(l => l.replace(/^(\s*)(?:[-*+]\s+)?/, '$1- ')); return true; // Ctrl+Shift+L bullet
            case Gdk.KEY_1: case Gdk.KEY_2: case Gdk.KEY_3: {
                const n = keyval - Gdk.KEY_0;
                this._editLine(l => `${'#'.repeat(n)} ${l.replace(/^#{1,6}\s+/, '')}`); return true;
            }
            case Gdk.KEY_0: this._editLine(l => l.replace(/^#{1,6}\s+/, '')); return true; // Ctrl+0 plain text
            case Gdk.KEY_T: if (shift) { this._insertTable(); return true; } return false;
            case Gdk.KEY_K: this._wrap('```\n', '\n```'); return true;  // Ctrl+Shift+K code block
            case Gdk.KEY_P: this._pickImage(); return true;                // Ctrl+Shift+P image
            }
            return false;
        });
        this.add_controller(keys);
    }

    refreshTaskbarHints() {
        const surface = this.get_surface();
        if (!GdkX11 || !(surface instanceof GdkX11.X11Surface)) return;
        surface.set_skip_taskbar_hint(true);
        surface.set_skip_pager_hint(true);
    }

    _debounce(key, ms, fn) {
        if (this._timers[key]) GLib.source_remove(this._timers[key]);
        this._timers[key] = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timers[key] = 0; fn(); return GLib.SOURCE_REMOVE;
        });
    }

    // include_hidden_chars must be true: hidden markdown markers are still part of the note
    _text() { return this._buffer.get_text(this._buffer.get_start_iter(), this._buffer.get_end_iter(), true); }

    _save() {
        if (this._deleted || !this._needsSave) return true;
        try {
            Store.writeNote(this.noteId, this._text());
            this._needsSave = false;
            this._lastSaveError = null;
            this._updateTitle();
            return true;
        } catch (error) {
            if (this._lastSaveError !== error.message) {
                this._lastSaveError = error.message;
                this._showError('Could not save the note', error);
            }
            return false;
        }
    }

    _finishEditing() {
        for (const timer of Object.values(this._timers))
            if (timer) GLib.source_remove(timer);
        this._imageRequests.cancel();
        this._live.dispose();
    }

    saveForShutdown() {
        this._save();
        this._rememberSize();
        this._finishEditing();
    }

    _showError(message, error) {
        new Gtk.AlertDialog({message, detail: error.message}).show(this);
    }

    _updateTitle() {
        // The trailing " · id" lets the shell extension restore this window's position.
        // trailing '!' = pinned (always on top), read by the shell extension
        const title = titleOf(this._text());
        this._heading.set_label(title.slice(0, 40));
        this._headerHeading.set_label(title);
        this._headerHeading.set_tooltip_text(title);
        this.set_title(`${title.slice(0, 40)} · ${this.noteId}${this._meta.pinned ? '!' : ''}`);
    }

    _setColor(name, persist = true) {
        for (const c of Object.keys(Store.COLORS)) this.remove_css_class(c);
        this.add_css_class(name);
        this._meta.color = name;
        if (persist) {
            Store.saveAppearance({color: name});
            Store.saveMeta();
        }
    }

    applyTheme(theme, dark) {
        this[dark ? 'add_css_class' : 'remove_css_class']('dark');
        this._themeButtons[theme].set_active(true);
        this._live.setDark(dark);
    }

    dismissOptions() {
        if (!this._optionsPopover.get_visible()) return false;
        this._optionsPopover.popdown();
        return true;
    }

    _rememberSize() {
        if (this.is_maximized() || !this.get_mapped()) return;
        const [width, height] = this.get_default_size();
        if (this._meta.collapsed) {
            this._meta.widgetWidth = width;
            this._meta.widgetHeight = height;
        } else {
            this._meta.w = width;
            this._meta.h = height;
        }
    }

    _restoreScroll(delay) {
        this._scrollReady = false;
        this._debounce('restore-scroll', delay, () => {
            if (this._meta.collapsed) return;
            this._scroll.get_vadjustment().set_value(this._meta.scroll ?? 0);
            this._scrollReady = true;
        });
    }

    _setCollapsed(collapsed) {
        this._meta.collapsed = collapsed;
        this._body.set_visible(!collapsed);
        this._header.set_visible(!collapsed);
        this._widget.set_visible(collapsed);
        this[collapsed ? 'add_css_class' : 'remove_css_class']('collapsed');
        this.set_default_size(
            collapsed ? this._meta.widgetWidth ?? 240 : this._meta.w,
            collapsed ? this._meta.widgetHeight ?? 76 : this._meta.h);
    }

    _toggleCollapsed() {
        this._rememberSize();
        if (!this._meta.collapsed) {
            if (this._scrollReady)
                this._meta.scroll = Math.round(this._scroll.get_vadjustment().get_value());
            if (this.is_maximized()) this.unmaximize();
        }
        // Re-map the toplevel so Wayland applies the other layout's dimensions.
        this.set_visible(false);
        this._setCollapsed(!this._meta.collapsed);
        this.present();
        if (!this._meta.collapsed) this._restoreScroll(150);
        Store.saveMeta();
    }

    _buildWidget() {
        this._heading = new Gtk.Label({
            ellipsize: Pango.EllipsizeMode.END, single_line_mode: true,
        });
        this._heading.add_css_class('widget-heading');
        const expand = new Gtk.Button({child: this._heading, tooltip_text: 'Expand note'});
        expand.add_css_class('flat');
        expand.connect('clicked', () => this._toggleCollapsed());
        // The space around the heading acts as a drag handle. GTK's window
        // edges remain available for resizing.
        this._widget = new Gtk.WindowHandle({vexpand: true, child: expand});
        this._widget.add_css_class('note-widget');
        const content = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL});
        content.append(this._body);
        content.append(this._widget);
        this.set_child(content);
    }

    _buildHeader() {
        const hb = this._header = new Gtk.HeaderBar({show_title_buttons: false});
        const row = new Gtk.Box({spacing: 4, hexpand: true});
        hb.set_title_widget(row);
        this._headerHeading = new Gtk.Label({
            ellipsize: Pango.EllipsizeMode.END, single_line_mode: true,
            hexpand: true, xalign: 0,
        });
        this._headerHeading.add_css_class('title');
        const btn = (icon, tip, fn) => {
            const b = Gtk.Button.new_from_icon_name(icon);
            b.add_css_class('flat'); b.set_tooltip_text(tip);
            b.connect('clicked', fn);
            return b;
        };
        const newButton = btn('list-add-symbolic', 'New note (Ctrl+N)', () => this._app.createNote());
        row.append(newButton);
        const pin = new Gtk.ToggleButton({
            icon_name: 'view-pin-symbolic', tooltip_text: 'Keep on top', active: !!this._meta.pinned,
        });
        pin.add_css_class('flat');
        pin.update_property([Gtk.AccessibleProperty.LABEL], ['Keep on top']);
        pin.connect('toggled', () => { this._meta.pinned = pin.get_active(); Store.saveMeta(); this._updateTitle(); });
        row.append(pin);
        row.append(this._headerHeading);
        // An XWayland grab cannot see clicks on the Wayland desktop.
        const pop = this._optionsPopover = new Gtk.Popover({autohide: false});
        this.connect('notify::is-active', () => {
            if (!this.is_active) this.dismissOptions();
        });
        const outsideClick = new Gtk.GestureClick({button: 0, propagation_phase: Gtk.PropagationPhase.CAPTURE});
        this.add_controller(outsideClick);
        const options = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 8,
            margin_top: 8, margin_bottom: 8, margin_start: 8, margin_end: 8});
        const palette = new Gtk.Grid({column_spacing: 6, row_spacing: 6});
        Object.keys(Store.COLORS).forEach((name, i) => {
            const swatch = new Gtk.Button({tooltip_text: name[0].toUpperCase() + name.slice(1)});
            swatch.add_css_class('swatch');
            swatch.add_css_class(name);
            swatch.connect('clicked', () => this._setColor(name));
            palette.attach(swatch, i % 5, Math.floor(i / 5), 1, 1);
        });
        options.append(palette);
        const mode = new Gtk.Box({css_classes: ['linked']});
        this._themeButtons = {};
        for (const [theme, label] of [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']]) {
            const button = new Gtk.ToggleButton({label, hexpand: true});
            if (theme !== 'system') button.set_group(this._themeButtons.system);
            button.connect('toggled', () => {
                if (button.get_active() && theme !== Store.getTheme()) this._app.setTheme(theme);
            });
            this._themeButtons[theme] = button;
            mode.append(button);
        }
        options.append(mode);
        const opacity = Gtk.Scale.new_with_range(Gtk.Orientation.HORIZONTAL, 40, 100, 5);
        const opacityLabel = new Gtk.Label({xalign: 0, mnemonic_widget: opacity});
        const updateOpacityLabel = () => opacityLabel.set_label(`Opacity ${Math.round(opacity.get_value())}%`);
        opacity.set_round_digits(0);
        opacity.set_value(Math.round(this._meta.opacity ?? 100));
        updateOpacityLabel();
        opacity.connect('value-changed', () => {
            this._meta.opacity = Math.round(opacity.get_value());
            this.set_opacity(this._meta.opacity / 100);
            updateOpacityLabel();
            Store.saveAppearance({opacity: this._meta.opacity});
            Store.saveMeta();
        });
        options.append(opacityLabel);
        options.append(opacity);
        const deleteButton = new Gtk.Button({label: 'Delete note'});
        deleteButton.add_css_class('destructive-action');
        deleteButton.connect('clicked', () => {
            pop.popdown();
            this._confirmDelete();
        });
        options.append(deleteButton);
        pop.set_child(options);
        const mb = new Gtk.MenuButton({icon_name: 'view-more-symbolic', popover: pop, tooltip_text: 'Note options'});
        outsideClick.connect('pressed', (_gesture, _count, x, y) => {
            if (!pop.get_visible()) return;
            const target = this.pick(x, y, Gtk.PickFlags.DEFAULT);
            if (target && target !== mb && !target.is_ancestor(mb) &&
                target !== pop && !target.is_ancestor(pop)) this.dismissOptions();
        });
        mb.add_css_class('flat');
        row.append(mb);
        row.append(btn('pan-up-symbolic', 'Collapse to heading', () => this._toggleCollapsed()));
        row.append(new Gtk.WindowControls({side: Gtk.PackType.END, decoration_layout: ':close'}));
        this.set_titlebar(hb);
    }

    _buildBody() {
        const root = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL});
        this._buffer = new Gtk.TextBuffer();
        this._view = new Gtk.TextView({
            buffer: this._buffer, wrap_mode: Gtk.WrapMode.WORD_CHAR,
            left_margin: 14, right_margin: 14, top_margin: 8, bottom_margin: 8,
        });
        this._live = new LiveEditor(this._view, Store.resolveImage);
        this._scroll = new Gtk.ScrolledWindow({hscrollbar_policy: Gtk.PolicyType.NEVER, vexpand: true, child: this._view});
        root.append(this._scroll);
        root.append(this._buildToolbar());
        this._body = root;

        const kc = new Gtk.EventControllerKey();
        kc.set_propagation_phase(Gtk.PropagationPhase.CAPTURE);
        kc.connect('key-pressed', (_c, keyval, _code, state) => {
            if ((keyval === Gdk.KEY_Return || keyval === Gdk.KEY_KP_Enter) &&
                !(state & (Gdk.ModifierType.SHIFT_MASK | Gdk.ModifierType.CONTROL_MASK)))
                return this._onEnter();
            return false;
        });
        this._view.add_controller(kc);

        this._view.connect('paste-clipboard', () => {
            const cb = this._view.get_clipboard();
            const formats = cb.get_formats();
            const imageTypes = CLIPBOARD_IMAGES.filter(mime => formats.contain_mime_type(mime));
            if (!imageTypes.length || formats.contain_gtype(GObject.TYPE_STRING)) return;
            GObject.signal_stop_emission_by_name(this._view, 'paste-clipboard');
            if (!this._canAttachImage()) return;
            cb.read_async(imageTypes, GLib.PRIORITY_DEFAULT, this._imageRequests, (_clipboard, result) => {
                try {
                    const [stream, mime] = cb.read_finish(result);
                    this._attachImage(readImageStream(stream, this._imageRequests), `pasted.${mime.split('/')[1]}`);
                } catch (error) {
                    if (!this._imageRequests.is_cancelled()) this._showError('Could not paste the image', error);
                }
            });
        });

        const drop = Gtk.DropTarget.new(Gio.File.$gtype, Gdk.DragAction.COPY);
        drop.connect('drop', (_t, file) => {
            if (!file.is_native()) return false;
            if (!this._canAttachImage()) return false;
            this._attachImage(readImageFile(file, this._imageRequests), file.get_basename());
            return true;
        });
        this._view.add_controller(drop);
    }

    _buildToolbar() {
        const bar = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 2});
        bar.add_css_class('toolbar-row');
        const add = (label, tip, fn) => {
            const b = Gtk.Button.new_with_label(label);
            b.add_css_class('flat'); b.set_tooltip_text(tip);
            b.set_focus_on_click(false);
            b.connect('clicked', () => { fn(); this._view.grab_focus(); });
            bar.append(b);
        };
        add('B', 'Bold (Ctrl+B)', () => this._wrap('**', '**'));
        add('I', 'Italic (Ctrl+I)', () => this._wrap('*', '*'));
        add('H', 'Heading (Ctrl+1/2/3)', () => this._editLine(l => `## ${l.replace(/^#{1,6}\s+/, '')}`));
        add('☑', 'Checklist item (Ctrl+L or Ctrl+Enter)', () => this._toggleTaskLine());
        add('•', 'Bullet item (Ctrl+Shift+L)', () => this._editLine(l => l.replace(/^(\s*)(?:[-*+]\s+)?/, '$1- ')));
        add('▦', 'Insert table (Ctrl+Shift+T)', () => this._insertTable());
        add('‹›', 'Code block (Ctrl+Shift+K)', () => this._wrap('```\n', '\n```'));
        add('🖼', 'Insert image (Ctrl+Shift+P)', () => this._pickImage());
        return bar;
    }

    // ---- editing helpers ----
    _wrap(pre, post) {
        const b = this._buffer;
        const [has, s, e] = b.get_selection_bounds();
        if (has) {
            const sel = b.get_text(s, e, true);
            b.delete(s, e);
            b.insert_at_cursor(pre + sel + post, -1);
        } else {
            b.insert_at_cursor(pre + post, -1);
            const it = b.get_iter_at_mark(b.get_insert());
            it.backward_chars([...post].length);
            b.place_cursor(it);
        }
    }

    _linePrefix(prefix) {
        const b = this._buffer;
        const it = b.get_iter_at_mark(b.get_insert());
        it.set_line_offset(0);
        b.insert(it, prefix, -1);
    }

    _editLine(fn) {
        const b = this._buffer;
        const cur = b.get_iter_at_mark(b.get_insert());
        const ls = cur.copy(); ls.set_line_offset(0);
        const le = cur.copy(); if (!le.ends_line()) le.forward_to_line_end();
        const old = b.get_text(ls, le, true), neu = fn(old);
        if (neu === old) return;
        b.begin_user_action();
        b.delete(ls, le);
        b.insert(ls, neu, -1);
        b.end_user_action();
    }

    _toggleTaskLine() {
        this._editLine(l => {
            let m = l.match(/^(\s*(?:[-*+]|\d+[.)])\s+)\[([ xX])\](\s.*|)$/);
            if (m) return `${m[1]}[${m[2] === ' ' ? 'x' : ' '}]${m[3]}`;
            m = l.match(/^(\s*(?:[-*+]|\d+[.)])\s+)(.*)$/);
            if (m) return `${m[1]}[ ] ${m[2]}`;
            m = l.match(/^(\s*)(.*)$/);
            return `${m[1]}- [ ] ${m[2]}`;
        });
    }

    _insertTable() { this._insert('\n| Column 1 | Column 2 | Column 3 |\n| --- | --- | --- |\n|  |  |  |\n'); }

    _insert(text) { this._buffer.insert_at_cursor(text, -1); }
    _insertImage(name) { this._insert(`\n![[${name}]]\n`); }

    async _attachImage(data, name) {
        try {
            const bytes = await data;
            await decodeImage(bytes, this._imageRequests);
            if (!this._imageRequests.is_cancelled()) this._insertImage(Store.saveImage(bytes, name));
        } catch (error) {
            if (!this._imageRequests.is_cancelled()) this._showError('Could not attach the image', error);
        }
    }

    _pickImage() {
        if (!this._canAttachImage()) return;
        const filter = new Gtk.FileFilter();
        filter.set_name('Images');
        filter.add_mime_type('image/*');
        const filters = new Gio.ListStore({item_type: Gtk.FileFilter});
        filters.append(filter);
        new Gtk.FileDialog({title: 'Insert image', filters}).open(this, this._imageRequests, (d, res) => {
            try {
                const f = d.open_finish(res);
                if (f) this._attachImage(readImageFile(f, this._imageRequests), f.get_basename());
            } catch (_e) { /* cancelled */ }
        });
    }

    _canAttachImage() {
        if (imageBindingsAvailable() && GLib.find_program_in_path('bwrap')) return true;
        this._app.setupImages();
        return false;
    }

    _onEnter() {
        const b = this._buffer;
        const cur = b.get_iter_at_mark(b.get_insert());
        if (!cur.ends_line()) return false;
        const ls = cur.copy();
        ls.set_line_offset(0);
        const line = b.get_text(ls, cur, true);
        const m = line.match(/^(\s*)([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?(.*)$/);
        if (!m) return false;
        if (m[4] === '') { b.delete(ls, cur); return true; }
        let marker = m[2];
        const om = marker.match(/^(\d+)([.)])$/);
        if (om) marker = `${+om[1] + 1}${om[2]}`;
        b.insert_at_cursor(`\n${m[1]}${marker} ${m[3] ? '[ ] ' : ''}`, -1);
        this._view.scroll_mark_onscreen(b.get_insert());
        return true;
    }

    _confirmDelete() {
        const d = new Gtk.AlertDialog({
            message: 'Delete this note?', detail: 'This cannot be undone.',
            buttons: ['Cancel', 'Delete'], cancel_button: 0, default_button: 0,
        });
        d.choose(this, null, (dlg, res) => {
            try {
                if (dlg.choose_finish(res) !== 1) return;
                Store.deleteNote(this.noteId);
                this._deleted = true;
                this.close();
            } catch (_e) { /* cancelled */ }
        });
    }
});
