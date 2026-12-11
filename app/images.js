import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {privateFileInfo} from './note-files.js';

const MAX_BYTES = 16 * 1024 * 1024;
const MAX_PIXELS = 16 * 1024 * 1024;
const MAX_PREVIEW_EDGE = 1024;
const PRIORITY = GLib.PRIORITY_DEFAULT;

Gio._promisify(Gio.File.prototype, 'read_async', 'read_finish');
Gio._promisify(Gio.InputStream.prototype, 'read_bytes_async', 'read_bytes_finish');

const imageLibraries = await Promise.all([import('gi://Gly?version=2'), import('gi://GlyGtk4?version=2')])
    .then(modules => modules.map(module => module.default), () => null);
if (imageLibraries) {
    const [Gly] = imageLibraries;
    Gio._promisify(Gly.Loader.prototype, 'load_async', 'load_finish');
    Gio._promisify(Gly.Image.prototype, 'get_specific_frame_async', 'get_specific_frame_finish');
}
let previewQueue = Promise.resolve();

export function imageSupportError() {
    if (!imageLibraries)
        return 'Install the Gly and GlyGtk4 2.0 bindings and glycin loaders for image support.';
    if (!GLib.find_program_in_path('bwrap'))
        return 'Install bubblewrap for image support.';
    return null;
}

export function loadPreview(file, cancellable) {
    // Limit the memory and subprocesses needed when several notes open at once.
    const preview = previewQueue.then(async () => {
        const data = await readImageFile(file, cancellable);
        return decodeImage(data, cancellable);
    });
    previewQueue = preview.then(() => undefined, () => undefined);
    return preview;
}

export async function readImageStream(stream, cancellable) {
    const output = Gio.MemoryOutputStream.new_resizable();
    let size = 0;
    try {
        while (size <= MAX_BYTES) {
            const bytes = await stream.read_bytes_async(Math.min(65536, MAX_BYTES - size + 1),
                PRIORITY, cancellable);
            const length = bytes.get_size();
            if (!length) break;
            size += length;
            if (size > MAX_BYTES) break;
            output.write_bytes(bytes, cancellable);
        }
    } finally {
        output.close(null);
        stream.close(null);
    }
    if (!size || size > MAX_BYTES) throw new Error('Images must be between 1 byte and 16 MiB.');
    return output.steal_as_bytes().get_data();
}

export async function readImageFile(file, cancellable) {
    if (!file.is_native()) throw new Error('Choose a local image file.');
    const info = privateFileInfo(file, cancellable);
    if (info.get_size() > MAX_BYTES) throw new Error('Images must be at most 16 MiB.');
    const stream = await file.read_async(PRIORITY, cancellable);
    return readImageStream(stream, cancellable);
}

export async function decodeImage(data, cancellable) {
    const supportError = imageSupportError();
    if (supportError) throw new Error(supportError);
    const [Gly, GlyGtk4] = imageLibraries;
    const loader = Gly.Loader.new_for_bytes(new GLib.Bytes(data));
    loader.set_sandbox_selector(Gly.SandboxSelector.BWRAP);
    const image = await loader.load_async(cancellable);
    const width = image.get_width(), height = image.get_height();
    if (!width || !height || Math.max(width, height) > 8192 || width * height > MAX_PIXELS)
        throw new Error('Image dimensions exceed the preview limit.');

    const request = Gly.FrameRequest.new();
    const scale = Math.min(1, MAX_PREVIEW_EDGE / Math.max(width, height));
    if (scale < 1)
        request.set_scale(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
    const frame = await image.get_specific_frame_async(request, cancellable);
    return GlyGtk4.frame_get_texture(frame);
}
