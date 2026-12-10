#!@GJS@ -m
import GLib from 'gi://GLib';
import System from 'system';

if (System.programArgs[0] === '--check-images') {
    try {
        const {probeImageDecoder} = await import('./images.js');
        await probeImageDecoder();
        System.exit(0);
    } catch (error) {
        printerr(error.message);
        System.exit(1);
    }
}

// Avoid passing a desktop startup sequence to GTK or a running Notes instance.
GLib.unsetenv('DESKTOP_STARTUP_ID');
GLib.unsetenv('XDG_ACTIVATION_TOKEN');

const {run} = await import('./app.js');
System.exit(await run());
