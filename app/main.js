#!@GJS@ -m
import GLib from 'gi://GLib';
import System from 'system';

// Avoid passing a desktop startup sequence to GTK or a running Notes instance.
GLib.unsetenv('DESKTOP_STARTUP_ID');
GLib.unsetenv('XDG_ACTIVATION_TOKEN');

const {run} = await import('./app.js');
System.exit(await run());
