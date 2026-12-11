import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import {
    ATTACH_DIR, DATA_DIR, MAX_NOTE_BYTES, NOTES_DIR, filenameFor, listNoteFiles, prepareStorage,
    NOFOLLOW, readRecord, readText, writePrivateFile,
} from './note-files.js';

const APPEARANCE = GLib.build_filenamev([DATA_DIR, 'appearance.json']);
const INDEX = GLib.build_filenamev([DATA_DIR, 'index.json']);
const THEME_SCHEMA = 'org.gnome.shell.extensions.md-sticky-notes';

export const COLORS = [
    'white', 'yellow', 'green', 'blue', 'pink', 'purple', 'gray', 'peach', 'mint', 'lavender',
];

const enc = new TextEncoder();
const pathFor = filename => GLib.build_filenamev([NOTES_DIR, filename]);
const notesDirectory = Gio.File.new_for_path(NOTES_DIR);
let files = new Map();
let modified;

function directoryVersion() {
    try {
        const info = notesDirectory.query_info('time::modified,time::modified-nsec', NOFOLLOW, null);
        return `${info.get_attribute_uint64('time::modified')}:${info.get_attribute_uint32('time::modified-nsec')}`;
    } catch (error) {
        if (error instanceof GLib.Error && error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            return null;
        throw error;
    }
}

function refreshFiles(version = directoryVersion()) {
    files = new Map(listNoteFiles(NOTES_DIR).map(note => [note.id, note]));
    modified = version;
}

function noteFile(id) {
    const version = directoryVersion();
    // With duplicate IDs, the newer file may change without touching the directory.
    if (modified !== version || files.get(id)?.duplicate)
        refreshFiles(version);
    return files.get(id)?.filename;
}

const writeRecord = (path, record) => writePrivateFile(path, enc.encode(JSON.stringify(record)));
let index;
let appearance;
let themeSettings;

function loadPreferences(path) {
    try {
        return readRecord(path);
    } catch (error) {
        if (!(error.cause instanceof SyntaxError || error.cause instanceof TypeError))
            throw error;
        const backup = `${path}.invalid-${GLib.uuid_string_random()}`;
        Gio.File.new_for_path(path).move(Gio.File.new_for_path(backup), Gio.FileCopyFlags.NONE, null, null);
        console.warn(`${error.message}. Saved the original at ${backup}.`);
        return {};
    }
}

export function initialize() {
    prepareStorage();
    index = new Map(Object.entries(loadPreferences(INDEX)));
    appearance = loadPreferences(APPEARANCE);

    const schemas = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_child('schemas');
    const systemSchemas = Gio.SettingsSchemaSource.get_default();
    const source = schemas.get_child('gschemas.compiled').query_exists(null)
        ? Gio.SettingsSchemaSource.new_from_directory(schemas.get_path(), systemSchemas, false)
        : systemSchemas;
    const schema = source.lookup(THEME_SCHEMA, true);
    if (!schema)
        throw new Error('Install or compile the Sticky Notes settings schema first.');
    themeSettings = new Gio.Settings({settings_schema: schema});
    const {theme: legacyTheme, ...remainingAppearance} = appearance;
    if (!themeSettings.get_user_value('theme') && ['system', 'light', 'dark'].includes(legacyTheme)) {
        setTheme(legacyTheme);
        Gio.Settings.sync();
    }
    if (Object.hasOwn(appearance, 'theme')) {
        writeRecord(APPEARANCE, remainingAppearance);
        appearance = remainingAppearance;
    }
    return themeSettings;
}

export function getTheme() {
    return themeSettings.get_string('theme');
}

export function setTheme(theme) {
    if (!themeSettings.set_string('theme', theme))
        throw new Error('Could not save the Sticky Notes theme.');
}

export function saveAppearance(changes) {
    Object.assign(appearance, changes);
    writeRecord(APPEARANCE, appearance);
}

export function initNewNote(id) {
    const meta = getMeta(id);
    if (COLORS.includes(appearance.color)) meta.color = appearance.color;
    if (Number.isFinite(appearance.opacity)) meta.opacity = appearance.opacity;
    saveMeta();
}

export function getMeta(id) {
    let meta = index.get(id);
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
        meta = {open: true};
        index.set(id, meta);
    }
    if (!Number.isInteger(meta.w) || meta.w < 1 || meta.w > 8192) meta.w = 320;
    if (!Number.isInteger(meta.h) || meta.h < 1 || meta.h > 8192) meta.h = 360;
    return meta;
}

export function saveMeta() {
    writeRecord(INDEX, Object.fromEntries(index));
}

export function listIds() {
    refreshFiles();
    return [...files.keys()];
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
            if (!(error instanceof GLib.Error && error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS)))
                throw error;
        }
    }
}

export function readNote(id) {
    const filename = noteFile(id);
    if (!filename) return null;
    return readText(Gio.File.new_for_path(pathFor(filename)));
}

export function writeNote(id, text) {
    const filename = noteFile(id);
    if (!filename) throw new Error('The note file is no longer in the notes directory.');
    const currentPath = pathFor(filename);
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
    const filename = noteFile(id);
    if (!filename) return;
    Gio.File.new_for_path(pathFor(filename)).delete(null);
    index.delete(id);
    saveMeta();
}

export function saveImage(bytes, basename) {
    const safeName = basename.replace(/[^\w.\- ]/g, '_').slice(-120);
    const name = `${GLib.uuid_string_random()}-${safeName}`;
    writePrivateFile(GLib.build_filenamev([ATTACH_DIR, name]), bytes);
    return name;
}

export function resolveImage(src) {
    let name;
    try {
        name = decodeURIComponent(src);
    } catch (error) {
        if (!(error instanceof URIError)) throw error;
        name = src;
    }
    if (!name || name === '.' || name === '..' || /[/:\\\x00-\x1f]/.test(name)) return null;
    for (const directory of [ATTACH_DIR, NOTES_DIR]) {
        const file = Gio.File.new_for_path(GLib.build_filenamev([directory, name]));
        try {
            const info = file.query_info('standard::type,unix::nlink', NOFOLLOW, null);
            if (info.get_file_type() === Gio.FileType.REGULAR && info.get_attribute_uint32('unix::nlink') === 1)
                return file;
        } catch (error) {
            if (!(error instanceof GLib.Error && (error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND) ||
                error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.PERMISSION_DENIED))))
                throw error;
        }
    }
    return null;
}
