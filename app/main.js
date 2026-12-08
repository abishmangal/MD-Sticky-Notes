import GLib from 'gi://GLib';

// The skip-taskbar hint is available on X11, including XWayland.
GLib.setenv('GDK_BACKEND', 'x11', true);
// Avoid passing a desktop startup sequence to GTK or a running Notes instance.
GLib.unsetenv('DESKTOP_STARTUP_ID');
GLib.unsetenv('XDG_ACTIVATION_TOKEN');

await import('./app.js');
