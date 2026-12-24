import type { LovelaceCardConfig } from "./hass";
import type { SizeConfig } from "./list-size";

export type Layout = "rows" | "timeline" | "line";
export const LAYOUTS: Layout[] = ["rows", "timeline", "line"];

/** The layout of the whole card, which a tap on the line opens. */
export type PopupLayout = Exclude<Layout, "line">;
export const POPUP_LAYOUTS: PopupLayout[] = ["rows", "timeline"];

/** An item's text: whole, cut to two lines, or folded away. In the last two a tap opens the item. */
export type TextMode = "full" | "clamp" | "fold";
export const TEXT_MODES: TextMode[] = ["full", "clamp", "fold"];

export type Headings = "plain" | "fold";
export const HEADINGS: Headings[] = ["plain", "fold"];

/** How a named group is set off: as a panel, or by its heading alone. */
export type GroupLook = "auto" | "panel" | "plain";
export const GROUP_LOOKS: GroupLook[] = ["auto", "panel", "plain"];

/** What a card may change on its to-do lists. */
export type Editing = "full" | "tick" | "none";
export const EDITING: Editing[] = ["full", "tick", "none"];

/** What a list's groups are made from: its items' dates, one of their keys, or nothing. */
export type Grouping = "time" | "key" | "month" | "none";
export const GROUPINGS: Grouping[] = ["time", "key", "month", "none"];

/** Where an item's dates put it: over, going on today, or still to come. A ticked to-do item is done, whatever its dates. */
export type Bucket = "before" | "now" | "after" | "done";
export const BUCKETS: Bucket[] = ["before", "now", "after", "done"];

export type Tone = "plain" | "warning" | "highlight" | "dimmed";
export const TONES: Tone[] = ["plain", "warning", "highlight", "dimmed"];

export interface BucketConfig {
    /** The bucket's heading, in place of the card's own. */
    name?: string;
    tone?: Tone;
    /** How many days back (before) or ahead (after) the bucket reaches. Items further away are left out. */
    days?: number;
    /** The items furthest from today first, where the nearest usually are: the most overdue task rather than the latest. */
    farthest_first?: boolean;
}

/** The card's fields, each the key of an item that holds it. A key may be a path, such as `attributes.title`. */
export interface FieldMap {
    id?: string;
    title?: string;
    text?: string;
    start?: string;
    end?: string;
    label?: string;
    icon?: string;
    link?: string;
    group?: string;
}
export const FIELDS: Array<keyof FieldMap> = ["title", "text", "start", "end", "label", "icon", "link", "group", "id"];

/** A calendar merged into another's list, with the colour of the line beside its events. */
export interface MergedCalendar {
    entity: string;
    color?: string;
}

/** One list of the card: where its items are, which of their keys the card reads, and how they are grouped. */
export interface ListConfig {
    entity: string;
    /** More calendars whose events are merged into a calendar's list, such as the public holidays, each with a colour of its own if set. */
    entities?: Array<string | MergedCalendar>;
    /** The colour of the line beside the list's items: a colour of Home Assistant's own, such as `red`, or any CSS colour. */
    color?: string;
    /** The attribute that holds the items. Without one they are read from the state, as JSON. */
    attribute?: string;
    /** A path to the items inside the attribute, such as `data.items`, when they aren't at its top. */
    path?: string;
    /** The list's heading on a card with several lists, in place of the entity's name. */
    name?: string;
    fields?: FieldMap;
    group?: Grouping;
    /**
     * The most items shown, or `fit` for as many as fit without scrolling. The card says how many were left out, unless
     * `hide_more` is set.
     */
    limit?: number | "fit";
    /** No row saying how many the limit left out, so the list is only its first items. */
    hide_more?: boolean;
    /** The most items that are over shown, the latest of them, within the limit. 0 shows none. Unset, the limit alone decides. */
    past_limit?: number;
    before?: BucketConfig;
    now?: BucketConfig;
    after?: BucketConfig;
    done?: BucketConfig;
    /** The buckets in the order they are shown. One left out is not shown at all. */
    order?: Bucket[];
    /** What the card says when the list has no items, in place of its own text. */
    empty?: string;
}

export interface ListsCardConfig extends LovelaceCardConfig, SizeConfig {
    lists: ListConfig[];
    title?: string;
    /** An icon before the title. */
    icon?: string;
    layout?: Layout;
    /** The line's own: the layout of the card it opens. */
    popup_layout?: PopupLayout;
    /** The line's own: `false` leaves the item's title out, and its text has both lines. */
    show_item_title?: boolean;
    text?: TextMode;
    headings?: Headings;
    group_look?: GroupLook;
    /** No scrollbar on lists that scroll, only their fading edges. */
    hide_scrollbar?: boolean;
    /** What the card may change on a to-do list: everything, only whether an item is ticked, or nothing. */
    editing?: Editing;
}

/** A date of an item: an instant, or a whole day held as that day's midnight in UTC. */
export interface When {
    time: number;
    allDay: boolean;
}

/** One item of a list, as the card reads it. */
export interface Item {
    /** Unique within its list: the item's id, else its title and dates, with a number after it when another item has the same. */
    key: string;
    title: string;
    text?: string;
    start?: When;
    end?: When;
    label?: string;
    /** An icon's name with its set, such as `mdi:home`, or any other short text, such as an emoji. */
    icon?: string;
    link?: string;
    group?: string;
    /** A to-do item's own id, which ticking it names, and whether it is done. Other items have neither. */
    uid?: string;
    done?: boolean;
    /** The colour of the line beside the item, from its list or the calendar it came from. */
    color?: string;
}

/** An item of a to-do list, as Home Assistant's `todo/item/subscribe` gives it. */
export interface TodoItem {
    uid: string;
    summary: string;
    status: "needs_action" | "completed" | null;
    description?: string | null;
    /** A day, or a time with its date. */
    due?: string | null;
    /** When the item was ticked, where the list keeps it. */
    completed?: string | null;
}

/** An event of a calendar, as Home Assistant's `calendar/event/subscribe` gives it. */
export interface CalendarEvent {
    summary: string;
    /** A day, or a time with its date. A whole day's end is the day after it. */
    start: string;
    end: string;
    description?: string | null;
    location?: string | null;
    uid?: string | null;
    /** Which of a repeating event's times this is. The times share the uid. */
    recurrence_id?: string | null;
    all_day?: boolean;
}

/** An item with the bucket its dates put it in, and that bucket's tone. */
export interface Placed extends Item {
    bucket: Bucket;
    tone: Tone;
}

export interface Group {
    key: string;
    /** The group's heading. A group without one has none. */
    name?: string;
    /** A time group named with only spaces: on its panel as the others are, with no heading and no room for one. */
    untitled?: boolean;
    tone: Tone;
    items: Placed[];
}

/** A list as it is shown: its groups in order, and how many items its limit left out. */
export interface Arranged {
    groups: Group[];
    hidden: number;
}
