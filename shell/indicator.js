import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {NOTES_DIR, listNoteFiles, readText, titleOf} from '../app/note-files.js';
import {NoteList} from './note-list.js';

function noteTitle(filename) {
    try {
        const file = Gio.File.new_for_path(GLib.build_filenamev([NOTES_DIR, filename]));
        return titleOf(readText(file, 8192, true));
    } catch (error) {
        console.warn(`Could not read note title: ${error.message}`);
        return filename.slice(0, -3);
    }
}

export const Indicator = GObject.registerClass(
class StickyIndicator extends PanelMenu.Button {
    constructor(launch) {
        super(0.0, 'Sticky Notes');
        this._launch = launch;
        this.add_child(new St.Icon({icon_name: 'document-edit-symbolic', style_class: 'system-status-icon'}));
        const add = (label, fn) => {
            const item = new PopupMenu.PopupMenuItem(label);
            item.connect('activate', fn);
            this.menu.addMenuItem(item);
        };
        add('New note', () => this._launch('new'));
        add('Show all notes', () => this._launch('show-all'));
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

        this._search.clutter_text.connectObject(
            'text-changed', () => this._filterNotes(),
            'activate', () => {
                const first = this._rows.find(({item}) => item.visible);
                if (first) {
                    this.menu.close();
                    this._launch('open', first.id);
                }
            },
            this);
        this._menuOpenId = this.menu.connect('open-state-changed', (_menu, open) => {
            if (!open) return;
            try {
                this._loadNotes();
            } catch (error) {
                console.warn(`Could not load the Sticky Notes menu: ${error.message}`);
            }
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
        this._launch = null;
        super.destroy();
    }

    _loadNotes() {
        this._list.removeAll();
        this._empty = null;
        this._rows = [];
        this._search.set_text('');
        for (const {id, filename} of listNoteFiles(NOTES_DIR)) {
            const title = noteTitle(filename);
            const item = new PopupMenu.PopupMenuItem(title.slice(0, 240));
            item.label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            item.connect('activate', () => this._launch('open', id));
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
