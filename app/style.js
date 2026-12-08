import {COLORS} from './store.js';

let css = `
window.sticky headerbar { box-shadow: none; border: none; min-height: 30px; padding: 0 4px; color: inherit; }
window.sticky headerbar button { min-height: 22px; min-width: 22px; padding: 2px 6px; }
window.sticky button { color: inherit; }
window.sticky headerbar menubutton.flat > button {
    background: transparent;
    border-color: transparent;
    box-shadow: none;
}
window.sticky button:not(.swatch):hover,
window.sticky button:not(.swatch):active,
window.sticky button:not(.swatch):checked,
window.sticky headerbar menubutton.flat:checked > button {
    background: alpha(currentColor, 0.15);
    box-shadow: none;
}
window.sticky scrolledwindow, window.sticky textview, window.sticky textview text { background: transparent; color: inherit; }
window.sticky textview { font-size: 11pt; }
window.sticky .toolbar-row { padding: 2px 6px; background: alpha(currentColor, 0.06); }
window.sticky:not(.collapsed):not(.maximized):not(.fullscreen):not(.tiled):not(.tiled-top):not(.tiled-right):not(.tiled-bottom):not(.tiled-left),
window.sticky:not(.collapsed):not(.maximized):not(.fullscreen):not(.tiled):not(.tiled-top):not(.tiled-right):not(.tiled-bottom):not(.tiled-left) .toolbar-row {
    border-bottom-left-radius: 15px;
    border-bottom-right-radius: 15px;
}
window.sticky .toolbar-row button { min-height: 20px; padding: 0 8px; }
window.sticky checkbutton check { border: 1px solid alpha(currentColor, 0.55); background: transparent; color: inherit; }
window.sticky checkbutton check:checked { background: #2b6cb0; border-color: #2b6cb0; color: #ffffff; }
window.sticky .cell { padding: 4px 8px; border: 1px solid alpha(currentColor, 0.3); margin: 0 -1px -1px 0; }
window.sticky .th { background: alpha(currentColor, 0.08); font-weight: bold; }
window.sticky .swatch { min-width: 22px; min-height: 22px; border-radius: 11px; padding: 0; border: 1px solid alpha(currentColor, 0.3); }
window.sticky popover > contents { background: #ffffff; color: #2b2b2b; }
window.sticky.dark popover > contents { background: #292a30; color: #f5f5f5; }
window.sticky popover modelbutton { color: inherit; }
window.sticky popover modelbutton:hover { background: alpha(currentColor, 0.08); }
window.sticky popover modelbutton:disabled { color: alpha(currentColor, 0.4); }
window.sticky.collapsed { border-radius: 22px; }
window.sticky .note-widget {
    border-radius: 22px;
    border: 1px solid alpha(currentColor, 0.23);
    padding: 8px 12px;
}
window.sticky .note-widget button { border-radius: 14px; }
window.sticky .widget-heading { font-weight: bold; font-size: 1.1em; }
`;

for (const [name, [bg, bar]] of Object.entries(COLORS)) {
    css += `window.sticky.${name} { background: ${bg}; color: #2b2b2b; }
window.sticky.${name} headerbar { background: ${bar}; }
window.sticky.dark.${name} { background: mix(#16171c, ${bg}, 0.15); color: #f5f5f5; }
window.sticky.dark.${name} headerbar { background: mix(#16171c, ${bar}, 0.23); }
window.sticky.${name}.collapsed { background: transparent; }
window.sticky.${name} .note-widget { background: ${bg}; }
window.sticky.dark.${name} .note-widget { background: mix(#16171c, ${bg}, 0.15); }
window.sticky .swatch.${name} { background: ${bg}; }
window.sticky.dark .swatch.${name} { background: mix(#16171c, ${bg}, 0.15); }
`;
}
export const CSS = css;
