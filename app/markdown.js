// Pure markdown parser (no GTK) -> block list + Pango-markup inline renderer.

export function escapeMarkup(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
const escAttr = s => escapeMarkup(s).replace(/"/g, '&quot;');

export function inline(src, dark = false) {
    const accent = dark ? '#99caff' : '#245994';
    const stash = [];
    const hold = h => `\u0000${stash.push(h) - 1}\u0001`;
    let s = src.replace(/[\u0000\u0001]/g, '\uFFFD');

    s = s.replace(/`([^`\n]+)`/g, (_, c) =>
        hold(`<span font_family="monospace" background="#ececec" foreground="#333333">${escapeMarkup(c)}</span>`));
    s = s.replace(/!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g, (_, n) => hold(`🖼 ${escapeMarkup(n)}`));
    s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, (_, a) => hold(`🖼 ${escapeMarkup(a)}`));
    s = s.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, n, a) =>
        hold(`<span foreground="${accent}">${escapeMarkup(a || n)}</span>`));
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, t, u) =>
        hold(`<a href="${escAttr(u)}">${inline(t, dark)}</a>`));

    s = escapeMarkup(s);

    s = s.replace(/(https?:\/\/[^\s<>\u0000]+?)(?=[.,;:!?)]*(?:\s|$))/g,
        (_, u) => hold(`<a href="${u.replace(/"/g, '&quot;')}">${u}</a>`));
    s = s.replace(/\*\*\*(?=\S)(.+?)(?<=\S)\*\*\*/g, '<b><i>$1</i></b>');
    s = s.replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, '<b>$1</b>');
    s = s.replace(/__(?=\S)(.+?)(?<=\S)__/g, '<b>$1</b>');
    s = s.replace(/\*(?=\S)(.+?)(?<=\S)\*/g, '<i>$1</i>');
    s = s.replace(/(^|[^\w])_(?=\S)(.+?)(?<=\S)_(?!\w)/g, '$1<i>$2</i>');
    s = s.replace(/~~(.+?)~~/g, '<s>$1</s>');
    s = s.replace(/==(.+?)==/g, '<span background="#ffe14d" foreground="#222222">$1</span>');
    s = s.replace(/(^|\s)#([\w\/-]*[A-Za-z_][\w\/-]*)/g, `$1<span foreground="${accent}">#$2</span>`);

    return s.replace(/\u0000(\d+)\u0001/g, (_, i) => stash[+i]);
}

const FENCE = /^\s*(`{3,}|~{3,})\s*([\w+-]*)\s*$/;
const HEAD = /^(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const HR = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const LIST = /^(\s*)([-*+]|\d+[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/;
const IMG_WIKI = /^\s*!\[\[([^\]|]+)(?:\|(\d+))?\]\]\s*$/;
const IMG_MD = /^\s*!\[([^\]]*)\]\(([^)]+)\)\s*$/;
const TSEP = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const QUOTE = /^\s*>/;

const splitRow = r => r.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, '|'));

function isTableStart(lines, i) {
    return lines[i].includes('|') && i + 1 < lines.length &&
        lines[i + 1].includes('|') && TSEP.test(lines[i + 1]);
}
function isBlockStart(lines, i) {
    const l = lines[i];
    return FENCE.test(l) || HEAD.test(l) || HR.test(l) || LIST.test(l) ||
        IMG_WIKI.test(l) || IMG_MD.test(l) || QUOTE.test(l) || isTableStart(lines, i);
}

export function parseMarkdown(text) {
    const lines = text.replace(/\r/g, '').split('\n');
    return parseLines(lines, lines.map((_, i) => i));
}

function parseLines(lines, nos, depth = 0) {
    const blocks = [];
    let i = 0, m, count = 0, prevI = 0;
    const fin = () => {
        if (blocks.length > count) {
            const b = blocks[blocks.length - 1];
            b.start = nos[prevI]; b.end = nos[Math.min(i, lines.length) - 1];
            count = blocks.length;
        }
    };
    while (i < lines.length) {
        fin(); prevI = i;
        const line = lines[i];
        if (/^\s*$/.test(line)) { i++; continue; }

        if ((m = line.match(FENCE))) {
            const fence = m[1][0], lang = m[2];
            const body = [];
            i++;
            while (i < lines.length && !new RegExp(`^\\s*${fence}{3,}\\s*$`).test(lines[i])) body.push(lines[i++]);
            const closed = i < lines.length;
            i++;
            blocks.push({type: 'code', lang, closed, text: body.join('\n')});
            continue;
        }
        if ((m = line.match(HEAD))) {
            blocks.push({type: 'heading', level: m[1].length, text: m[2]});
            i++; continue;
        }
        if (HR.test(line)) { blocks.push({type: 'hr'}); i++; continue; }
        if (QUOTE.test(line)) {
            const body = [], bn = [];
            while (i < lines.length && QUOTE.test(lines[i])) {
                body.push(lines[i].replace(/^\s*>\s?/, '')); bn.push(nos[i]); i++;
            }
            const c = body[0].match(/^\[!(\w+)\][+-]?\s*(.*)$/);
            // The live preview can still display the outer quote at the nesting limit.
            const children = depth >= 16 ? [] : c
                ? parseLines(body.slice(1), bn.slice(1), depth + 1)
                : parseLines(body, bn, depth + 1);
            if (c) blocks.push({type: 'callout', kind: c[1].toLowerCase(), title: c[2], children});
            else blocks.push({type: 'quote', children});
            continue;
        }
        if (isTableStart(lines, i)) {
            const head = splitRow(line);
            const aligns = splitRow(lines[i + 1]).map(c => c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : 'left');
            const rows = [];
            i += 2;
            while (i < lines.length && lines[i].includes('|') && !/^\s*$/.test(lines[i])) rows.push(splitRow(lines[i++]));
            blocks.push({type: 'table', head, aligns, rows});
            continue;
        }
        if ((m = line.match(IMG_WIKI))) {
            blocks.push({type: 'image', src: m[1].trim(), alt: m[1], width: m[2] ? +m[2] : 0});
            i++; continue;
        }
        if ((m = line.match(IMG_MD))) {
            let alt = m[1], width = 0;
            const w = alt.match(/\|(\d+)$/);
            if (w) { width = +w[1]; alt = alt.slice(0, w.index); }
            blocks.push({type: 'image', src: m[2].trim().replace(/\s+".*"$/, ''), alt, width});
            i++; continue;
        }
        if ((m = line.match(LIST))) {
            const ind = m[1].replace(/\t/g, '    ').length;
            blocks.push({
                type: 'item', indent: Math.min(6, Math.floor(ind / 2)),
                ordered: /\d/.test(m[2]), marker: m[2],
                task: m[3] === undefined ? null : m[3] !== ' ',
                text: m[4], line: nos[i],
            });
            i++; continue;
        }
        const para = [line];
        i++;
        while (i < lines.length && !/^\s*$/.test(lines[i]) && !isBlockStart(lines, i)) para.push(lines[i++]);
        blocks.push({type: 'paragraph', text: para.join('\n')});
    }
    fin();
    return blocks;
}
