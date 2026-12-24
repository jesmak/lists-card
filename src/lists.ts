/**
 * Reading a list's items from its entity, and arranging them for the card.
 *
 * The items are a list of objects in an attribute, a list nested deeper inside it, an object keyed by id, or any of
 * those as JSON text in an attribute or in the state. Which of an item's keys the card reads is set per list. Arranged,
 * the items are in their buckets' order (over, going on today, to come, done), cut to the list's limit, and split into groups.
 * A to-do list's items and a calendar's events come from Home Assistant's own subscriptions instead, as their entities
 * hold neither.
 */
import type { HassEntity } from "./hass";
import { BUCKETS, GROUPINGS, TONES } from "./types";
import type {
    Arranged,
    Bucket,
    CalendarEvent,
    FieldMap,
    Group,
    Item,
    ListConfig,
    MergedCalendar,
    Placed,
    TodoItem,
    Tone,
    When,
} from "./types";

export const DAY_MS = 86_400_000;

/** Ceilings, so no list ever draws a thousand items: the most items a list shows, and the most days it reaches either way. */
export const MAX_ITEMS = 100;
export const MAX_DAYS = 365;

/** A bucket's tone when its list sets none. What is done is dimmed. */
export const DEFAULT_TONES: Record<Bucket, Tone> = { before: "plain", now: "plain", after: "plain", done: "dimmed" };

/** The value at a dotted path, such as `data.items` or `attributes.title`. A number steps into a list. */
export function dig(value: unknown, path: string | undefined): unknown {
    if (!path) {
        return value;
    }
    for (const part of path.split(".")) {
        if (value === null || typeof value !== "object") {
            return undefined;
        }
        value = (value as Record<string, unknown>)[part];
    }
    return value;
}

function parsed(value: unknown): unknown {
    if (typeof value !== "string") {
        return value;
    }
    try {
        return JSON.parse(value);
    } catch {
        return undefined;
    }
}

/**
 * A date as the card understands it: a day (`2026-03-01`, `1.3.2026`), a time with its date in a form JavaScript reads,
 * or a number of seconds or milliseconds since the epoch. A text without a four-digit year is not a date, as JavaScript
 * would make one up for it.
 */
export function parseWhen(value: unknown): When | undefined {
    if (typeof value === "number") {
        // Seconds until the year 5138, milliseconds from 1973 on.
        return Number.isFinite(value) ? { time: value < 1e11 ? value * 1000 : value, allDay: false } : undefined;
    }
    if (typeof value !== "string") {
        return undefined;
    }
    const text = value.trim();
    const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text) ?? /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(text);
    if (day) {
        const [year, month, date] = day[1].length === 4 ? [day[1], day[2], day[3]] : [day[3], day[2], day[1]];
        const time = Date.UTC(Number(year), Number(month) - 1, Number(date));
        // A day that doesn't exist, such as the 31st of February, rolls over into another.
        return new Date(time).getUTCDate() === Number(date) ? { time, allDay: true } : undefined;
    }
    const time = /\d{4}/.test(text) ? Date.parse(text) : NaN;
    return Number.isNaN(time) ? undefined : { time, allDay: false };
}

/** A text without its HTML: the tags gone, the entities read, each paragraph's end a space. */
export function plainText(value: string): string {
    if (!/[<&]/.test(value)) {
        return value.replace(/\s+/g, " ").trim();
    }
    const spaced = value.replace(/<\/(p|div|li|h\d|tr)>|<br\s*\/?>/gi, " $&");
    const text = new DOMParser().parseFromString(spaced, "text/html").body.textContent ?? "";
    return text.replace(/\s+/g, " ").trim();
}

function text(value: unknown): string | undefined {
    if (typeof value === "number" && Number.isFinite(value)) {
        return String(value);
    }
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** The link when it is an absolute http or https address. The items are outside data, and a `javascript:` link would run. */
function webLink(value: unknown): string | undefined {
    const link = text(value);
    if (!link) {
        return undefined;
    }
    try {
        return ["http:", "https:"].includes(new URL(link).protocol) ? link : undefined;
    } catch {
        return undefined;
    }
}

function readItem(raw: unknown, fields: FieldMap, fallbackId: string | undefined): Item | undefined {
    // A list of plain texts or numbers is a list of titles.
    const source = raw !== null && typeof raw === "object" ? (raw as Record<string, unknown>) : { [fields.title ?? "title"]: raw };
    const field = (name: keyof FieldMap) => dig(source, fields[name] ?? name);
    const title = text(field("title"));
    if (!title) {
        return undefined;
    }
    const item: Item = { key: "", title: plainText(title) };
    const body = text(field("text"));
    if (body) {
        item.text = plainText(body);
    }
    item.start = parseWhen(field("start"));
    item.end = parseWhen(field("end"));
    item.label = text(field("label"));
    item.icon = text(field("icon"));
    item.link = webLink(field("link"));
    item.group = text(field("group"));
    item.key = text(field("id")) ?? fallbackId ?? [item.title, item.start?.time ?? "", item.end?.time ?? ""].join("|");
    return item;
}

/**
 * The list's items in their source's order, or undefined when the entity or its items can't be read: no such entity or
 * attribute, text that isn't JSON, or something that is neither a list nor an object. Items without a title are left out.
 */
export function readItems(state: HassEntity | undefined, list: ListConfig): Item[] | undefined {
    if (!state) {
        return undefined;
    }
    const source = dig(parsed(list.attribute ? state.attributes[list.attribute] : state.state), list.path);
    if (source === null || typeof source !== "object") {
        return undefined;
    }
    const fields = list.fields ?? {};
    const items = Array.isArray(source)
        ? source.map((raw) => readItem(raw, fields, undefined))
        : Object.entries(source).map(([id, raw]) => readItem(raw, fields, id));
    // A key seen before gets a number after it, so two items alike, or two with the same id, stay two.
    const seen = new Map<string, number>();
    return items
        .filter((item): item is Item => item !== undefined)
        .map((item) => {
            const count = seen.get(item.key) ?? 0;
            seen.set(item.key, count + 1);
            return count === 0 ? item : { ...item, key: `${item.key} #${count + 1}` };
        });
}

/** A list of an entity in the to-do domain with no attribute given, whose items the card subscribes to. */
export function isTodoList(list: ListConfig): boolean {
    return list.entity.startsWith("todo.") && !list.attribute;
}

/** A to-do list's items: open ones dated by when they are due, done ones by when they were ticked. */
export function todoItems(items: TodoItem[]): Item[] {
    return items
        .filter((todo) => typeof todo.summary === "string" && todo.summary.trim())
        .map((todo) => {
            const done = todo.status === "completed";
            const item: Item = { key: todo.uid, uid: todo.uid, title: todo.summary.trim(), done };
            if (todo.description?.trim()) {
                item.text = todo.description.trim();
            }
            item.start = parseWhen(done ? todo.completed : todo.due);
            return item;
        });
}

/** A list of calendars with no attribute given, whose events the card subscribes to. */
export function isCalendarList(list: ListConfig): boolean {
    return list.entity.startsWith("calendar.") && !list.attribute;
}

/** A calendar list's calendars: its entity, and those merged into it. */
export function calendarEntities(list: ListConfig): string[] {
    return [...new Set([list.entity, ...(list.entities ?? []).map(mergedEntity)])];
}

const mergedEntity = (merged: string | MergedCalendar) => (typeof merged === "string" ? merged : merged.entity);

/** The colour of the line beside an entity's items: a merged calendar's own if it has one, else its list's. */
export function colorOf(list: ListConfig, entity: string): string | undefined {
    const merged = (list.entities ?? []).find((entry): entry is MergedCalendar => typeof entry === "object" && entry.entity === entity);
    return merged?.color || list.color || undefined;
}

/** Home Assistant's own colours, which the theme sets as `--<name>-color`. Any other value is taken as a CSS colour. */
const THEME_COLORS = new Set([
    "primary",
    "accent",
    "disabled",
    "red",
    "pink",
    "purple",
    "deep-purple",
    "indigo",
    "blue",
    "light-blue",
    "cyan",
    "teal",
    "green",
    "light-green",
    "lime",
    "yellow",
    "amber",
    "orange",
    "deep-orange",
    "brown",
    "light-grey",
    "grey",
    "dark-grey",
    "blue-grey",
    "black",
    "white",
]);

export function cssColor(color: string | undefined): string | undefined {
    if (!color) {
        return undefined;
    }
    return THEME_COLORS.has(color) ? `var(--${color}-color)` : color;
}

/**
 * The days a calendar list asks for when none are set: no limit either way, which a calendar, always asked for a time,
 * takes as a year back and a year ahead. The days and the list's limit are limits of their own, neither setting the other.
 */
const CALENDAR_BACK_DAYS = 365;
const CALENDAR_AHEAD_DAYS = 365;

/**
 * The time a calendar list's events are asked for: back as far as its `before` group reaches, and ahead as far as its
 * `after` group does, a year each way when unset. A day more is asked at each end, in UTC, so no time zone cuts a day off. Arranging the items leaves
 * out what is beyond the groups' reach.
 */
export function calendarWindow(list: ListConfig, now: number, timeZone?: string): { start: string; end: string } {
    const order = list.order?.length ? list.order : BUCKETS;
    const back = order.includes("before") ? Math.min(list.before?.days ?? CALENDAR_BACK_DAYS, MAX_DAYS) : 0;
    const ahead = order.includes("after") ? Math.min(list.after?.days ?? CALENDAR_AHEAD_DAYS, MAX_DAYS) : 0;
    const today = zoneDay(now, timeZone);
    const iso = (day: number) => new Date(day * DAY_MS).toISOString();
    return { start: iso(today - back - 1), end: iso(today + ahead + 2) };
}

/**
 * A calendar's events as items. A whole day's end is the day after it in the calendar, so it is moved back a day, or a
 * one-day event would be two days long. A repeating event's times share a uid, so each is told apart by which time it is.
 */
export function calendarItems(events: CalendarEvent[], entity: string): Item[] {
    return events
        .filter((event) => typeof event.summary === "string" && event.summary.trim())
        .map((event) => {
            const item: Item = {
                key: [entity, event.uid ?? event.summary, event.recurrence_id ?? event.start].join("|"),
                title: plainText(event.summary),
            };
            if (event.description?.trim()) {
                item.text = plainText(event.description);
            }
            if (event.location?.trim()) {
                item.label = event.location.trim();
            }
            item.start = parseWhen(event.start);
            const end = parseWhen(event.end);
            item.end = end?.allDay ? { time: end.time - DAY_MS, allDay: true } : end;
            if (item.start && item.end && item.end.time < item.start.time) {
                item.end = item.start;
            }
            return item;
        });
}

/**
 * The items a list shows of those placed, in their order: as many as its limit allows, never more than the ceiling. With
 * a limit for the past, that many of the items that are over at most, always the latest of them, and the rest of the
 * limit for the others, so a total of 5 with 2 past is 2 past and 3 to come. Without one, the limit takes them in order.
 */
function limited<T extends { item: Placed }>(placed: T[], list: ListConfig): T[] {
    // A list that shows what fits is given a number by the card, which measures it.
    const total = typeof list.limit === "number" && list.limit ? Math.min(list.limit, MAX_ITEMS) : MAX_ITEMS;
    if (list.past_limit == null) {
        return placed.slice(0, total);
    }
    const end = (entry: T) => (entry.item.end ?? entry.item.start)?.time ?? 0;
    const past = placed
        .filter((entry) => entry.item.bucket === "before")
        .sort((a, b) => end(b) - end(a))
        .slice(0, Math.min(list.past_limit, total));
    const others = placed.filter((entry) => entry.item.bucket !== "before").slice(0, total - past.length);
    const kept = new Set([...past, ...others]);
    return placed.filter((entry) => kept.has(entry));
}

/**
 * How many items each list that shows what fits has: one, when it has any, and then one more for each list in turn for
 * as long as they all fit the room. `tall` is a list's height with that many items, and `refused` says which counts have
 * been seen not to fit, whatever the heights promised.
 */
export function fitCounts(
    totals: number[],
    room: number,
    tall: (list: number, count: number) => number,
    refused: (counts: number[]) => boolean = () => false,
): number[] {
    const counts = totals.map((total) => Math.min(1, total));
    const height = (of: number[]) => of.reduce((sum, count, list) => sum + tall(list, count), 0);
    for (let grew = true; grew;) {
        grew = false;
        totals.forEach((total, list) => {
            const next = counts.map((count, index) => (index === list ? count + 1 : count));
            if (counts[list] < total && height(next) <= room && !refused(next)) {
                counts[list] += 1;
                grew = true;
            }
        });
    }
    return counts;
}

const dateFormats = new Map<string, Intl.DateTimeFormat>();

/** A date formatter for a language and options, made once and kept, as making one costs far more than using it. */
export function dateFormat(language: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
    const key = `${language} ${JSON.stringify(options)}`;
    let format = dateFormats.get(key);
    if (!format) {
        format = new Intl.DateTimeFormat(language, options);
        dateFormats.set(key, format);
    }
    return format;
}

const relativeFormats = new Map<string, Intl.RelativeTimeFormat>();

/** A relative time formatter for a language, such as "tomorrow", made once and kept. */
export function relativeFormat(language: string): Intl.RelativeTimeFormat {
    let format = relativeFormats.get(language);
    if (!format) {
        format = new Intl.RelativeTimeFormat(language, { numeric: "auto", style: "short" });
        relativeFormats.set(language, format);
    }
    return format;
}

/** A time's day in a time zone, the browser's when none is given, as days since the epoch. */
export function zoneDay(time: number, timeZone?: string): number {
    const parts = dateFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(time);
    const part = (type: string) => Number(parts.find((p) => p.type === type)?.value);
    return Date.UTC(part("year"), part("month") - 1, part("day")) / DAY_MS;
}

export const dayOf = (when: When, timeZone?: string) => (when.allDay ? Math.round(when.time / DAY_MS) : zoneDay(when.time, timeZone));

/** The first and last day of an item, or undefined for one with no date. */
function span(item: Item, timeZone?: string): [number, number] | undefined {
    const start = item.start ?? item.end;
    const end = item.end ?? item.start;
    return start && end ? [dayOf(start, timeZone), dayOf(end, timeZone)] : undefined;
}

/**
 * Over when its last day is before today, to come when its first is after, otherwise going on. An item with no date is
 * going on. A done item is done, whatever its dates.
 */
export function bucketOf(item: Item, today: number, timeZone?: string): Bucket {
    if (item.done) {
        return "done";
    }
    const days = span(item, timeZone);
    if (!days) {
        return "now";
    }
    return days[1] < today ? "before" : days[0] > today ? "after" : "now";
}

/**
 * A time group's heading: its own name, none for a name of only spaces or an empty one in YAML, and the card's own when
 * it has none. A space is how the editor leaves a group without one, as clearing the field brings the default back.
 */
export function timeGroupName(own: string | undefined, fallback: string | undefined): string | undefined {
    if (typeof own !== "string") {
        return fallback;
    }
    return own.trim() ? own : undefined;
}

export function validList(list: unknown): list is ListConfig {
    const config = list as ListConfig | null;
    const bucket = (value: unknown) => {
        const b = value as { name?: unknown; tone?: Tone; days?: unknown; farthest_first?: unknown } | null | undefined;
        return (
            b == null ||
            (typeof b === "object" &&
                textOrUnset(b.name) &&
                (b.tone == null || TONES.includes(b.tone)) &&
                (b.days == null || count(b.days)) &&
                (b.farthest_first == null || typeof b.farthest_first === "boolean"))
        );
    };
    const count = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value >= 0;
    const textOrUnset = (value: unknown) => value == null || typeof value === "string";
    return (
        config !== null &&
        typeof config === "object" &&
        typeof config.entity === "string" &&
        config.entity !== "" &&
        // More entities are merged only into a calendar's list.
        textOrUnset(config.color) &&
        (config.entities == null ||
            (Array.isArray(config.entities) &&
                config.entities.every((entry) => {
                    const entity = typeof entry === "object" && entry !== null ? entry.entity : entry;
                    const color = typeof entry === "object" && entry !== null ? entry.color : undefined;
                    return typeof entity === "string" && entity.startsWith("calendar.") && textOrUnset(color);
                }) &&
                config.entity.startsWith("calendar.") &&
                !config.attribute)) &&
        textOrUnset(config.attribute) &&
        textOrUnset(config.path) &&
        textOrUnset(config.name) &&
        textOrUnset(config.empty) &&
        (config.fields == null || (typeof config.fields === "object" && Object.values(config.fields).every(textOrUnset))) &&
        (config.group == null || GROUPINGS.includes(config.group)) &&
        // 0 is 1.0's way of saying all.
        (config.limit == null || config.limit === "fit" || (count(config.limit) && config.limit <= MAX_ITEMS)) &&
        (config.past_limit == null || count(config.past_limit)) &&
        (config.hide_more == null || typeof config.hide_more === "boolean") &&
        (config.order == null || (Array.isArray(config.order) && config.order.every((b) => BUCKETS.includes(b)))) &&
        bucket(config.before) &&
        bucket(config.now) &&
        bucket(config.after) &&
        bucket(config.done)
    );
}

/**
 * The items as the list shows them. They come in the buckets' order, those nearest today first within a bucket: the
 * latest of what is over, the soonest of what is to come. A bucket can ask for the furthest first instead. Items beyond a bucket's reach, or in a bucket left out of the
 * order, are dropped, and what the limit cuts off is counted. `names` are the buckets' headings when the list sets
 * none. On a card with several lists (`whole`) a list is one group, as the card's headings are then the lists.
 */
export function arrange(
    items: Item[],
    list: ListConfig,
    now: number,
    names: Record<Bucket, string>,
    {
        timeZone,
        whole = false,
        monthName = (year, month) => `${month + 1}/${year}`,
    }: { timeZone?: string; whole?: boolean; monthName?: (year: number, month: number) => string } = {},
): Arranged {
    const grouping = whole ? "none" : (list.group ?? "time");
    const today = zoneDay(now, timeZone);
    const order = list.order?.length ? list.order : BUCKETS;
    const placed: Array<{ item: Placed; index: number; near: number; undated: boolean; first: number; time: number }> = [];
    items.forEach((item, index) => {
        const bucket = bucketOf(item, today, timeZone);
        const days = span(item, timeZone);
        // Done items are dated by when they were ticked, so they are counted back from today as what is over is.
        const past = bucket === "before" || bucket === "done";
        const away = !days || bucket === "now" ? 0 : past ? today - days[1] : days[0] - today;
        const reach = list[bucket]?.days;
        if (!order.includes(bucket) || (reach != null && away > reach)) {
            return;
        }
        // Within a bucket: what is over or done by its end, the latest first, the rest by their start, the soonest first. A bucket
        // may turn that round. Items with no date come after the dated ones either way, in the source's order.
        const nearest = past && days ? -(item.end ?? item.start)!.time : ((item.start ?? item.end)?.time ?? 0);
        const near = list[bucket]?.farthest_first ? -nearest : nearest;
        const tone = list[bucket]?.tone ?? DEFAULT_TONES[bucket];
        const time = (item.start ?? item.end)?.time ?? 0;
        placed.push({ item: { ...item, bucket, tone }, index, near: days ? near : 0, undated: !days, first: days ? days[0] : 0, time });
    });
    // By month, the items are in the order of their days, as a calendar reads, past months first.
    placed.sort(
        grouping === "month"
            ? (a, b) => Number(a.undated) - Number(b.undated) || a.first - b.first || a.time - b.time || a.index - b.index
            : (a, b) =>
                  order.indexOf(a.item.bucket) - order.indexOf(b.item.bucket) ||
                  Number(a.undated) - Number(b.undated) ||
                  a.near - b.near ||
                  a.index - b.index,
    );
    const monthOf = new Map(placed.map(({ item, undated, first }) => [item, undated ? undefined : new Date(first * DAY_MS)]));
    const shown = limited(placed, list).map(({ item }) => item);

    const groups: Group[] = [];
    if (grouping === "none") {
        groups.push({ key: "all", tone: "plain", items: shown });
    } else {
        for (const item of shown) {
            const month = monthOf.get(item);
            const key =
                grouping === "time" ? item.bucket : grouping === "month" ? (month?.toISOString().slice(0, 7) ?? "") : (item.group ?? "");
            let group = groups.find((g) => g.key === key);
            if (!group) {
                const name =
                    grouping === "time"
                        ? timeGroupName(list[item.bucket]?.name, names[item.bucket])
                        : grouping === "month"
                          ? month && monthName(month.getUTCFullYear(), month.getUTCMonth())
                          : item.group;
                const untitled = grouping === "time" && name === undefined && typeof list[item.bucket]?.name === "string";
                group = { key, name, ...(untitled ? { untitled } : {}), tone: grouping === "time" ? item.tone : "plain", items: [] };
                groups.push(group);
            }
            group.items.push(item);
        }
    }
    return { groups: groups.filter((group) => group.items.length > 0), hidden: placed.length - shown.length };
}
