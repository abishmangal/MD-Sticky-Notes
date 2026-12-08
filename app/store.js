import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import {filenameFor, listNoteFiles} from './note-files.js';

export const DATA_DIR = GLib.build_filenamev([GLib.get_user_data_dir(), 'sticky-notes']);
export const NOTES_DIR = GLib.build_filenamev([DATA_DIR, 'notes']);
export const ATTACH_DIR = GLib.build_filenamev([DATA_DIR, 'attachments']);
const APPEARANCE = GLib.build_filenamev([DATA_DIR, 'appearance.json']);
const INDEX = GLib.build_filenamev([DATA_DIR, 'index.json']);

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

for (const d of [NOTES_DIR, ATTACH_DIR]) GLib.mkdir_with_parents(d, 0o755);

const dec = new TextDecoder(), enc = new TextEncoder();
const pathFor = filename => GLib.build_filenamev([NOTES_DIR, filename]);
const notePath = id => pathFor(listNoteFiles(NOTES_DIR).find(note => note.id === id)?.filename ?? `${id}.md`);

function readFile(path) {
    try {
        const [ok, bytes] = GLib.file_get_contents(path);
        return ok ? dec.decode(bytes) : null;
    } catch (_e) { return null; }
}
const writeFile = (path, text) => GLib.file_set_contents(path, enc.encode(text));

let index = {};
try { index = JSON.parse(readFile(INDEX) ?? '{}'); } catch (_e) { index = {}; }

let appearance = {};
try { appearance = JSON.parse(readFile(APPEARANCE) ?? '{}') ?? {}; } catch (_e) { /* first run */ }

export function getTheme() {
    return ['light', 'dark'].includes(appearance.theme) ? appearance.theme : 'system';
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
    return index[id] ?? (index[id] = {color: 'white', w: 320, h: 360, open: true});
}
export function saveMeta() { writeFile(INDEX, JSON.stringify(index)); }

export function listIds() {
    return listNoteFiles(NOTES_DIR).map(note => note.id);
}

export function newId() {
    const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
    for (;;) {
        let id = '';
        for (let i = 0; i < 6; i++) id += chars[Math.floor(Math.random() * chars.length)];
        if (!GLib.file_test(notePath(id), GLib.FileTest.EXISTS)) return id;
    }
}
export const readNote = id => readFile(notePath(id)) ?? '';
export function writeNote(id, text) {
    const currentPath = notePath(id);
    writeFile(currentPath, text);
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
    try { Gio.File.new_for_path(notePath(id)).delete(null); } catch (_e) { /* gone */ }
    delete index[id];
    saveMeta();
}

export function importImage(srcPath) {
    const base = GLib.path_get_basename(srcPath).replace(/[^\w.\- ]/g, '_');
    const name = `${Date.now().toString(36)}-${base}`;
    Gio.File.new_for_path(srcPath).copy(
        Gio.File.new_for_path(GLib.build_filenamev([ATTACH_DIR, name])), Gio.FileCopyFlags.NONE, null, null);
    return name;
}
export function saveTexture(texture) {
    const name = `${Date.now().toString(36)}-pasted.png`;
    texture.save_to_png(GLib.build_filenamev([ATTACH_DIR, name]));
    return name;
}

export function resolveImage(src) {
    let s = src;
    try { s = decodeURIComponent(s); } catch (_e) { /* keep */ }
    if (/^https?:\/\//.test(s)) return null;
    if (s.startsWith('file://')) s = Gio.File.new_for_uri(s).get_path();
    const cands = [s, GLib.build_filenamev([ATTACH_DIR, s]), GLib.build_filenamev([NOTES_DIR, s])];
    return cands.find(p => p && GLib.file_test(p, GLib.FileTest.IS_REGULAR)) ?? null;
}
