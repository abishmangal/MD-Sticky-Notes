import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as LoginManager from 'resource:///org/gnome/shell/misc/loginManager.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    APP_ID, APP_PATH, NOTES_DIR, POS_FILE, listNoteFiles, prepareStorage, readRecord, writePrivateFile,
} from './app/note-files.js';
import {Indicator} from './shell/indicator.js';

const SIGTERM = 15;

export default class StickyNotesExtension extends Extension {
    enable() {
        prepareStorage();
        try {
            this._positions = readRecord(POS_FILE);
        } catch (error) {
            console.warn(error.message);
            this._positions = null;
        }
        this._handlers = new Map();
        this._process = null;
        this._pendingActions = [];
        this._busRequests = new Gio.Cancellable();
        this._appOwner = null;
        this._appPid = 0;
        this._saveTimer = 0;
        this._restackIdle = 0;

        this._indicator = new Indicator((action, id) => this.launch(action, id));
        Main.panel.addToStatusArea(this.uuid, this._indicator);

        this._mapId = global.window_manager.connect('map', (_wm, actor) => this._onWindow(actor.meta_window));
        this._restackedId = global.display.connect('restacked', () => this._queueRestack());
        const bus = Gio.DBus.session;
        this._noteActions = Gio.DBusActionGroup.get(bus, APP_ID, APP_PATH);
        this._actionAddedId = this._noteActions.connect('action-added', () => this._dispatch());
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

        this._startId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._startId = 0;
            try {
                if (listNoteFiles(NOTES_DIR).length)
                    this.launch('restore');
            } catch (error) {
                console.warn(`Could not list notes: ${error.message}`);
            }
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
        if (this._noteActions.has_action('shutdown-notes'))
            this._noteActions.activate_action('shutdown-notes', null);
        else if (this._process)
            this._process.send_signal(SIGTERM);
        this._noteActions.disconnect(this._actionAddedId);
        this._noteActions = null;
        this._appOwner = null;
        this._appPid = 0;
        this._process = null;
        this._pendingActions = null;
        this._loginManager.disconnect(this._sleepId);
        this._loginManager = null;
        for (const [win, record] of this._handlers) {
            this._forgetWindow(win, record);
            // Restoring the window list during lock can add clones to a destroyed overview.
            if (record.id && !Main.sessionMode.isLocked)
                win.show_in_window_list();
        }
        this._handlers = null;
        if (this._saveTimer) {
            GLib.Source.remove(this._saveTimer);
            this._saveTimer = 0;
            this._savePositions();
        }
        if (this._startId) GLib.Source.remove(this._startId);
        this._startId = 0;
        if (this._restackIdle) GLib.Source.remove(this._restackIdle);
        this._restackIdle = 0;
        this._indicator.destroy();
        this._indicator = null;
        this._positions = null;
    }

    launch(action, id = '') {
        if (Main.sessionMode.isLocked || !this._noteActions) return;
        const parameter = action === 'open' ? new GLib.Variant('s', id) : null;
        this._pendingActions.push({action, parameter});
        this._dispatch();
        if (!this._pendingActions.length) return;
        if (this._process) return;
        try {
            const process = Gio.Subprocess.new(
                ['gjs', '-m', `${this.path}/app/main.js`, '--gapplication-service'],
                Gio.SubprocessFlags.NONE);
            this._process = process;
            process.wait_async(null, (_process, result) => {
                process.wait_finish(result);
                if (this._process !== process) return;
                this._process = null;
                if (this._pendingActions.length) {
                    this._pendingActions = [];
                    Main.notifyError('Sticky Notes', 'The notes app exited before it could open.');
                }
            });
        } catch (error) {
            this._pendingActions = [];
            Main.notifyError('Sticky Notes', `Could not start the notes app: ${error.message}`);
        }
    }

    _dispatch() {
        while (this._pendingActions.length) {
            const {action, parameter} = this._pendingActions[0];
            if (!this._noteActions.has_action(action)) return;
            this._pendingActions.shift();
            this._noteActions.activate_action(action, parameter);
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
                    for (const actor of global.get_window_actors()) this._onWindow(actor.meta_window);
                } catch (error) {
                    if (this._appOwner === owner && this._handlers)
                        console.warn(`Could not identify the notes app: ${error.message}`);
                }
            });
    }

    _onShellClick(event) {
        if ((event.type() === Clutter.EventType.BUTTON_PRESS || event.type() === Clutter.EventType.TOUCH_BEGIN) &&
            this._handlers.get(global.display.focus_window)?.id) {
            // Shell surfaces can receive a click without taking focus from the note.
            let actor = global.stage.get_event_actor(event);
            while (actor && !(actor instanceof Meta.WindowActor)) actor = actor.get_parent();
            if (!actor) this._noteActions.activate_action('dismiss-options', null);
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _onWindow(win) {
        if (!win || this._handlers.has(win) || !this._appPid || win.get_pid() !== this._appPid ||
            win.get_gtk_application_id() !== APP_ID)
            return;
        const path = win.get_gtk_window_object_path();
        if (!path) return;
        const group = Gio.DBusActionGroup.get(Gio.DBus.session, this._appOwner, path);
        const record = {group, id: null, positionId: 0};
        this._handlers.set(win, record);
        record.addedId = group.connect('action-added::note', () => this._updateWindow(win, record));
        record.stateId = group.connect('action-state-changed::note', () => this._updateWindow(win, record));
        record.unmanagedId = win.connect('unmanaged', () => this._forgetWindow(win, record));
        if (group.has_action('note')) this._updateWindow(win, record);
    }

    _updateWindow(win, record) {
        const state = record.group.get_action_state('note');
        if (!state?.is_of_type(new GLib.VariantType('(sb)'))) return;
        const [id, pinned] = state.deepUnpack();
        if (!record.id) {
            if (!/^[a-z0-9]{6}$/.test(id)) return;
            record.id = id;
            win.stick();
            win.hide_from_window_list();
            const position = this._positions?.[id];
            if (Number.isInteger(position?.x) && Number.isInteger(position.y) &&
                Math.abs(position.x) < 1000000 && Math.abs(position.y) < 1000000)
                win.move_frame(true, position.x, position.y);
            record.positionId = win.connect('position-changed', () => this._queueSave(win, id));
        }

        if (pinned) {
            win.make_above();
        } else {
            win.unmake_above();
            this._queueRestack();
        }
    }

    _forgetWindow(win, record) {
        record.group.disconnect(record.addedId);
        record.group.disconnect(record.stateId);
        win.disconnect(record.unmanagedId);
        if (record.positionId) win.disconnect(record.positionId);
        this._handlers.delete(win);
    }

    _hideUnpinned() {
        for (const [win, record] of this._handlers) {
            if (record.id && !win.is_above() && !win.minimized && win.can_minimize())
                win.minimize();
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
                if (this._handlers.get(win)?.id) {
                    if (win.is_above()) continue;
                    unpinned.push({win, layer});
                    if (layersWithApps.has(layer)) layersToLower.add(layer);
                } else if (!win.get_transient_for() || !this._handlers.get(win.get_transient_for())?.id) {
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

    _queueSave(win, id) {
        if (!this._positions) return;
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
        } catch (error) {
            console.warn(`Could not save note positions: ${error.message}`);
        }
    }
}
