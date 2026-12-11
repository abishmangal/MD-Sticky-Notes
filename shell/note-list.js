import St from 'gi://St';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

export class NoteList extends PopupMenu.PopupMenuSection {
    constructor() {
        super();
        this.actor = new St.ScrollView({
            child: this.box,
            style_class: 'sticky-note-list',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: false,
        });
        this.actor._delegate = this;
    }

    scrollTo(item) {
        const adjustment = this.actor.get_vadjustment();
        const {y1, y2} = item.get_allocation_box();
        const value = adjustment.get_value();
        const page = adjustment.get_page_size();
        if (y1 < value) adjustment.set_value(y1);
        else if (y2 > value + page) adjustment.set_value(y2 - page);
    }
}
