import GObject from 'gi://GObject';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';
import Gdk from 'gi://Gdk?version=4.0';
import System from 'system';

import * as Store from './store.js';
import {CSS} from './style.js';
import {NoteWindow} from './note-window.js';

const StickyApp = GObject.registerClass(
class StickyApp extends Gtk.Application {
    constructor() {
        super({application_id: 'org.abish.StickyNotes', flags: Gio.ApplicationFlags.HANDLES_COMMAND_LINE});
        this._wins = new Map();
    }

    vfunc_startup() {
        super.vfunc_startup();
        const p = new Gtk.CssProvider();
        if (p.load_from_string) p.load_from_string(CSS); else p.load_from_data(CSS, -1);
        Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), p, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
        this._desktopSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._desktopSettings.connect('changed::color-scheme', () => {
            if (Store.getTheme() === 'system') this._applyTheme();
        });
        const dismiss = new Gio.SimpleAction({name: 'dismiss-options'});
        dismiss.connect('activate', () => {
            for (const window of this._wins.values()) window.dismissOptions();
        });
        this.add_action(dismiss);
    }

    vfunc_command_line(cmd) {
        const args = cmd.get_arguments().slice(1);
        if (args[0] === '--new') this.createNote();
        else if (args[0] === '--open' && args[1]) this.openNote(args[1]);
        else if (args[0] === '--restore') { for (const id of Store.listIds()) if (Store.getMeta(id).open !== false) this.openNote(id, false); }
        else this.showAll();
        return 0;
    }

    openNote(id, activate = true) {
        const existing = this._wins.get(id);
        if (existing) {
            if (activate) {
                existing.refreshTaskbarHints();
                existing.unminimize();
                existing.present();
            }
            return;
        }
        const meta = Store.getMeta(id);
        if (meta.open === false) {
            meta.open = true;
            Store.saveMeta();
        }
        const w = new NoteWindow(this, id);
        this._wins.set(id, w);
        if (activate) w.present();
        else w.set_visible(true);
    }

    createNote() {
        const id = Store.newId();
        Store.writeNote(id, '');
        Store.initNewNote(id);
        this.openNote(id);
    }

    showAll() {
        const ids = Store.listIds();
        if (!ids.length) { this.createNote(); return; }
        let any = false;
        for (const id of ids)
            if (this._wins.has(id) || Store.getMeta(id).open !== false) { this.openNote(id); any = true; }
        if (!any) this.openNote(ids[0]);
    }

    setTheme(theme) {
        Store.saveAppearance({theme});
        this._applyTheme();
    }

    prefersDark(theme) {
        return theme === 'dark' || (theme === 'system' &&
            this._desktopSettings.get_string('color-scheme') === 'prefer-dark');
    }

    _applyTheme() {
        const theme = Store.getTheme();
        const dark = this.prefersDark(theme);
        for (const window of this._wins.values()) window.applyTheme(theme, dark);
    }

    forget(id) { this._wins.delete(id); }
});

new StickyApp().run([System.programInvocationName, ...System.programArgs]);
