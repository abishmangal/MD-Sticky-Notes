import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export const DATA_DIR = GLib.build_filenamev([GLib.get_user_data_dir(), 'sticky-notes']);
export const NOTES_DIR = GLib.build_filenamev([DATA_DIR, 'notes']);
export const ATTACH_DIR = GLib.build_filenamev([DATA_DIR, 'attachments']);
export const POS_FILE = GLib.build_filenamev([DATA_DIR, 'positions.json']);

export const APP_ID = 'org.abish.StickyNotes';
export const APP_PATH = '/org/abish/StickyNotes';
export const MAX_NOTE_BYTES = 2 * 1024 * 1024;
export const NOFOLLOW = Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS;

export function privateFileInfo(file, cancellable = null) {
    const info = file.query_info('standard::type,standard::size,unix::nlink', NOFOLLOW, cancellable);
    if (info.get_file_type() !== Gio.FileType.REGULAR || info.get_attribute_uint32('unix::nlink') !== 1)
        throw new Error('Expected a regular file without links');
    return info;
}

export function prepareStorage() {
    const owner = new Gio.Credentials().get_unix_user();
    for (const path of [DATA_DIR, NOTES_DIR, ATTACH_DIR]) {
        if (GLib.mkdir_with_parents(path, 0o700) !== 0)
            throw new Error('Could not create the Sticky Notes data directory');
        const directory = Gio.File.new_for_path(path);
        const info = directory.query_info('standard::type,unix::mode,unix::uid', NOFOLLOW, null);
        if (info.get_file_type() !== Gio.FileType.DIRECTORY || info.get_attribute_uint32('unix::uid') !== owner)
            throw new Error(`Expected a Sticky Notes directory owned by the current user: ${path}`);
        if ((info.get_attribute_uint32('unix::mode') & 0o7777) !== 0o700)
            directory.set_attribute_uint32('unix::mode', 0o700, NOFOLLOW, null);
    }
}

export function readText(file, limit = MAX_NOTE_BYTES, truncate = false) {
    const info = privateFileInfo(file);
    if (!truncate && info.get_size() > limit)
        throw new Error('This file is too large to open');
    const stream = file.read(null);
    try {
        const end = limit + (truncate ? 0 : 1);
        const bytes = new Uint8Array(end);
        let offset = 0;
        while (offset < end) {
            const chunk = stream.read_bytes(end - offset, null).get_data();
            if (!chunk.length) break;
            bytes.set(chunk, offset);
            offset += chunk.length;
        }
        if (offset > limit) throw new Error('This file is too large to open');
        return new TextDecoder().decode(bytes.subarray(0, offset));
    } finally {
        stream.close(null);
    }
}

export function readRecord(path) {
    try {
        const record = JSON.parse(readText(Gio.File.new_for_path(path)));
        if (!record || typeof record !== 'object' || Array.isArray(record))
            throw new TypeError('Expected a JSON object');
        return record;
    } catch (error) {
        if (error instanceof GLib.Error && error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            return {};
        throw new Error(`Could not read ${GLib.path_get_basename(path)}: ${error.message}`, {cause: error});
    }
}

export function writePrivateFile(path, bytes) {
    GLib.file_set_contents_full(path, bytes, GLib.FileSetContentsFlags.CONSISTENT, 0o600);
}

export function titleOf(text) {
    const first = text.split('\n').find(line => line.trim())?.trimStart() ?? '';
    const line = first.replace(/^(?:>\s*)+/, '');
    const heading = line.match(/^#{1,6}(?:\s+|$)(.*)/);
    const content = heading ? heading[1] : line
        .replace(/^[-+*]\s+/, '')
        .replace(/^\[[ xX]\]\s+/, '');
    return content.replace(/[*_`~=]/g, '').trim() || 'Empty note';
}

export function filenameFor(id, text) {
    if (!/^[a-z0-9]{6}$/.test(id) || !text.trim())
        return `${id}.md`;

    const safeTitle = titleOf(text)
        .replace(/[<>:"/\\|?*\x00-\x1f]/g, '-')
        .replace(/^[. ]+/, '');
    const stem = Array.from(safeTitle).slice(0, 55).join('').replace(/[. ]+$/, '');
    return `${stem || 'Note'} -- ${id}.md`;
}

export function listNoteFiles(directory) {
    const notes = new Map();
    try {
        const dir = Gio.File.new_for_path(directory);
        const files = dir.enumerate_children('standard::name,standard::type,time::modified', NOFOLLOW, null);
        try {
            let info;
            while ((info = files.next_file(null))) {
                const filename = info.get_name();
                if (!filename.endsWith('.md') || info.get_file_type() !== Gio.FileType.REGULAR)
                    continue;
                const id = filename.match(/ -- ([a-z0-9]{6})\.md$/)?.[1] ?? filename.slice(0, -3);
                if (!id) continue;
                const mtime = info.get_attribute_uint64('time::modified');
                const current = notes.get(id);
                if (!current || filename === `${id}.md` || (current.filename !== `${id}.md` && mtime > current.mtime))
                    notes.set(id, {id, filename, mtime, duplicate: Boolean(current)});
                else
                    current.duplicate = true;
            }
        } finally {
            files.close(null);
        }
    } catch (error) {
        if (!(error instanceof GLib.Error && error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)))
            throw error;
    }
    return [...notes.values()].sort((a, b) => b.mtime - a.mtime);
}
