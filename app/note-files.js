import Gio from 'gi://Gio';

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
        const files = dir.enumerate_children('standard::name,time::modified', Gio.FileQueryInfoFlags.NONE, null);
        try {
            let info;
            while ((info = files.next_file(null))) {
                const filename = info.get_name();
                if (!filename.endsWith('.md')) continue;
                const id = filename.match(/ -- ([a-z0-9]{6})\.md$/)?.[1] ?? filename.slice(0, -3);
                const mtime = info.get_attribute_uint64('time::modified');
                const current = notes.get(id);
                if (!current || filename === `${id}.md` || (current.filename !== `${id}.md` && mtime > current.mtime))
                    notes.set(id, {id, filename, mtime});
            }
        } finally {
            files.close(null);
        }
    } catch (error) {
        if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            throw error;
    }
    return [...notes.values()].sort((a, b) => b.mtime - a.mtime);
}
