import GObject from 'gi://GObject';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GLibUnix from 'gi://GLibUnix';
import Gtk from 'gi://Gtk?version=4.0';
import Gdk from 'gi://Gdk?version=4.0';
import System from 'system';

import * as Store from './store.js';
import {NoteWindow} from './note-window.js';
import {APP_ID} from './note-files.js';

const StickyApp = GObject.registerClass(
class StickyApp extends Gtk.Application {
    constructor() {
        super({application_id: APP_ID, flags: Gio.ApplicationFlags.HANDLES_COMMAND_LINE});
        this._wins = new Map();
    }

    vfunc_startup() {
        super.vfunc_startup();
        const stylesheet = Gio.File.new_for_uri(import.meta.url).get_parent().get_child('style.css');
        const provider = new Gtk.CssProvider();
        provider.load_from_file(stylesheet);
        Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);

        this._desktopSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._desktopSettings.connect('changed::color-scheme', () => {
            if (Store.getTheme() === 'system') this._applyTheme();
        });
        const themeSettings = Store.initialize();
        themeSettings.connect('changed::theme', () => this._applyTheme());

        this._addAction('new', () => this.createNote());
        this._addAction('show-all', () => this.showAll());
        this._addAction('open', id => this.openNote(id.unpack()), new GLib.VariantType('s'));
        this._addAction('restore', () => this.restoreNotes());
        this._addAction('dismiss-options', () => this.dismissOptions());
        this._addAction('shutdown-notes', () => this.shutdownNotes());
    }

    _addAction(name, activate, parameterType = null) {
        const action = new Gio.SimpleAction({name, parameter_type: parameterType});
        action.connect('activate', (_action, value) => activate(value));
        this.add_action(action);
    }

    vfunc_command_line(cmd) {
        const [command, id] = cmd.get_arguments().slice(1);
        if (command === '--open')
            return id && this.openNote(id) ? 0 : 1;
        // Older launchers passed the note ID in the same argument.
        if (command?.startsWith('--open='))
            return this.openNote(command.slice('--open='.length)) ? 0 : 1;
        if (command === '--new')
            this.createNote();
        else if (command === '--restore')
            this.restoreNotes();
        else
            this.showAll();
        return 0;
    }

    restoreNotes() {
        for (const id of Store.listIds()) {
            if (Store.getMeta(id).open !== false)
                this.openNote(id, false);
        }
    }

    dismissOptions() {
        for (const window of this._wins.values())
            window.dismissOptions();
    }

    openNote(id, activate = true) {
        const existing = this._wins.get(id);
        if (existing) {
            if (activate) {
                existing.unminimize();
                existing.present();
            }
            return true;
        }
        try {
            const text = Store.readNote(id);
            if (text === null) return false;
            const meta = Store.getMeta(id);
            const window = new NoteWindow(this, id, text);
            if (meta.open === false) {
                meta.open = true;
                Store.saveMeta();
            }
            this._wins.set(id, window);
            if (activate) window.present();
            else window.set_visible(true);
            return true;
        } catch (error) {
            this._showError('Could not open the note', error, activate);
            return false;
        }
    }

    createNote() {
        try {
            this.openNote(Store.createNote());
        } catch (error) {
            this._showError('Could not create a note', error, true);
        }
    }

    showAll() {
        const ids = Store.listIds();
        if (!ids.length) {
            this.createNote();
            return;
        }
        const active = ids.filter(id => this._wins.has(id) || Store.getMeta(id).open !== false);
        for (const id of active.length ? active : [ids[0]])
            this.openNote(id);
    }

    setTheme(theme) {
        Store.setTheme(theme);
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

    _showError(message, error, showDialog) {
        console.warn(`${message}: ${error.message}`);
        if (showDialog) {
            new Gtk.AlertDialog({message, detail: error.message}).show(this.get_active_window());
        }
    }

    shutdownNotes() {
        if (this._shuttingDown) return;
        this._shuttingDown = true;
        for (const window of this._wins.values()) window.saveForShutdown();
        try {
            if (this._wins.size) Store.saveMeta();
        } catch (error) {
            console.warn(`Could not save note preferences: ${error.message}`);
        }
        this.quit();
    }
});

export async function run() {
    const app = new StickyApp();
    const terminateId = GLibUnix.signal_add(GLib.PRIORITY_DEFAULT, 15, () => {
        app.shutdownNotes();
        return GLib.SOURCE_CONTINUE;
    });
    try {
        return await app.runAsync([System.programInvocationName, ...System.programArgs]);
    } finally {
        GLib.Source.remove(terminateId);
    }
}
