import Gtk from 'gi://Gtk?version=4.0';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import Pango from 'gi://Pango';
import {inline, escapeMarkup} from './markdown.js';

export function openUri(uri) {
    if (/^(https?:|mailto:)/.test(uri)) {
        try { Gio.AppInfo.launch_default_for_uri(uri, null); } catch (_e) { /* ignore */ }
    }
}

export function makeTable(b, availW, dark) {
    const grid = new Gtk.Grid({halign: Gtk.Align.START, margin_end: 2});
    const cols = Math.max(b.head.length, ...b.rows.map(r => r.length));
    const put = (txt, c, r, head) => {
        const l = new Gtk.Label({
            use_markup: true, label: inline(txt ?? '', dark), wrap: true, wrap_mode: Pango.WrapMode.WORD_CHAR,
            xalign: {left: 0, center: 0.5, right: 1}[b.aligns[c] ?? 'left'], hexpand: true,
        });
        l.add_css_class('cell');
        if (head) l.add_css_class('th');
        l.connect('activate-link', (_l, uri) => { openUri(uri); return true; });
        grid.attach(l, c, r, 1, 1);
    };
    for (let c = 0; c < cols; c++) put(b.head[c], c, 0, true);
    b.rows.forEach((row, r) => { for (let c = 0; c < cols; c++) put(row[c], c, r + 1, false); });
    return new Gtk.ScrolledWindow({
        hscrollbar_policy: Gtk.PolicyType.NEVER, vscrollbar_policy: Gtk.PolicyType.NEVER,
        propagate_natural_height: true, child: grid, width_request: availW, halign: Gtk.Align.START,
    });
}

export function makeImage(b, availW, resolveImage) {
    const path = resolveImage(b.src);
    const missing = msg => new Gtk.Label({use_markup: true, label: `<i>🖼 ${escapeMarkup(msg)}: ${escapeMarkup(b.src)}</i>`, xalign: 0, halign: Gtk.Align.START});
    if (!path) return missing('image not found');
    try {
        const tex = Gdk.Texture.new_from_filename(path);
        const ow = tex.get_width(), oh = tex.get_height();
        const w = Math.max(1, Math.min(b.width || ow, ow, availW));
        const pic = Gtk.Picture.new_for_paintable(tex);
        pic.set_size_request(w, Math.round(oh * w / ow));
        pic.set_halign(Gtk.Align.START);
        return pic;
    } catch (_e) {
        return missing('cannot load');
    }
}
