#!@GJS@ -m
import GLib from 'gi://GLib';

// Avoid passing a desktop startup sequence to GTK or a running Notes instance.
GLib.unsetenv('DESKTOP_STARTUP_ID');
GLib.unsetenv('XDG_ACTIVATION_TOKEN');

await import('./app.js');
