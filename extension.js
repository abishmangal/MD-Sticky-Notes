import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as LoginManager from 'resource:///org/gnome/shell/misc/loginManager.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {listNoteFiles, titleOf} from './app/note-files.js';

const DATA_DIR = GLib.build_filenamev([GLib.get_user_data_dir(), 'sticky-notes']);
const NOTES_DIR = GLib.build_filenamev([DATA_DIR, 'notes']);
const POS_FILE = GLib.build_filenamev([DATA_DIR, 'positions.json']);
const ID_RE = / · ([a-z0-9]{6})(!?)$/;

function noteTitle(path) {
    try {
        const [, bytes] = GLib.file_get_contents(path);
        const text = new TextDecoder().decode(bytes);
        return titleOf(text).slice(0, 40);
    } catch (_e) {
        return 'Note';
    }
}

function listNotes() {
    try {
        return listNoteFiles(NOTES_DIR).slice(0, 15);
    } catch (_e) {
        return [];
    }
}

const Indicator = GObject.registerClass(
class StickyIndicator extends PanelMenu.Button {
    _init(ext) {
        super._init(0.0, 'Sticky Notes');
        this._ext = ext;
        this.add_child(new St.Icon({icon_name: 'document-edit-symbolic', style_class: 'system-status-icon'}));
        this.menu.connect('open-state-changed', (_m, open) => { if (open) this._rebuild(); });
        this._rebuild();
    }

    _rebuild() {
        this.menu.removeAll();
        const add = (label, fn) => {
            const item = new PopupMenu.PopupMenuItem(label);
            item.connect('activate', fn);
            this.menu.addMenuItem(item);
        };
        add('New note', () => this._ext.launch(['--new']));
        add('Show all notes', () => this._ext.launch([]));
        const notes = listNotes();
        if (notes.length) {
            this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            for (const n of notes)
                add(noteTitle(GLib.build_filenamev([NOTES_DIR, n.filename])), () => this._ext.launch(['--open', n.id]));
        }
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        add('Open notes folder', () => Gio.AppInfo.launch_default_for_uri(`file://${NOTES_DIR}`, null));
    }
});

export default class StickyNotesExtension extends Extension {
    enable() {
        this._positions = {};
        try {
            const [ok, bytes] = GLib.file_get_contents(POS_FILE);
            if (ok) this._positions = JSON.parse(new TextDecoder().decode(bytes));
        } catch (_e) { /* first run */ }

        this._handlers = new Map(); // Meta.Window -> signal IDs
        this._saveTimer = 0;
        this._restoring = false;

        this._indicator = new Indicator(this);
        Main.panel.addToStatusArea(this.uuid, this._indicator);

        this._mapId = global.window_manager.connect('map', (_wm, actor) => this._onWindow(actor.meta_window, true));
        this._restackedId = global.display.connect('restacked', () => this._queueRestack());
        this._noteActions = Gio.DBusActionGroup.get(Gio.DBus.session, 'org.abish.StickyNotes', '/org/abish/StickyNotes');
        this._clickId = global.stage.connect('captured-event', (_stage, event) => this._onShellClick(event));
        this._loginManager = LoginManager.getLoginManager();
        this._sleepId = this._loginManager.connect('prepare-for-sleep', (_manager, sleeping) => {
            if (sleeping) this._hideUnpinned();
            else this._queueRestack();
        });
        this._sessionId = Main.sessionMode.connect('updated', () => {
            if (Main.sessionMode.isLocked) this._hideUnpinned();
        });
        for (const a of global.get_window_actors()) this._onWindow(a.meta_window, false);

        // bring back the notes that were open (after login / enabling)
        this._startId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 3, () => {
            this._startId = 0;
            if (!Main.sessionMode.isLocked && listNotes().length) this.launch(['--restore']);
            return GLib.SOURCE_REMOVE;
        });
    }

    disable() {
        if (this._mapId) global.window_manager.disconnect(this._mapId);
        this._mapId = 0;
        global.display.disconnect(this._restackedId);
        global.stage.disconnect(this._clickId);
        this._noteActions = null;
        this._loginManager.disconnect(this._sleepId);
        this._loginManager = null;
        Main.sessionMode.disconnect(this._sessionId);
        for (const [win, ids] of this._handlers)
            for (const id of ids) win.disconnect(id);
        this._handlers = null;
        for (const k of ['_saveTimer', '_startId', '_restoreId', '_restackIdle']) {
            if (this[k]) GLib.source_remove(this[k]);
            this[k] = 0;
        }
        this._indicator?.destroy();
        this._indicator = null;
        this._positions = null;
    }

    launch(args) {
        try {
            GLib.spawn_async(null, ['gjs', '-m', GLib.build_filenamev([this.path, 'app', 'main.js']), ...args],
                null, GLib.SpawnFlags.SEARCH_PATH, null);
        } catch (e) {
            Main.notifyError('Sticky Notes', `Could not start the notes app: ${e.message}`);
        }
    }

    _onShellClick(event) {
        if ((event.type() === Clutter.EventType.BUTTON_PRESS || event.type() === Clutter.EventType.TOUCH_BEGIN) &&
            this._handlers.has(global.display.focus_window)) {
            // Shell surfaces can receive a click without taking focus from the note.
            let actor = global.stage.get_event_actor(event);
            while (actor && !(actor instanceof Meta.WindowActor)) actor = actor.get_parent();
            if (!actor) this._noteActions.activate_action('dismiss-options', null);
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _onWindow(win, fresh) {
        if (!win || this._handlers.has(win) || !ID_RE.test(win.get_title() ?? '')) return;
        win.stick();

        const id = win.get_title()?.match(ID_RE)?.[1];
        const pos = id && this._positions[id];
        if (fresh && pos) {
            // don't let the compositor's initial placement overwrite the saved position
            this._restoring = true;
            win.move_frame(true, pos.x, pos.y);
            if (this._restoreId) GLib.source_remove(this._restoreId);
            this._restoreId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 400, () => {
                win.move_frame(true, pos.x, pos.y);
                this._restoreId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 600, () => {
                    this._restoring = false; this._restoreId = 0; return GLib.SOURCE_REMOVE;
                });
                return GLib.SOURCE_REMOVE;
            });
        }

        this._handlers.set(win, [
            win.connect('position-changed', () => this._queueSave(win)),
            win.connect('notify::title', () => this._applyPin(win)),
            win.connect('unmanaged', () => {
                for (const id of this._handlers.get(win)) win.disconnect(id);
                this._handlers.delete(win);
            }),
        ]);
        this._applyPin(win);
    }

    _hideUnpinned() {
        for (const win of this._handlers.keys()) {
            if (!win.is_above() && !win.minimized && win.can_minimize())
                win.minimize();
        }
    }

    _applyPin(win) {
        if (win.get_title()?.match(ID_RE)?.[2]) {
            win.make_above();
        } else {
            win.unmake_above();
            if (Main.sessionMode.isLocked && !win.minimized && win.can_minimize()) win.minimize();
            this._queueRestack();
        }
    }

    _queueRestack() {
        if (this._restackIdle || !this._handlers.size) return;
        this._restackIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            const layersWithApps = new Set();
            const layersToLower = new Set();
            const unpinned = [];
            const windows = global.get_window_actors().map(actor => actor.meta_window).filter(Boolean);
            for (const win of global.display.sort_windows_by_stacking(windows)) {
                if (win.minimized) continue;
                const layer = win.get_layer();
                if (this._handlers.has(win)) {
                    if (win.is_above()) continue;
                    unpinned.push({win, layer});
                    if (layersWithApps.has(layer)) layersToLower.add(layer);
                } else if (!win.get_transient_for() || !this._handlers.has(win.get_transient_for())) {
                    layersWithApps.add(layer);
                }
            }
            // Lower the whole group from top to bottom to preserve its stacking order.
            for (const {win, layer} of unpinned.reverse()) {
                if (layersToLower.has(layer)) win.lower();
            }
            this._restackIdle = 0;
            return GLib.SOURCE_REMOVE;
        });
    }

    _queueSave(win) {
        if (this._restoring) return;
        if (this._saveTimer) GLib.source_remove(this._saveTimer);
        this._saveTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 600, () => {
            this._saveTimer = 0;
            const id = win.get_title()?.match(ID_RE)?.[1];
            if (id) {
                const r = win.get_frame_rect();
                this._positions[id] = {x: r.x, y: r.y};
                try {
                    GLib.mkdir_with_parents(DATA_DIR, 0o755);
                    GLib.file_set_contents(POS_FILE, new TextEncoder().encode(JSON.stringify(this._positions)));
                } catch (_e) { /* ignore */ }
            }
            return GLib.SOURCE_REMOVE;
        });
    }
}
