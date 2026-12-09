import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import {
    ATTACH_DIR, DATA_DIR, MAX_NOTE_BYTES, NOTES_DIR, filenameFor, listNoteFiles, prepareStorage,
    privateFileInfo, readText, writePrivateFile,
} from './note-files.js';

const APPEARANCE = GLib.build_filenamev([DATA_DIR, 'appearance.json']);
const INDEX = GLib.build_filenamev([DATA_DIR, 'index.json']);
const THEME_SCHEMA = 'org.gnome.shell.extensions.md-sticky-notes';

export const COLORS = {
    white: ['#ffffff', '#ececec'],
    yellow: ['#fff4a3', '#f4e079'],
    green: ['#d4f5c4', '#b3e59b'],
    blue: ['#cfe8ff', '#a6d0f5'],
    pink: ['#ffd9e6', '#f5b3cb'],
    purple: ['#e6d9ff', '#cdb8f5'],
    gray: ['#e8e8e8', '#cfcfcf'],
    peach: ['#ffdfbf', '#f4bf90'],
    mint: ['#c8f4e8', '#9fddcd'],
    lavender: ['#dedfff', '#babef1'],
};

prepareStorage();

const enc = new TextEncoder();
const pathFor = filename => GLib.build_filenamev([NOTES_DIR, filename]);
const noteFile = id => listNoteFiles(NOTES_DIR).find(note => note.id === id);

function readRecord(path) {
    try {
        const data = JSON.parse(readText(Gio.File.new_for_path(path)));
        if (data && typeof data === 'object' && !Array.isArray(data))
            return Object.assign(Object.create(null), data);
    } catch (_e) { /* first run or invalid data */ }
    return Object.create(null);
}
const writeFile = (path, text) => writePrivateFile(path, enc.encode(text));
const index = readRecord(INDEX);
const appearance = readRecord(APPEARANCE);
let themeSettings = null;

export function initializeThemeSettings() {
    const schemas = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_child('schemas');
    let source = Gio.SettingsSchemaSource.get_default();
    try {
        if (schemas.get_child('gschemas.compiled').query_exists(null))
            source = Gio.SettingsSchemaSource.new_from_directory(schemas.get_path(), source, false);
        const schema = source?.lookup(THEME_SCHEMA, true);
        if (!schema) return null;

        const settings = new Gio.Settings({settings_schema: schema});
        const {theme: legacyTheme, ...remainingAppearance} = appearance;
        if (!settings.get_user_value('theme') && ['system', 'light', 'dark'].includes(legacyTheme)) {
            if (!settings.set_string('theme', legacyTheme)) return null;
            Gio.Settings.sync();
        }
        themeSettings = settings;
        if (Object.hasOwn(appearance, 'theme')) {
            writeFile(APPEARANCE, JSON.stringify(remainingAppearance));
            delete appearance.theme;
        }
    } catch (error) {
        console.warn(`Could not initialize Sticky Notes theme settings: ${error.message}`);
    }
    return themeSettings;
}

export function getTheme() {
    const theme = themeSettings?.get_string('theme') ?? appearance.theme;
    return ['light', 'dark'].includes(theme) ? theme : 'system';
}

export function setTheme(theme) {
    if (themeSettings) {
        if (!themeSettings.set_string('theme', theme)) throw new Error('Could not save the Sticky Notes theme.');
    } else {
        saveAppearance({theme});
    }
}

export function saveAppearance(changes) {
    Object.assign(appearance, changes);
    writeFile(APPEARANCE, JSON.stringify(appearance));
}

export function initNewNote(id) {
    const meta = getMeta(id);
    if (Object.hasOwn(COLORS, appearance.color)) meta.color = appearance.color;
    if (Number.isFinite(appearance.opacity)) meta.opacity = appearance.opacity;
    saveMeta();
}

export function getMeta(id) {
    let meta = index[id];
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
        meta = {open: true};
        index[id] = meta;
    }
    if (!Number.isInteger(meta.w) || meta.w < 1 || meta.w > 8192) meta.w = 320;
    if (!Number.isInteger(meta.h) || meta.h < 1 || meta.h > 8192) meta.h = 360;
    return meta;
}
export function saveMeta() { writeFile(INDEX, JSON.stringify(index)); }

export function listIds() {
    return listNoteFiles(NOTES_DIR).map(note => note.id);
}

export function createNote() {
    const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
    const ids = new Set(listIds());
    for (;;) {
        let id = '';
        for (let i = 0; i < 6; i++) id += chars[Math.floor(Math.random() * chars.length)];
        if (ids.has(id)) continue;
        try {
            const file = Gio.File.new_for_path(pathFor(`${id}.md`));
            file.create(Gio.FileCreateFlags.PRIVATE, null).close(null);
            initNewNote(id);
            return id;
        } catch (error) {
            if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS)) throw error;
        }
    }
}

export function readNote(id) {
    const note = noteFile(id);
    if (!note) return null;
    return readText(Gio.File.new_for_path(pathFor(note.filename)));
}

export function writeNote(id, text) {
    const note = noteFile(id);
    if (!note) throw new Error('The note file is no longer in the notes directory.');
    const currentPath = pathFor(note.filename);
    const contents = enc.encode(text);
    if (contents.length > MAX_NOTE_BYTES) throw new Error('Notes must be at most 2 MiB.');
    writePrivateFile(currentPath, contents);
    if (!text.trim()) return;

    const titledPath = pathFor(filenameFor(id, text));
    if (currentPath === titledPath) return;
    try {
        Gio.File.new_for_path(currentPath).move(
            Gio.File.new_for_path(titledPath), Gio.FileCopyFlags.NONE, null, null);
    } catch (error) {
        // The note has already been saved to its existing path.
        console.warn(`Could not update the filename for note ${id}: ${error.message}`);
    }
}
export function deleteNote(id) {
    const note = noteFile(id);
    if (!note) return;
    Gio.File.new_for_path(pathFor(note.filename)).delete(null);
    delete index[id];
    saveMeta();
}

export function saveImage(bytes, basename) {
    const safeName = basename.replace(/[^\w.\- ]/g, '_').slice(-120);
    const name = `${GLib.uuid_string_random()}-${safeName}`;
    writePrivateFile(GLib.build_filenamev([ATTACH_DIR, name]), bytes);
    return name;
}

export function resolveImage(src) {
    let name = src;
    try { name = decodeURIComponent(src); } catch (_e) { /* a literal percent sign */ }
    if (!name || name === '.' || name === '..' || /[/:\\\x00-\x1f]/.test(name)) return null;
    for (const directory of [ATTACH_DIR, NOTES_DIR]) {
        const file = Gio.File.new_for_path(GLib.build_filenamev([directory, name]));
        try {
            privateFileInfo(file);
            return file;
        } catch (_e) { /* try the other managed directory */ }
    }
    return null;
}
