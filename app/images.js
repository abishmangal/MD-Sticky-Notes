import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {NOFOLLOW} from './note-files.js';

const MAX_BYTES = 16 * 1024 * 1024;
const MAX_PIXELS = 16 * 1024 * 1024;
const MAX_PREVIEW_EDGE = 1024;
const PRIORITY = GLib.PRIORITY_DEFAULT;
const PROBE_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';

Gio._promisify(Gio.File.prototype, 'read_async', 'read_finish');
Gio._promisify(Gio.InputStream.prototype, 'read_bytes_async', 'read_bytes_finish');

const imageLibraries = await Promise.all([import('gi://Gly?version=2'), import('gi://GlyGtk4?version=2')])
    .then(modules => modules.map(module => module.default), () => null);
let previewQueue = Promise.resolve();

export function imageBindingsAvailable() {
    return imageLibraries !== null;
}

export async function probeImageDecoder() {
    await decodeImage(GLib.base64_decode(PROBE_PNG), null);
}

export function loadPreview(file, cancellable) {
    // Limit the memory and subprocesses needed when several notes open at once.
    const preview = previewQueue.then(async () => {
        const data = await readImageFile(file, cancellable);
        return decodeImage(data, cancellable);
    });
    previewQueue = preview.catch(() => {});
    return preview;
}

export async function readImageStream(stream, cancellable) {
    const chunks = [];
    let size = 0;
    try {
        while (size <= MAX_BYTES) {
            const bytes = await stream.read_bytes_async(Math.min(65536, MAX_BYTES - size + 1),
                PRIORITY, cancellable);
            const chunk = bytes.get_data();
            if (!chunk.length) break;
            chunks.push(chunk);
            size += chunk.length;
        }
    } finally {
        stream.close(null);
    }
    if (!size || size > MAX_BYTES) throw new Error('Images must be between 1 byte and 16 MiB.');
    const data = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
        data.set(chunk, offset);
        offset += chunk.length;
    }
    return data;
}

export async function readImageFile(file, cancellable) {
    if (!file.is_native()) throw new Error('Choose a local image file.');
    const info = file.query_info('standard::type,standard::size', NOFOLLOW, cancellable);
    if (info.get_file_type() !== Gio.FileType.REGULAR)
        throw new Error('Choose a regular image file.');
    if (info.get_size() > MAX_BYTES) throw new Error('Images must be at most 16 MiB.');
    const stream = await file.read_async(PRIORITY, cancellable);
    return readImageStream(stream, cancellable);
}

export async function decodeImage(data, cancellable) {
    if (!imageLibraries) throw new Error('Install the Gly and GlyGtk4 2.0 bindings to load images.');
    if (!GLib.find_program_in_path('bwrap')) throw new Error('Install bubblewrap to load images.');
    const [Gly, GlyGtk4] = imageLibraries;
    const loader = Gly.Loader.new_for_bytes(new GLib.Bytes(data));
    loader.set_sandbox_selector(Gly.SandboxSelector.BWRAP);
    const image = await new Promise((resolve, reject) => {
        loader.load_async(cancellable, (_loader, result) => {
            try { resolve(loader.load_finish(result)); } catch (error) { reject(error); }
        });
    });
    const width = image.get_width(), height = image.get_height();
    if (!width || !height || Math.max(width, height) > 8192 || width * height > MAX_PIXELS)
        throw new Error('Image dimensions exceed the preview limit.');

    const request = Gly.FrameRequest.new();
    const scale = Math.min(1, MAX_PREVIEW_EDGE / Math.max(width, height));
    if (scale < 1)
        request.set_scale(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
    const frame = await new Promise((resolve, reject) => {
        image.get_specific_frame_async(request, cancellable, (_image, result) => {
            try { resolve(image.get_specific_frame_finish(result)); } catch (error) { reject(error); }
        });
    });
    return GlyGtk4.frame_get_texture(frame);
}
