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

const FENCE = /^\s*(`{3,}|~{3,})\s*[\w+-]*\s*$/;
const HEAD = /^(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const HR = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
export const LIST_PREFIX = /^(\s*)([-*+]|\d+[.)])(\s+)(?:\[([ xX])\](\s+|$))?/;
export const HEADING_PREFIX = /^#{1,6}\s+/;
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
    return FENCE.test(l) || HEAD.test(l) || HR.test(l) || LIST_PREFIX.test(l) ||
        IMG_WIKI.test(l) || IMG_MD.test(l) || QUOTE.test(l) || isTableStart(lines, i);
}

export function parseMarkdown(text) {
    const lines = text.replace(/\r/g, '').split('\n');
    const blocks = [];
    let i = 0;
    const add = (start, block) => blocks.push({...block, start, end: Math.min(i, lines.length) - 1});
    while (i < lines.length) {
        const start = i;
        const line = lines[i++];
        if (!line.trim()) continue;
        let match;

        if ((match = line.match(FENCE))) {
            const closingFence = new RegExp(`^\\s*${match[1][0]}{3,}\\s*$`);
            while (i < lines.length && !closingFence.test(lines[i])) i++;
            const closed = i < lines.length;
            if (closed) i++;
            add(start, {type: 'code', closed});
            continue;
        }
        if ((match = line.match(HEAD))) {
            add(start, {type: 'heading', level: match[1].length});
            continue;
        }
        if (HR.test(line)) {
            add(start, {type: 'hr'});
            continue;
        }
        if (QUOTE.test(line)) {
            const callout = /^\s*>\s?\[!\w+\]/.test(line);
            while (i < lines.length && QUOTE.test(lines[i])) i++;
            add(start, {type: callout ? 'callout' : 'quote'});
            continue;
        }
        if (isTableStart(lines, start)) {
            const head = splitRow(line);
            const aligns = splitRow(lines[i]).map(c => c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : 'left');
            const rows = [];
            i++;
            while (i < lines.length && lines[i].includes('|') && !/^\s*$/.test(lines[i])) rows.push(splitRow(lines[i++]));
            add(start, {type: 'table', head, aligns, rows});
            continue;
        }
        if ((match = line.match(IMG_WIKI))) {
            add(start, {type: 'image', src: match[1].trim(), width: Number(match[2] ?? 0)});
            continue;
        }
        if ((match = line.match(IMG_MD))) {
            const width = Number(match[1].match(/\|(\d+)$/)?.[1] ?? 0);
            add(start, {type: 'image', src: match[2].trim().replace(/\s+".*"$/, ''), width});
            continue;
        }
        if ((match = line.match(LIST_PREFIX))) {
            const indent = match[1].replace(/\t/g, '    ').length;
            // The preview recognizes a task marker only when followed by whitespace.
            const task = match[5] ? match[4] !== ' ' : null;
            add(start, {
                type: 'item', indent: Math.min(6, Math.floor(indent / 2)),
                ordered: /\d/.test(match[2]), marker: match[2], task,
                prefixLength: match[0].length - (match[4] !== undefined && !match[5] ? 3 : 0),
            });
            continue;
        }
        while (i < lines.length && lines[i].trim() && !isBlockStart(lines, i)) i++;
        add(start, {type: 'paragraph'});
    }
    return blocks;
}
