// Obsidian-style live preview on a plain GtkTextView: markdown stays in the buffer,
// markers are hidden on lines/spans the cursor isn't in, and tables/images/rules/bullets/
// checkboxes are drawn as overlay widgets.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';
import Gdk from 'gi://Gdk?version=4.0';
import Pango from 'gi://Pango';

import {parseMarkdown} from './markdown.js';
import {makeTable, makeImage, openUri} from './render.js';

const cp = (str, idx) => [...str.slice(0, idx)].length;
const unwrap = r => (Array.isArray(r) ? r[r.length - 1] : r); // GTK 4.14 vs 4.20 signatures
const LISTRE = /^(\s*)([-*+]|\d+[.)])(\s+)(\[[ xX]\]\s+)?/;
const rgba = s => { const c = new Gdk.RGBA(); c.parse(s); return c; };
const V = Gtk.Orientation.VERTICAL;

const SPANS = [
    [/`([^`\n]+)`/g, 1, 'code'],
    [/\*\*([^*\n]+?)\*\*/g, 2, 'bold'],
    [/__([^_\n]+?)__/g, 2, 'bold'],
    [/(?<![*\w])\*([^*\s][^*\n]*?)\*(?!\*)/g, 1, 'italic'],
    [/(?<![_\w])_([^_\s][^_\n]*?)_(?![_\w])/g, 1, 'italic'],
    [/~~(.+?)~~/g, 2, 'strike'],
    [/==(.+?)==/g, 2, 'mark'],
];

export class LiveEditor {
    constructor(view, resolveImage) {
        this.view = view;
        this.buf = view.get_buffer();
        this.resolveImage = resolveImage;
        this.overlays = [];
        this.links = new Map();
        this._dyn = new Map();
        // GtkTextView has no working public API to remove overlays, so widgets are hidden and reused
        this._pool = {check: [], label: [], block: []};
        this._blocks = new Map();
        this._pending = 0;
        this._settle = 0;
        this._lastW = -1;
        this._makeTags();
        this._changedId = this.buf.connect('changed', () => this.schedule());
        this._cursorId = this.buf.connect('notify::cursor-position', () => this.schedule());
        this._tickId = view.add_tick_callback(() => {
            if (view.get_width() !== this._lastW && view.get_width() > 0) this.schedule();
            this._position(); // cheap: only moves overlays whose coordinates changed (layout validates lazily)
            return GLib.SOURCE_CONTINUE;
        });
        this._ctrlClick();
    }

    schedule() {
        if (this._pending) return;
        this._pending = GLib.idle_add(GLib.PRIORITY_HIGH_IDLE, () => {
            this._pending = 0; this.refresh(); return GLib.SOURCE_REMOVE;
        });
    }

    dispose() {
        for (const {request} of this._blocks.values()) request?.cancel();
        if (this._pending) GLib.source_remove(this._pending);
        this.buf.disconnect(this._changedId);
        this.buf.disconnect(this._cursorId);
        this.view.remove_tick_callback(this._tickId);
    }

    _makeTags() {
        const table = this.buf.get_tag_table(), lm = this.view.get_left_margin(), rm = this.view.get_right_margin();
        const t = (name, p) => table.add(new Gtk.TextTag({name, ...p}));
        t('hide', {invisible: true});
        t('h1', {weight: 700, scale: 1.6}); t('h2', {weight: 700, scale: 1.35}); t('h3', {weight: 700, scale: 1.15});
        t('bold', {weight: 700}); t('italic', {style: Pango.Style.ITALIC}); t('strike', {strikethrough: true});
        t('mark', {background: '#ffe14d', foreground: '#222222'});
        t('marker', {foreground: '#2b6cb0'});
        t('done', {foreground: '#888888', strikethrough: true});
        t('link', {foreground: '#2b6cb0', underline: Pango.Underline.SINGLE});
        t('tag', {foreground: '#2b6cb0'});
        t('code', {family: 'monospace', background_rgba: rgba('rgba(0,0,0,0.09)')});
        t('codeblock', {family: 'monospace', paragraph_background_rgba: rgba('rgba(0,0,0,0.07)'), left_margin: lm, right_margin: rm});
        t('quote', {foreground: '#555555', left_margin: lm + 8, paragraph_background_rgba: rgba('rgba(0,0,0,0.04)')});
        t('callout', {weight: 700, foreground: '#2b6cb0'});
    }

    setDark(dark) {
        this._dark = dark;
        const table = this.buf.get_tag_table();
        const accent = dark ? '#99caff' : '#245994';
        for (const name of ['marker', 'link', 'tag', 'callout'])
            table.lookup(name).foreground = accent;
        table.lookup('done').foreground = dark ? '#b0b0b0' : '#626262';
        table.lookup('quote').foreground = dark ? '#d3d3d3' : '#555555';
        this.schedule();
    }

    _dynTag(name, props) {
        if (!this._dyn.has(name)) {
            const tag = new Gtk.TextTag({name, ...props});
            this.buf.get_tag_table().add(tag);
            this._dyn.set(name, tag);
        }
        return name;
    }

    _ctrlClick() {
        const g = new Gtk.GestureClick({button: 1});
        g.set_propagation_phase(Gtk.PropagationPhase.CAPTURE);
        g.connect('pressed', (gesture, _n, x, y) => {
            const [bx, by] = this.view.window_to_buffer_coords(Gtk.TextWindowType.WIDGET, x, y);
            const box = this.overlays.find(o => o.pool === 'check' && bx >= o.lx - 3 && bx <= o.lx + 24 && by >= o.ly - 2 && by <= o.ly + 22);
            if (box) {
                gesture.set_state(Gtk.EventSequenceState.CLAIMED);
                this._toggleTask(box.line);
                return;
            }
            if (!(gesture.get_current_event_state() & Gdk.ModifierType.CONTROL_MASK)) return;
            const it = unwrap(this.view.get_iter_at_location(bx, by));
            const off = it.get_line_offset();
            const hit = (this.links.get(it.get_line()) ?? []).find(l => off >= l.a && off <= l.z);
            if (hit) openUri(hit.url);
        });
        this.view.add_controller(g);
    }

    refresh() {
        const buf = this.buf, view = this.view;
        const text = buf.get_text(buf.get_start_iter(), buf.get_end_iter(), true);
        const lines = text.split('\n');
        const cur = buf.get_iter_at_mark(buf.get_insert());
        const curLine = cur.get_line(), curOff = cur.get_line_offset();

        buf.remove_all_tags(buf.get_start_iter(), buf.get_end_iter());
        for (const o of this.overlays) {
            o.widget.set_visible(false);
            if (o.pool) this._pool[o.pool].push(o.widget);
        }
        this.overlays = [];
        this.links = new Map();
        this._lastW = view.get_width();

        const availW = Math.max(120, this._lastW - view.get_left_margin() - view.get_right_margin());
        const at = (l, idx) => {
            if (l >= lines.length) return buf.get_end_iter();
            return unwrap(buf.get_iter_at_line_offset(l, cp(lines[l], idx)));
        };
        const apply = (name, l, a, z) => { if (z > a) buf.apply_tag_by_name(name, at(l, a), at(l, z)); };
        const hide = (l, a, z) => apply('hide', l, a, z);
        const hideLine = l => {
            const s = at(l, 0), e = l + 1 < lines.length ? at(l + 1, 0) : buf.get_end_iter();
            buf.apply_tag_by_name('hide', s, e);
        };
        const ctx = {curLine, curOff}, lm = view.get_left_margin();

        const usedBlocks = new Set();
        const blockWidget = (b, active, make) => {
            const key = `${b.type}:${b.start}:${availW}:${lines.slice(b.start, b.end + 1).join('\n')}`;
            usedBlocks.add(key);
            if (active) return;
            let block = this._blocks.get(key);
            if (!block) {
                const request = b.type === 'image' ? new Gio.Cancellable() : null;
                let widget = this._pool.block.pop();
                if (!widget) {
                    widget = new Gtk.Box();
                    view.add_overlay(widget, 0, 0);
                    const click = new Gtk.GestureClick({button: 1});
                    click.connect('pressed', () => {
                        buf.place_cursor(unwrap(buf.get_iter_at_line(widget._start)));
                        view.grab_focus();
                    });
                    widget.add_controller(click);
                }
                widget.append(make(request));
                block = {widget, request};
                this._blocks.set(key, block);
            }
            const {widget} = block;
            widget._start = b.start;
            widget.set_visible(true);
            const h = Math.ceil(widget.measure(V, availW)[1]) + 4;
            buf.apply_tag_by_name('hide', at(b.start, 0), at(b.end, lines[b.end].length));
            // reserve vertical room on the one line that stays visible, and shrink that line itself
            buf.apply_tag_by_name(this._dynTag(`res${h}`, {pixels_above_lines: h}), at(b.end, 0), at(b.end, 1));
            if (b.end + 1 < lines.length)
                buf.apply_tag_by_name(this._dynTag('tiny', {scale: 0.3}), at(b.end, lines[b.end].length), at(b.end + 1, 0));
            this.overlays.push({widget, kind: 'block', line: b.end});
            // the blank line after a block only exists as markdown separation: hide it unless the cursor is on it
            const n = b.end + 1;
            if (n < lines.length - 1 && !lines[n].trim() && n !== curLine) hideLine(n);
        };

        let imagePreviews = 0, blockPreviews = 0;
        for (const b of parseMarkdown(text)) {
            const active = curLine >= b.start && curLine <= b.end;
            switch (b.type) {
            case 'heading': {
                const l = b.start, m = lines[l].match(/^#{1,6}\s+/);
                apply(`h${Math.min(b.level, 3)}`, l, 0, lines[l].length);
                if (l !== curLine) hide(l, 0, m[0].length);
                this._spans(lines[l], l, m[0].length, ctx, apply, hide);
                break;
            }
            case 'paragraph':
                for (let l = b.start; l <= b.end; l++) this._spans(lines[l], l, 0, ctx, apply, hide);
                break;
            case 'item': {
                const l = b.start, m = lines[l].match(LISTRE), len = m[0].length;
                if (b.task) apply('done', l, len, lines[l].length);
                if (l === curLine) apply('marker', l, 0, len);
                else {
                    hide(l, 0, len);
                    buf.apply_tag_by_name(this._dynTag(`li${b.indent}`, {left_margin: lm + b.indent * 18 + 22}), at(l, 0), at(l, Math.max(1, lines[l].length)));
                    const pool = b.task !== null ? 'check' : 'label';
                    let w = this._pool[pool].pop();
                    if (!w) {
                        w = pool === 'check' ? new Gtk.CheckButton() : new Gtk.Label();
                        // purely visual: clicks go to the text view, where _onPress handles them
                        // (a real click on the widget would also move the cursor and swap the line to raw text)
                        w.set_can_target(false);
                        view.add_overlay(w, 0, 0);
                    }
                    w._line = l; w._busy = true;
                    if (pool === 'check') w.set_active(b.task);
                    else w.set_label(b.ordered ? b.marker : (b.indent % 2 ? '◦' : '•'));
                    w._busy = false;
                    w.set_visible(true);
                    this.overlays.push({widget: w, kind: 'item', pool, line: l, col: cp(lines[l], len), indent: b.indent});
                }
                this._spans(lines[l], l, len, ctx, apply, hide);
                break;
            }
            case 'code':
                for (let l = b.start; l <= b.end; l++) apply('codeblock', l, 0, lines[l].length);
                if (!active) { hideLine(b.start); if (b.closed) hideLine(b.end); }
                break;
            case 'quote':
            case 'callout':
                for (let l = b.start; l <= b.end; l++) {
                    const m = lines[l].match(/^\s*>\s?/);
                    apply('quote', l, 0, lines[l].length);
                    if (l !== curLine) hide(l, 0, m[0].length);
                    if (b.type === 'callout' && l === b.start) apply('callout', l, m[0].length, lines[l].length);
                    this._spans(lines[l], l, m[0].length, ctx, apply, hide);
                }
                break;
            case 'table':
                if (blockPreviews++ < 100 && b.rows.length <= 100 &&
                    b.head.length <= 20 && b.rows.every(row => row.length <= 20))
                    blockWidget(b, active, () => makeTable(b, availW, this._dark));
                break;
            case 'image':
                if (imagePreviews++ < 24) {
                    blockWidget(b, active, request =>
                        makeImage(b, availW, this.resolveImage, request, () => this.schedule()));
                }
                break;
            case 'hr':
                if (blockPreviews++ < 100) {
                    blockWidget(b, active, () => new Gtk.Separator({
                        valign: Gtk.Align.CENTER, halign: Gtk.Align.START, width_request: availW,
                    }));
                }
                break;
            }
        }
        for (const [key, {widget, request}] of this._blocks) {
            if (usedBlocks.has(key)) continue;
            request?.cancel();
            widget.remove(widget.get_first_child());
            this._pool.block.push(widget);
            this._blocks.delete(key);
        }
        this._settle = 8;
    }

    _spans(line, l, base, ctx, apply, hide) {
        const s = line.slice(base);
        const claimed = [];
        const free = (a, z) => !claimed.some(([x, y]) => a < y && z > x);
        const isActive = (a, z) => l === ctx.curLine && ctx.curOff >= cp(line, a) && ctx.curOff <= cp(line, z);
        for (const [rx, n, tag] of SPANS) {
            for (const m of s.matchAll(rx)) {
                const a = base + m.index, z = a + m[0].length;
                if (!free(a, z)) continue;
                claimed.push([a, z]);
                apply(tag, l, a + n, z - n);
                if (!isActive(a, z)) { hide(l, a, a + n); hide(l, z - n, z); }
            }
        }
        const links = [];
        for (const m of s.matchAll(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g)) {
            const a = base + m.index, z = a + m[0].length;
            if (!free(a, z)) continue;
            claimed.push([a, z]);
            const ds = a + 2 + (m[2] ? m[1].length + 1 : 0), de = z - 2;
            apply('link', l, ds, de);
            if (!isActive(a, z)) { hide(l, a, ds); hide(l, de, z); }
        }
        for (const m of s.matchAll(/(?<!!)\[([^\]]+)\]\(([^)\s]+)\)/g)) {
            const a = base + m.index, z = a + m[0].length;
            if (!free(a, z)) continue;
            claimed.push([a, z]);
            const ds = a + 1, de = ds + m[1].length;
            apply('link', l, ds, de);
            links.push({a: cp(line, a), z: cp(line, z), url: m[2]});
            if (!isActive(a, z)) { hide(l, a, ds); hide(l, de, z); }
        }
        if (links.length) this.links.set(l, links);
        for (const m of s.matchAll(/(?<=^|\s)#[\w/-]*[A-Za-z_][\w/-]*/g)) {
            const a = base + m.index;
            if (free(a, a + m[0].length)) apply('tag', l, a, a + m[0].length);
        }
    }

    _toggleTask(line) {
        const buf = this.buf;
        const ls = unwrap(buf.get_iter_at_line(line));
        const le = ls.copy();
        if (!le.ends_line()) le.forward_to_line_end();
        const text = buf.get_text(ls, le, true);
        const i = text.search(/\[[ xX]\]/);
        if (i < 0) return;
        const a = unwrap(buf.get_iter_at_line_offset(line, cp(text, i) + 1));
        const z = a.copy(); z.forward_char();
        const checked = text[i + 1] === ' ';
        buf.begin_user_action();
        buf.delete(a, z);
        buf.insert(unwrap(buf.get_iter_at_line_offset(line, cp(text, i) + 1)), checked ? 'x' : ' ', -1);
        buf.end_user_action();
    }

    _move(o, x, y) {
        if (o.lx === x && o.ly === y) return;
        o.lx = x; o.ly = y;
        this.view.move_overlay(o.widget, x, y);
    }

    _position() {
        const view = this.view, buf = this.buf, lm = view.get_left_margin();
        for (const o of this.overlays) {
            try {
                if (o.kind === 'block') {
                    const [y] = view.get_line_yrange(unwrap(buf.get_iter_at_line(o.line)));
                    this._move(o, lm, y);
                } else {
                    const [y] = view.get_line_yrange(unwrap(buf.get_iter_at_line(o.line)));
                    const fh = this._fontHeight ??= view.create_pango_layout('Ag').get_pixel_size()[1];
                    const h = o.widget.measure(V, -1)[1];
                    this._move(o, lm + o.indent * 18, Math.round(y + (fh - h) / 2));
                }
            } catch (_e) { /* layout not ready yet */ }
        }
    }
}
