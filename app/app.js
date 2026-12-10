import GObject from 'gi://GObject';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import Gdk from 'gi://Gdk?version=4.0';
import System from 'system';

import * as Store from './store.js';
import {CSS} from './style.js';
import {NoteWindow} from './note-window.js';
import {APP_ID} from './note-files.js';
import {checkImageSupport, imagePackageSetup, installImageDependencies} from './dependencies.js';
import {imageBindingsAvailable} from './images.js';

const StickyApp = GObject.registerClass(
class StickyApp extends Gtk.Application {
    constructor() {
        super({application_id: APP_ID, flags: Gio.ApplicationFlags.HANDLES_COMMAND_LINE});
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
        const themeSettings = Store.initializeThemeSettings();
        themeSettings?.connect('changed::theme', () => this._applyTheme());
        const dismiss = new Gio.SimpleAction({name: 'dismiss-options'});
        dismiss.connect('activate', () => {
            for (const window of this._wins.values()) window.dismissOptions();
        });
        this.add_action(dismiss);
        const shutdown = new Gio.SimpleAction({name: 'shutdown-notes'});
        shutdown.connect('activate', () => this.shutdownNotes());
        this.add_action(shutdown);
    }

    vfunc_command_line(cmd) {
        const args = cmd.get_arguments().slice(1);
        if (args[0]?.startsWith('--open=')) {
            const id = args[0].slice('--open='.length);
            return args.length === 1 && id && this.openNote(id) ? 0 : 1;
        }
        if (args[0] === '--new') this.createNote();
        else if (args[0] === '--open') return args.length === 2 && this.openNote(args[1]) ? 0 : 1;
        else if (args[0] === '--setup-images') this.setupImages();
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
            return true;
        }
        try {
            const text = Store.readNote(id);
            if (text === null) return false;
            const meta = Store.getMeta(id);
            const w = new NoteWindow(this, id, text);
            if (meta.open === false) {
                meta.open = true;
                Store.saveMeta();
            }
            this._wins.set(id, w);
            if (activate) w.present();
            else w.set_visible(true);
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
        if (!ids.length) { this.createNote(); return; }
        let any = false;
        for (const id of ids)
            if (this._wins.has(id) || Store.getMeta(id).open !== false) { this.openNote(id); any = true; }
        if (!any) this.openNote(ids[0]);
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

    async setupImages() {
        if (this._setupRequest) return;
        const request = new Gio.Cancellable();
        this._setupRequest = request;
        this.hold();
        const {command, packages} = imagePackageSetup();
        try {
            const check = await checkImageSupport(request);
            if (check.ready) {
                const detail = imageBindingsAvailable()
                    ? 'Sticky Notes can decode images in a sandbox.'
                    : 'Close and reopen Sticky Notes to load the installed packages.';
                await this._setupDialog('Image dependencies are installed', detail, request);
                return;
            }

            if (!packages.length) {
                await this._setupDialog('Image support needs additional packages',
                    'Install the Gly and GlyGtk4 2.0 bindings, glycin loaders, and bubblewrap using your package manager.',
                    request);
                return;
            }
            const prompt = new Gtk.AlertDialog({
                message: 'Set up image support?',
                detail: `The system package manager will check and install the missing packages. You may be asked to authenticate.\n\n${packages.join(', ')}`,
                buttons: ['Cancel', 'Install packages'],
                cancel_button: 0,
                default_button: 0,
            });
            const choice = await this._chooseSetup(prompt, request);
            if (choice !== 1) return;

            const progress = new Gtk.AlertDialog({
                message: 'Setting up image support…',
                detail: 'Follow any authentication prompt from the system package manager.',
                buttons: ['Cancel'],
                cancel_button: 0,
            });
            const progressRequest = new Gio.Cancellable();
            this._chooseSetup(progress, progressRequest).then(() => {
                if (!progressRequest.is_cancelled()) request.cancel();
            });
            try {
                await installImageDependencies(packages, request);
            } finally {
                progressRequest.cancel();
            }
            const after = await checkImageSupport(request);
            if (!after.ready) throw new Error(after.detail || 'The sandboxed image decoder is still unavailable.');
            await this._setupDialog('Image support installed',
                'Close and reopen Sticky Notes to load the new packages.', request);
        } catch (error) {
            if (!request.is_cancelled()) {
                const message = command
                    ? `To install the packages from a terminal, run:\n${command} ${packages.join(' ')}`
                    : 'Check that your system package manager supports these packages.';
                await this._setupDialog('Could not set up image support',
                    `${error.message}\n\n${message}`, request);
            }
        } finally {
            this._setupRequest = null;
            this.release();
        }
    }

    _setupDialog(message, detail, cancellable) {
        return this._chooseSetup(new Gtk.AlertDialog({message, detail, buttons: ['Close']}), cancellable);
    }

    _chooseSetup(dialog, cancellable) {
        return new Promise(resolve => {
            dialog.choose(this.get_active_window(), cancellable, (_dialog, result) => {
                try { resolve(dialog.choose_finish(result)); } catch (_error) { resolve(-1); }
            });
        });
    }

    _showError(message, error, showDialog) {
        console.warn(`${message}: ${error.message}`);
        if (showDialog) {
            new Gtk.AlertDialog({message, detail: error.message}).show(this.get_active_window());
        }
    }

    shutdownNotes() {
        if (this._shuttingDown) return;
        this._shuttingDown = true;
        this._setupRequest?.cancel();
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
    const {default: platformSignals} = await import('gi://GLibUnix').catch(() => ({default: null}));
    const addSignalWatch = platformSignals?.signal_add ?? GLib.unix_signal_add;
    const terminateId = addSignalWatch(GLib.PRIORITY_DEFAULT, 15, () => {
        app.shutdownNotes();
        return GLib.SOURCE_CONTINUE;
    });
    try {
        return await app.runAsync([System.programInvocationName, ...System.programArgs]);
    } finally {
        GLib.Source.remove(terminateId);
    }
}
