import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const PACKAGE_KIT = 'org.freedesktop.PackageKit';
const PACKAGE_KIT_PATH = '/org/freedesktop/PackageKit';
const TRANSACTION = `${PACKAGE_KIT}.Transaction`;
const NATIVE_ARCH = 1 << 18; // PkFilterEnum.ARCH
const NEWEST = 1 << 16;
const ONLY_TRUSTED = 1 << 1; // PkTransactionFlagEnum.ONLY_TRUSTED
const INSTALLED = 1; // PkInfoEnum.INSTALLED
const AVAILABLE = 2;
const SUCCESS = 1; // PkExitEnum.SUCCESS

Gio._promisify(Gio.DBusConnection.prototype, 'call', 'call_finish');
Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async', 'communicate_utf8_finish');

export function imagePackageSetup() {
    const families = [GLib.get_os_info('ID'), ...(GLib.get_os_info('ID_LIKE') ?? '').split(/\s+/)];
    for (const family of families) {
        if (family === 'ubuntu' || family === 'debian')
            return {command: 'sudo apt install', packages: ['gir1.2-gly-2', 'gir1.2-glygtk4-2', 'glycin-loaders', 'bubblewrap']};
        if (family === 'fedora')
            return {command: 'sudo dnf install', packages: ['glycin-libs', 'glycin-gtk4-libs', 'glycin-loaders', 'bubblewrap']};
        if (family === 'arch')
            return {command: 'sudo pacman -S', packages: ['glycin', 'glycin-gtk4', 'bubblewrap']};
    }
    return {packages: []};
}

export async function checkImageSupport(cancellable) {
    // A fresh GJS process can see packages installed since the notes app started.
    const path = Gio.File.new_for_uri(import.meta.url).get_parent().get_child('main.js').get_path();
    const flags = Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_PIPE;
    const process = Gio.Subprocess.new(['/usr/bin/gjs', '-m', path, '--check-images'], flags);
    const [, stderr] = await process.communicate_utf8_async(null, cancellable);
    return {ready: process.get_successful(), detail: stderr?.trim()};
}

async function transaction(method, params, cancellable) {
    const bus = Gio.DBus.system;
    const [path] = (await bus.call(PACKAGE_KIT, PACKAGE_KIT_PATH, PACKAGE_KIT, 'CreateTransaction',
        null, new GLib.VariantType('(o)'), Gio.DBusCallFlags.NONE, -1, cancellable)).deepUnpack();

    const flags = method === 'InstallPackages'
        ? Gio.DBusCallFlags.ALLOW_INTERACTIVE_AUTHORIZATION : Gio.DBusCallFlags.NONE;
    const hints = new GLib.Variant('(as)', [[`interactive=${flags !== Gio.DBusCallFlags.NONE}`]]);
    await bus.call(PACKAGE_KIT, path, TRANSACTION, 'SetHints', hints, null,
        Gio.DBusCallFlags.NONE, -1, cancellable);
    const packages = [];
    let subscription = 0;
    let ownerWatch = 0;
    let cancelId = 0;
    try {
        return await new Promise((resolve, reject) => {
            let detail = '';
            subscription = bus.signal_subscribe(PACKAGE_KIT, TRANSACTION, null, path, null,
                Gio.DBusSignalFlags.NONE, (_bus, _sender, _path, _interface, signal, values) => {
                    if (signal === 'Package') packages.push(values.deepUnpack());
                    else if (signal === 'Packages') packages.push(...values.deepUnpack()[0]);
                    else if (signal === 'ErrorCode') [, detail] = values.deepUnpack();
                    else if (signal === 'Finished') {
                        const [status] = values.deepUnpack();
                        if (status === SUCCESS) resolve(packages);
                        else reject(new Error(detail || 'PackageKit did not complete the operation.'));
                    }
                });
            ownerWatch = bus.signal_subscribe('org.freedesktop.DBus', 'org.freedesktop.DBus', 'NameOwnerChanged',
                '/org/freedesktop/DBus', PACKAGE_KIT, Gio.DBusSignalFlags.NONE,
                (_bus, _sender, _path, _interface, _signal, values) => {
                    const [, oldOwner, newOwner] = values.deepUnpack();
                    if (oldOwner && oldOwner !== newOwner) reject(new Error('The system package manager disconnected.'));
                });
            cancelId = cancellable.connect(() => {
                bus.call(PACKAGE_KIT, path, TRANSACTION, 'Cancel', null, null,
                    Gio.DBusCallFlags.NONE, 3000, null).catch(() => {});
                reject(new Error('The dependency check was cancelled.'));
            });
            if (cancellable.is_cancelled()) return;
            bus.call(PACKAGE_KIT, path, TRANSACTION, method, params, null,
                flags, -1, cancellable).catch(reject);
        });
    } finally {
        if (subscription) bus.signal_unsubscribe(subscription);
        if (ownerWatch) bus.signal_unsubscribe(ownerWatch);
        if (cancelId) cancellable.disconnect(cancelId);
    }
}

export async function installImageDependencies(names, cancellable) {
    const allowed = imagePackageSetup().packages;
    if (!names.length || names.some(name => !allowed.includes(name)))
        throw new Error('Automatic setup is unavailable for this distribution.');
    const resolved = await transaction('Resolve', new GLib.Variant('(tas)', [NATIVE_ARCH | NEWEST, names]), cancellable);
    const toInstall = [];
    for (const name of names) {
        const matches = resolved.filter(([, id]) => id.split(';', 1)[0] === name);
        if (matches.some(([state]) => state === INSTALLED)) continue;
        const candidate = matches.find(([state]) => state === AVAILABLE);
        if (!candidate) throw new Error(`${name} is unavailable in the configured package repositories.`);
        toInstall.push(candidate[1]);
    }
    if (toInstall.length) {
        await transaction('InstallPackages', new GLib.Variant('(tas)', [ONLY_TRUSTED, toInstall]), cancellable);
    }
}
