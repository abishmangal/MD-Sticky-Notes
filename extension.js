import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import St from 'gi://St';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as LoginManager from 'resource:///org/gnome/shell/misc/loginManager.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {
    APP_ID, APP_PATH, NOTES_DIR, POS_FILE, listNoteFiles, prepareStorage, readText, titleOf, writePrivateFile,
} from './app/note-files.js';

const ID_RE = / · ([a-z0-9]{6})(!?)$/;
const SIGTERM = 15;

function noteTitle(filename) {
    try {
        const file = Gio.File.new_for_path(GLib.build_filenamev([NOTES_DIR, filename]));
        return titleOf(readText(file, 8192, true));
    } catch (_e) {
        return filename.slice(0, -3);
    }
}

function listNotes() {
    try {
        return listNoteFiles(NOTES_DIR);
    } catch (_e) {
        return [];
    }
}

class NoteList extends PopupMenu.PopupMenuSection {
    constructor() {
        super();
        this.actor = new St.ScrollView({
            child: this.box,
            style: 'width: 300px; height: 250px;',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: false,
        });
        this.actor._delegate = this;
    }

    scrollTo(item) {
        const adjustment = this.actor.get_vadjustment();
        const {y1, y2} = item.get_allocation_box();
        const value = adjustment.get_value();
        const page = adjustment.get_page_size();
        if (y1 < value) adjustment.set_value(y1);
        else if (y2 > value + page) adjustment.set_value(y2 - page);
    }
}

const Indicator = GObject.registerClass(
class StickyIndicator extends PanelMenu.Button {
    _init(ext) {
        super._init(0.0, 'Sticky Notes');
        this._ext = ext;
        this.add_child(new St.Icon({icon_name: 'document-edit-symbolic', style_class: 'system-status-icon'}));
        const add = (label, fn) => {
            const item = new PopupMenu.PopupMenuItem(label);
            item.connect('activate', fn);
            this.menu.addMenuItem(item);
        };
        add('New note', () => this._ext.launch('new'));
        add('Show all notes', () => this._ext.launch('show-all'));
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        const searchRow = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        this._search = new St.Entry({
            hint_text: 'Search notes',
            accessible_name: 'Search notes by title',
            x_expand: true,
            can_focus: true,
        });
        this._search.set_primary_icon(new St.Icon({icon_name: 'system-search-symbolic', style_class: 'popup-menu-icon'}));
        searchRow.add_child(this._search);
        this.menu.addMenuItem(searchRow);
        this._list = new NoteList();
        this._rows = [];
        this.menu.addMenuItem(this._list);
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        add('Open notes folder', () => Gio.AppInfo.launch_default_for_uri(Gio.File.new_for_path(NOTES_DIR).get_uri(), null));
        add('Set up image support…', () => this._ext.launch('setup-images'));

        this._search.clutter_text.connectObject(
            'text-changed', () => this._filterNotes(),
            'activate', () => {
                const first = this._rows.find(({item}) => item.visible);
                if (first) {
                    this.menu.close();
                    this._ext.launch('open', first.id);
                }
            },
            this);
        this._menuOpenId = this.menu.connect('open-state-changed', (_menu, open) => {
            if (open) this._loadNotes();
        });
    }

    destroy() {
        this.menu.disconnect(this._menuOpenId);
        this._menuOpenId = 0;
        this._search.clutter_text.disconnectObject(this);
        if (this._empty) this._empty.destroy();
        this._empty = null;
        this._list.destroy();
        this._list = null;
        this._search.destroy();
        this._search = null;
        this._rows = null;
        this._ext = null;
        super.destroy();
    }

    _loadNotes() {
        this._list.removeAll();
        this._empty = null;
        this._rows = [];
        this._search.set_text('');
        for (const {id, filename} of listNotes()) {
            const title = noteTitle(filename);
            const item = new PopupMenu.PopupMenuItem(title.slice(0, 240));
            item.label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            item.connect('activate', () => this._ext.launch('open', id));
            item.connect('key-focus-in', () => this._list.scrollTo(item));
            this._list.addMenuItem(item);
            this._rows.push({id, title: title.normalize().toLowerCase(), item});
        }
        this._empty = new PopupMenu.PopupMenuItem('', {reactive: false, can_focus: false});
        this._list.addMenuItem(this._empty);
        this._filterNotes();
    }

    _filterNotes() {
        const query = this._search.get_text().trim().normalize().toLowerCase();
        let found = false;
        for (const {title, item} of this._rows) {
            item.visible = title.includes(query);
            found ||= item.visible;
        }
        if (this._empty) {
            this._empty.label.set_text(query ? 'No matching notes' : 'No notes yet');
            this._empty.visible = !found;
        }
        this._list.actor.get_vadjustment().set_value(0);
    }
});

export default class StickyNotesExtension extends Extension {
    enable() {
        prepareStorage();
        this._positions = Object.create(null);
        try {
            const positions = JSON.parse(readText(Gio.File.new_for_path(POS_FILE)));
            if (positions && typeof positions === 'object' && !Array.isArray(positions))
                Object.assign(this._positions, positions);
        } catch (_e) { /* first run */ }

        this._handlers = new Map(); // Meta.Window -> signal IDs
        this._processes = new Set();
        this._busRequests = new Gio.Cancellable();
        this._appOwner = null;
        this._appPid = 0;
        this._saveTimer = 0;
        this._restoreId = 0;
        this._restoreSettleId = 0;
        this._restackIdle = 0;
        this._restoring = false;

        this._indicator = new Indicator(this);
        Main.panel.addToStatusArea(this.uuid, this._indicator);

        this._mapId = global.window_manager.connect('map', (_wm, actor) => this._onWindow(actor.meta_window, true));
        this._restackedId = global.display.connect('restacked', () => this._queueRestack());
        const bus = Gio.DBus.session;
        this._noteActions = Gio.DBusActionGroup.get(bus, APP_ID, APP_PATH);
        this._watchId = Gio.bus_watch_name_on_connection(bus, APP_ID, Gio.BusNameWatcherFlags.NONE,
            (_connection, _name, owner) => this._identifyApp(bus, owner),
            () => {
                this._appOwner = null;
                this._appPid = 0;
            });
        this._clickId = global.stage.connect('captured-event', (_stage, event) => this._onShellClick(event));
        this._loginManager = LoginManager.getLoginManager();
        this._sleepId = this._loginManager.connect('prepare-for-sleep', (_manager, sleeping) => {
            if (sleeping) this._hideUnpinned();
            else this._queueRestack();
        });

        // bring back the notes that were open (after login / enabling)
        this._startId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 3, () => {
            this._startId = 0;
            if (!Main.sessionMode.isLocked && listNotes().length) this.launch('restore');
            return GLib.SOURCE_REMOVE;
        });
    }

    disable() {
        if (this._mapId) global.window_manager.disconnect(this._mapId);
        this._mapId = 0;
        global.display.disconnect(this._restackedId);
        global.stage.disconnect(this._clickId);
        Gio.bus_unwatch_name(this._watchId);
        this._busRequests.cancel();
        this._busRequests = null;
        if (this._appPid) this._noteActions.activate_action('shutdown-notes', null);
        this._noteActions = null;
        this._appOwner = null;
        this._appPid = 0;
        for (const process of this._processes) process.send_signal(SIGTERM);
        this._processes = null;
        this._loginManager.disconnect(this._sleepId);
        this._loginManager = null;
        for (const [win, ids] of this._handlers) {
            for (const id of ids) win.disconnect(id);
            // Restoring the window list during lock can add clones to a destroyed overview.
            if (!Main.sessionMode.isLocked && win.get_client_type() === Meta.WindowClientType.WAYLAND)
                win.show_in_window_list?.();
        }
        this._handlers = null;
        if (this._saveTimer) {
            GLib.Source.remove(this._saveTimer);
            this._saveTimer = 0;
            this._savePositions();
        }
        if (this._startId) GLib.Source.remove(this._startId);
        this._startId = 0;
        if (this._restoreId) GLib.Source.remove(this._restoreId);
        this._restoreId = 0;
        if (this._restoreSettleId) GLib.Source.remove(this._restoreSettleId);
        this._restoreSettleId = 0;
        if (this._restackIdle) GLib.Source.remove(this._restackIdle);
        this._restackIdle = 0;
        this._indicator?.destroy();
        this._indicator = null;
        this._positions = null;
    }

    launch(action, id = '') {
        if (Main.sessionMode.isLocked || !this._processes) return;
        try {
            const process = Gio.Subprocess.new(
                ['gjs', '-m', `${this.path}/app/main.js`, `--${action}${id ? `=${id}` : ''}`],
                Gio.SubprocessFlags.NONE);
            const processes = this._processes;
            processes.add(process);
            process.wait_async(null, (_process, result) => {
                process.wait_finish(result);
                processes.delete(process);
            });
        } catch (e) {
            Main.notifyError('Sticky Notes', `Could not start the notes app: ${e.message}`);
        }
    }

    _identifyApp(bus, owner) {
        this._appOwner = owner;
        this._appPid = 0;
        bus.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
            'GetConnectionUnixProcessID', new GLib.Variant('(s)', [owner]), new GLib.VariantType('(u)'),
            Gio.DBusCallFlags.NONE, 2000, this._busRequests, (_bus, result) => {
                try {
                    const [pid] = bus.call_finish(result).deepUnpack();
                    if (this._appOwner !== owner || !this._handlers) return;
                    this._appPid = pid;
                    for (const actor of global.get_window_actors()) this._onWindow(actor.meta_window, true);
                } catch (_e) { /* the app exited or the extension was disabled */ }
            });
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
        if (!win || this._handlers.has(win) || !this._appPid || win.get_pid() !== this._appPid ||
            win.get_gtk_application_id() !== APP_ID || !ID_RE.test(win.get_title() ?? ''))
            return;
        win.stick();
        if (win.get_client_type() === Meta.WindowClientType.WAYLAND)
            win.hide_from_window_list?.();

        const id = win.get_title()?.match(ID_RE)?.[1];
        const pos = id && this._positions[id];
        if (fresh && Number.isSafeInteger(pos?.x) && Number.isSafeInteger(pos?.y) &&
            Math.abs(pos.x) < 1000000 && Math.abs(pos.y) < 1000000) {
            // don't let the compositor's initial placement overwrite the saved position
            this._restoring = true;
            win.move_frame(true, pos.x, pos.y);
            if (this._restoreId) GLib.Source.remove(this._restoreId);
            if (this._restoreSettleId) GLib.Source.remove(this._restoreSettleId);
            this._restoreSettleId = 0;
            this._restoreId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 400, () => {
                this._restoreId = 0;
                if (this._handlers.has(win)) win.move_frame(true, pos.x, pos.y);
                this._restoreSettleId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 600, () => {
                    this._restoreSettleId = 0;
                    this._restoring = false;
                    return GLib.SOURCE_REMOVE;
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
        const id = win.get_title()?.match(ID_RE)?.[1];
        if (!id) return;
        const {x, y} = win.get_frame_rect();
        this._positions[id] = {x, y};
        if (this._saveTimer) GLib.Source.remove(this._saveTimer);
        this._saveTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 600, () => {
            this._saveTimer = 0;
            this._savePositions();
            return GLib.SOURCE_REMOVE;
        });
    }

    _savePositions() {
        try {
            writePrivateFile(POS_FILE, new TextEncoder().encode(JSON.stringify(this._positions)));
        } catch (_e) { /* the data directory may be unavailable */ }
    }
}
