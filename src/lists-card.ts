/**
 * lists-card: any list an entity holds, such as tasks, events or notices. Each list says where its items are and which
 * of their keys the card reads. One list is grouped by its items' dates (over, going on, to come), by one of their keys,
 * or not at all. Several lists are a group each. The card follows its content on whole rows, its lists scrolling past
 * `list_rows`. Held to a height, the header stays and the lists scroll under it. The line layout is one row with the
 * first item alone, which opens the whole card in a dialog over it.
 *
 * The card shows what its sources give and remembers nothing itself. What it changes are to-do lists: an item ticked,
 * added, edited, moved or deleted.
 */
import { LitElement, css, html, nothing } from "lit";
import type { CSSResultGroup, PropertyValues, TemplateResult } from "lit";
import { property, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";

import { CARD_VERSION } from "./const";
import "./editor";
import { ScrollFade, fadeStyles } from "./fade";
import type { HassEntity, HomeAssistant } from "./hass";
import {
    DAY_MS,
    arrange,
    calendarEntities,
    calendarItems,
    calendarWindow,
    colorOf,
    cssColor,
    dateFormat,
    dayOf,
    fitCounts,
    isCalendarList,
    isTodoList,
    readItems,
    relativeFormat,
    todoItems,
    validList,
    zoneDay,
} from "./lists";
import { browserLanguage, translate } from "./localize/localize";
import {
    idsInfo,
    lookDialog,
    lookHeader,
    lookLine,
    lookMessage,
    lookScroll,
    markBar,
    nothingToShow,
    placeDialog,
    problem,
    revealIn,
} from "./look";
import {
    cardSize,
    filledHeights,
    gridRows,
    heightStyle,
    listHeight,
    removedOptions,
    rowsHeight,
    validHeight,
    validListRows,
    validRows,
    wholeRows,
} from "./list-size";
import { draftOf, hasFeature, moveTarget, saveData } from "./todo";
import type { Draft, TodoFeature } from "./todo";
import { BUCKETS, EDITING, GROUP_LOOKS, HEADINGS, LAYOUTS, POPUP_LAYOUTS, TEXT_MODES } from "./types";
import type {
    Arranged,
    Bucket,
    CalendarEvent,
    Group,
    Headings,
    Item,
    Layout,
    ListConfig,
    ListsCardConfig,
    Placed,
    TextMode,
    TodoItem,
    When,
} from "./types";

interface CardRegistration {
    type: string;
    name: string;
    description: string;
    documentationURL?: string;
    preview?: boolean;
}

/** A list as the card shows it: its heading, and its items arranged, or none while its entity has no list to read. */
interface Shown {
    config: ListConfig;
    name: string;
    arranged?: Arranged;
    /** The calendars of a calendar list that couldn't be read. */
    unread?: string[];
    /** The list with no limit, which the count beside the title is from. */
    whole?: Arranged;
    /** A to-do list whose items haven't come yet. */
    loading?: boolean;
    /** The keys of the items the limit leaves out, which are drawn folded away so they slide open. */
    extra: Set<string>;
    /** The list as its limit cuts it, which the count beside the title is from when nothing is said of the rest. */
    cut?: Arranged;
    /** With `limit: fit`, the keys of the items a limit of that many would show. */
    within?: (limit: number) => string[];
    /** The item the line shows: the list's first in the order of its time groups, ticked ones aside. */
    first?: Placed;
}

/** A ticked to-do item, by its list's entity and its uid: as it was, which keeps its place and its date, and whether it is shown done. */
interface Ticking {
    held: TodoItem;
    to: boolean;
}

/** The keys of the card's subscriptions: a to-do list's by its entity, a calendar's by its entity and window. */
const TODO_PREFIX = "todo ";
const todoKey = (entity: string) => `${TODO_PREFIX}${entity}`;
const calendarKey = (entity: string, start: string, end: string) => `calendar ${entity} ${start} ${end}`;

/** How long a ticked item stays in its place, so a tick by mistake can be undone where it was made. */
const TICK_HOLD_MS = 1000;

/** Makes a text field as tall as its text, never less than its rows, so the editor shows the whole text. */
function grow(field: HTMLTextAreaElement): void {
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight + field.offsetHeight - field.clientHeight}px`;
}

/** An item being written, and whether the last try to save it failed. */
interface Editing extends Draft {
    failed?: boolean;
}

/**
 * The least rows a card can be held to. Three rows are 184 px, which hold the padding and border (34 px), the header
 * and the room under it (44) and a panel's heading with one item whose text is cut to two lines (102). Without a
 * header the same rows hold a timeline's item with its label too. An item with more scrolls.
 */
const MIN_ROWS = 3;

/** The options that are the line's own, or its place's on the dashboard, and not those of the whole card it opens. */
const LINE_OPTIONS = ["layout", "popup_layout", "show_item_title", "rows", "height", "grid_options", "layout_options", "visibility"];

/** Under this width the card's padding is 12 px. */
const NARROW_PX = 400;

const px = (value: string) => parseFloat(value) || 0;

/** How much taller a part gets once its folds have slid open or shut: nothing while none is sliding. */
function slideLeft(part: HTMLElement): number {
    return [...part.querySelectorAll<HTMLElement>(".fold")]
        .filter((fold) => !fold.parentElement?.closest(".fold:not(.open)"))
        .reduce((sum, fold) => {
            const full = fold.classList.contains("open") ? (fold.firstElementChild?.scrollHeight ?? 0) : 0;
            return sum + full - fold.getBoundingClientRect().height;
        }, 0);
}

/** An icon's name with its set, such as `mdi:home`. Anything else in an icon field is shown as text, such as an emoji. */
const ICON_NAME = /^[a-z0-9-]+:[a-z0-9-]+$/i;

export class ListsCard extends LitElement {
    @property({ attribute: false }) public hass?: HomeAssistant;
    /** "grid" in a sections view, where the card's rows are set in its layout tab. */
    @property({ attribute: false }) public layout?: string;
    @state() private config?: ListsCardConfig;
    /** The items opened by a tap, and the groups folded shut, by their keys. */
    @state() private opened = new Set<string>();
    @state() private shut = new Set<string>();
    /** The items whose text, cut to two lines, has more to show. */
    @state() private cut = new Set<string>();
    /** While a fold slides, the card's height follows it and the scrollbar's thumb is hidden. */
    @state() private sliding = false;
    /** Whether the card is under NARROW_PX wide, as measured. */
    @state() private narrow = false;
    /** The to-do lists' items as they last came, those whose subscription failed, and the items just ticked. */
    @state() private todos = new Map<string, TodoItem[]>();
    /** The calendars' events as they last came, by their subscriptions' keys. */
    @state() private events = new Map<string, CalendarEvent[]>();
    @state() private failed = new Set<string>();
    @state() private ticking = new Map<string, Ticking>();
    /** The item open in the editor, a new one without a uid, and the to-do lists asking whether to delete what is done. */
    @state() private editing?: Editing;
    @state() private asking = new Set<string>();
    /** The groups, by their keys on the card, whose items beyond the limit have been opened. */
    @state() private expanded = new Set<string>();
    /** How many items each list with `limit: fit` shows, by its place on the card, once measured. */
    @state() private fits = new Map<number, number>();
    /** The counts seen not to fit, and the room, width and items they were seen with. */
    private refused = new Set<string>();
    private refusedFor = "";
    private focusEditor = false;

    private subscriptions = new Map<string, Promise<() => Promise<void>>>();
    /** The entities whose subscription was refused, by its key, each as it was then, so it is asked again once it changes. */
    private turnedDown = new Map<string, HassEntity | undefined>();
    private tickTimers = new Map<string, number>();

    private lists: Shown[] = [];
    private resizes?: ResizeObserver;
    /** Follows the size of the dialog the line has open, and the whole card in it. */
    private dialogResizes?: ResizeObserver;
    private inner?: ListsCard;
    private frame?: number;
    private slideTimer?: number;
    private dayTimer?: number;

    constructor() {
        super();
        // Fades the edges of the lists where they scroll.
        new ScrollFade(
            this,
            () => this.renderRoot.querySelectorAll<HTMLElement>(".list"),
            () => this.config?.hide_scrollbar === true,
        );
    }

    public static getConfigElement(): HTMLElement {
        return document.createElement("lists-card-editor");
    }

    /** The first entity with a list of objects in an attribute, with the key that looks most like a title, else the first to-do list. */
    public static getStubConfig(hass?: HomeAssistant): Record<string, unknown> {
        for (const entity of Object.values(hass?.states ?? {})) {
            for (const [attribute, value] of Object.entries(entity?.attributes ?? {})) {
                const first = Array.isArray(value) ? value[0] : undefined;
                if (!entity || first === null || typeof first !== "object") {
                    continue;
                }
                const title = ["title", "name", "summary"].find((key) => typeof first[key] === "string");
                if (title) {
                    const list: ListConfig = { entity: entity.entity_id, attribute };
                    return { lists: [title === "title" ? list : { ...list, fields: { title } }] };
                }
            }
        }
        const todo = Object.keys(hass?.states ?? {}).find((entity) => entity.startsWith("todo."));
        return { lists: todo ? [{ entity: todo }] : [] };
    }

    public setConfig(config: ListsCardConfig): void {
        const invalid = (key: string) => new Error(translate(browserLanguage(), `common.${key}`));
        if (!config || !Array.isArray(config.lists) || !config.lists.every(validList)) {
            throw invalid("invalid_configuration");
        }
        if (config.layout != null && !LAYOUTS.includes(config.layout)) {
            throw invalid("invalid_layout");
        }
        if (config.popup_layout != null && !POPUP_LAYOUTS.includes(config.popup_layout)) {
            throw invalid("invalid_popup_layout");
        }
        if (config.text != null && !TEXT_MODES.includes(config.text)) {
            throw invalid("invalid_text");
        }
        if (config.headings != null && !HEADINGS.includes(config.headings)) {
            throw invalid("invalid_headings");
        }
        if (config.group_look != null && !GROUP_LOOKS.includes(config.group_look)) {
            throw invalid("invalid_group_look");
        }
        const removed = removedOptions(config);
        if (removed.length > 0) {
            throw new Error(translate(browserLanguage(), "common.removed_options").replace("{options}", removed.join(", ")));
        }
        // A line is one row whatever these say.
        const line = config.layout === "line";
        if (!line && !validRows(config, MIN_ROWS)) {
            throw new Error(translate(browserLanguage(), "common.invalid_rows").replace("{min}", String(MIN_ROWS)));
        }
        if (!line && !validHeight(config, MIN_ROWS)) {
            throw new Error(translate(browserLanguage(), "common.invalid_height").replace("{min}", String(rowsHeight(MIN_ROWS))));
        }
        if (!validListRows(config)) {
            throw invalid("invalid_list_rows");
        }
        if (config.editing != null && !EDITING.includes(config.editing)) {
            throw invalid("invalid_editing");
        }
        // A quoted "false" would otherwise count as set, and a number as a title or an icon would fail later.
        const typed = (value: unknown, type: string) => value == null || typeof value === type;
        if (
            !typed(config.title, "string") ||
            !typed(config.icon, "string") ||
            !typed(config.hide_scrollbar, "boolean") ||
            !typed(config.show_item_title, "boolean")
        ) {
            throw invalid("invalid_configuration");
        }
        // What was measured and opened belongs to the lists as they were.
        this.fits = new Map();
        this.refused.clear();
        this.refusedFor = "";
        this.expanded = new Set();
        this.config = config;
    }

    public getCardSize(): number {
        return this.isLine() ? 2 : cardSize(this.config ?? {}, this.hasHeader() ? 1 : 0);
    }

    /** With no rows or height of its own the card follows its content, which the layout tab calls automatic. */
    public getGridOptions(): Record<string, unknown> {
        if (this.isLine()) {
            return { columns: 12, min_columns: 6, max_columns: 12, rows: 1, min_rows: 1, max_rows: 1 };
        }
        const rows = gridRows(this.config ?? {});
        return { columns: 12, min_columns: 6, max_columns: 12, min_rows: MIN_ROWS, ...(rows === undefined ? {} : { rows }) };
    }

    private hasHeader(): boolean {
        return Boolean(this.config?.title || this.config?.icon || this.addTarget() || this.inDialog());
    }

    /** The list the header's + adds to: the card's only list, when it is a to-do list that takes new items. */
    private addTarget(): ListConfig | undefined {
        const lists = this.config?.lists ?? [];
        return lists.length === 1 && isTodoList(lists[0]) && this.can(lists[0], "create") ? lists[0] : undefined;
    }

    private heightStyle(): string {
        return heightStyle(this.config ?? {}, this.layout);
    }

    private layoutMode(): Layout {
        return this.config?.layout ?? "rows";
    }

    private isLine(): boolean {
        return this.layoutMode() === "line";
    }

    /** Whether this is the whole card a line has opened. */
    private inDialog(): boolean {
        return this.hasAttribute("in-dialog");
    }

    private textMode(): TextMode {
        return this.config?.text ?? "clamp";
    }

    private headings(): Headings {
        return this.config?.headings ?? "plain";
    }

    public connectedCallback(): void {
        super.connectedCallback();
        this.resizes = new ResizeObserver(() => this.measureSoon());
        this.watchDay();
        if (this.hasUpdated) {
            this.requestUpdate();
        }
    }

    public disconnectedCallback(): void {
        super.disconnectedCallback();
        window.clearTimeout(this.slideTimer);
        window.clearInterval(this.dayTimer);
        this.sliding = false;
        this.resizes?.disconnect();
        cancelAnimationFrame(this.frame ?? 0);
        this.watchSources();
        this.tickTimers.forEach((timer) => window.clearTimeout(timer));
        this.tickTimers.clear();
        this.ticking = new Map();
        this.editing = undefined;
        this.asking = new Set();
        this.stopFollowing();
        // Off the page a dialog keeps its open attribute, and would come back open but no longer placed over the line.
        this.renderRoot.querySelector<HTMLDialogElement>("dialog[open]")?.close();
    }

    /**
     * The subscriptions the card's lists need: each to-do list's items, and each calendar's events over its list's
     * window, which moves with the day. Each is keyed by what it asks, so a changed window is a new subscription.
     */
    private wantedSources(): Map<string, Record<string, unknown>> {
        const wanted = new Map<string, Record<string, unknown>>();
        for (const list of this.config?.lists ?? []) {
            if (isTodoList(list)) {
                wanted.set(todoKey(list.entity), { type: "todo/item/subscribe", entity_id: list.entity });
            } else if (isCalendarList(list)) {
                const { start, end } = calendarWindow(list, Date.now(), this.timeZone());
                for (const entity of calendarEntities(list)) {
                    wanted.set(calendarKey(entity, start, end), { type: "calendar/event/subscribe", entity_id: entity, start, end });
                }
            }
        }
        return wanted;
    }

    /**
     * Subscribes to what the card's lists need while it is on the page, and lets go of what they no longer do. Home
     * Assistant sends a to-do list's items and a calendar's events whole, at once and on every change.
     */
    private watchSources(): void {
        const connection = this.isConnected ? this.hass?.connection : undefined;
        const wanted = connection ? this.wantedSources() : new Map<string, Record<string, unknown>>();
        for (const [key, subscription] of this.subscriptions) {
            if (!wanted.has(key)) {
                this.subscriptions.delete(key);
                subscription.then((unsubscribe) => unsubscribe()).catch(() => undefined);
                this.todos.delete(key.slice(TODO_PREFIX.length));
                this.events.delete(key);
                this.failed.delete(key);
                this.turnedDown.delete(key);
            }
        }
        for (const [key, message] of wanted) {
            const entity = message.entity_id as string;
            const changed = this.turnedDown.has(key) && this.turnedDown.get(key) !== this.hass?.states[entity];
            if (this.subscriptions.has(key) && !changed) {
                continue;
            }
            this.turnedDown.delete(key);
            const subscription = connection!.subscribeMessage<{ items?: TodoItem[]; events?: CalendarEvent[] | null }>((answer) => {
                // Home Assistant sends null for a calendar whose events it couldn't fetch. Those it gave before stay.
                const unread = message.type !== "todo/item/subscribe" && !Array.isArray(answer?.events);
                if (unread !== this.failed.has(key)) {
                    const failed = new Set(this.failed);
                    this.failed = unread ? failed.add(key) : (failed.delete(key), failed);
                }
                if (message.type === "todo/item/subscribe") {
                    this.todos = new Map(this.todos).set(entity, Array.isArray(answer?.items) ? answer.items : []);
                } else if (!unread) {
                    this.events = new Map(this.events).set(key, answer.events!);
                }
            }, message);
            // No such entity, or not a to-do list or a calendar after all.
            subscription.catch(() => {
                if (this.subscriptions.get(key) === subscription) {
                    this.failed = new Set(this.failed).add(key);
                    this.turnedDown.set(key, this.hass?.states[entity]);
                }
            });
            this.subscriptions.set(key, subscription);
        }
    }

    /** When the next event on a line ends, which changes what the line shows. */
    private nextEnd = Infinity;

    /**
     * The items change buckets when the day does, and a line moves on when an event ends, with no change in any entity, so
     * the card is drawn again then.
     */
    private watchDay(): void {
        window.clearInterval(this.dayTimer);
        let day = zoneDay(Date.now(), this.timeZone());
        // Asked once a minute, which holds in every time zone and over a clock change, where a timer set for midnight doesn't.
        this.dayTimer = window.setInterval(() => {
            const now = zoneDay(Date.now(), this.timeZone());
            if (now !== day || Date.now() >= this.nextEnd) {
                day = now;
                this.requestUpdate();
            }
        }, 60_000);
    }

    protected shouldUpdate(changed: PropertyValues): boolean {
        if (!this.config || !changed.has("hass") || changed.size > 1) {
            return true;
        }
        const previous = changed.get("hass") as HomeAssistant | undefined;
        if (!previous || !this.hass) {
            return true;
        }
        if ((previous.locale?.language ?? previous.language) !== (this.hass.locale?.language ?? this.hass.language)) {
            return true;
        }
        const entities = this.config.lists.flatMap((list) => (isCalendarList(list) ? calendarEntities(list) : [list.entity]));
        return entities.some((entity) => previous.states[entity] !== this.hass?.states[entity]);
    }

    protected willUpdate(): void {
        if (!this.hass || !this.config) {
            return;
        }
        this.watchSources();
        const names = Object.fromEntries(BUCKETS.map((bucket) => [bucket, this.text(`common.bucket_${bucket}`)])) as Record<Bucket, string>;
        const whole = this.config.lists.length > 1;
        this.lists = this.config.lists.map((config, index) => {
            const entity = this.hass?.states[config.entity];
            const name =
                config.name ||
                (entity && this.hass?.formatEntityName?.(entity, [{ type: "device" }, { type: "entity" }])) ||
                (entity?.attributes.friendly_name as string | undefined) ||
                config.entity;
            const { items, loading, unread }: { items?: Item[]; loading: boolean; unread?: string[] } = isTodoList(config)
                ? {
                      items: this.todoItems(config.entity),
                      loading: !this.todos.has(config.entity) && !this.failed.has(todoKey(config.entity)),
                  }
                : isCalendarList(config)
                  ? this.calendarItems(config)
                  : { items: readItems(entity, config), loading: false };
            const colored =
                items && !isCalendarList(config) && config.color ? items.map((item) => ({ ...item, color: config.color })) : items;
            const arrangeBy = (list: ListConfig) =>
                colored && arrange(colored, list, Date.now(), names, { timeZone: this.timeZone(), whole, monthName: this.monthName });
            const fit = config.limit === "fit";
            // Until it is measured, a list that shows what fits has all its items, and the card keeps it out of sight.
            const limited = arrangeBy(fit ? { ...config, limit: this.fits.get(index) } : config);
            const cut = limited?.hidden ?? 0;
            // What the limit leaves out is drawn too, folded away, unless the list never shows it. A list that shows
            // what fits always draws it, as its height is what the next measuring goes by.
            const folded = cut > 0 && (!config.hide_more || fit);
            const unlimited = cut > 0 ? arrangeBy({ ...config, limit: 0, past_limit: undefined }) : limited;
            const arranged = folded ? unlimited : limited;
            const within = new Set(limited?.groups.flatMap((group) => group.items.map((item) => item.key)));
            const extra = new Set(
                folded ? arranged?.groups.flatMap((group) => group.items.map((item) => item.key)).filter((key) => !within.has(key)) : [],
            );
            const keys = (of: Arranged | false | undefined) =>
                of ? of.groups.flatMap((group) => group.items.map((item) => item.key)) : [];
            const fitted = fit && colored ? (limit: number) => keys(arrangeBy({ ...config, limit })) : undefined;
            const first = this.isLine() && colored ? this.firstItem(colored, config, names) : undefined;
            return { config, name, arranged, unread, whole: unlimited, loading, extra, cut: limited || undefined, within: fitted, first };
        });
        const ends = this.isLine() ? this.lists.flatMap(({ whole }) => whole?.groups.flatMap(({ items }) => items) ?? []) : [];
        const now = Date.now();
        this.nextEnd = ends.reduce((next, { end }) => (end && !end.allDay && end.time > now ? Math.min(next, end.time) : next), Infinity);
    }

    /**
     * The item the line shows. The list's groups only decide the order here, as on a card with several lists, so one
     * grouped by month starts with what is nearest too, and not with its oldest month. A limit for the past still holds.
     * An event that is over gives way to anything that isn't.
     */
    private firstItem(items: Item[], list: ListConfig, names: Record<Bucket, string>): Placed | undefined {
        const { groups } = arrange(items, { ...list, limit: undefined }, Date.now(), names, { timeZone: this.timeZone(), whole: true });
        const open = groups.flatMap((group) => group.items).filter((item) => item.bucket !== "done");
        return open.find((item) => !this.isOver(list, item)) ?? open[0];
    }

    /**
     * Whether an event has ended, earlier today too. An item with one date only never has, as that may be the day a task is
     * due, nor has one on a list whose past is late and not over.
     */
    private isOver({ before }: ListConfig, { start, end }: Item): boolean {
        if (!start || !end || before?.tone === "warning" || before?.tone === "highlight") {
            return false;
        }
        const now = Date.now();
        return end.allDay ? dayOf(end) < zoneDay(now, this.timeZone()) : end.time <= now;
    }

    /**
     * A calendar list's events from all its calendars. Until every calendar has answered or failed it is loading, and
     * when none could be read it has no list to show.
     */
    private calendarItems(list: ListConfig): { items?: Item[]; loading: boolean; unread?: string[] } {
        const { start, end } = calendarWindow(list, Date.now(), this.timeZone());
        const keys = calendarEntities(list).map((entity) => [entity, calendarKey(entity, start, end)] as const);
        if (keys.some(([, key]) => !this.events.has(key) && !this.failed.has(key))) {
            return { loading: true };
        }
        const read = keys.filter(([, key]) => this.events.has(key));
        return {
            items: read.length
                ? read.flatMap(([entity, key]) =>
                      calendarItems(this.events.get(key)!, entity).map((item) => ({ ...item, color: colorOf(list, entity) })),
                  )
                : undefined,
            loading: false,
            unread: keys.filter(([, key]) => this.failed.has(key)).map(([entity]) => entity),
        };
    }

    /** A month's heading in the viewer's language, such as "Marraskuu", with its year when that isn't this one. */
    private readonly monthName = (year: number, month: number): string => {
        const thisYear = Number(dateFormat("en", { year: "numeric", timeZone: this.timeZone() }).format(Date.now()));
        const options: Intl.DateTimeFormatOptions = year === thisYear ? { month: "long" } : { month: "long", year: "numeric" };
        const name = dateFormat(this.language(), { ...options, timeZone: "UTC" }).format(Date.UTC(year, month, 1));
        return name.charAt(0).toLocaleUpperCase(this.language()) + name.slice(1);
    };

    /** A to-do list's items, those just ticked still where they were, or undefined until they have come. */
    private todoItems(entity: string): ReturnType<typeof todoItems> | undefined {
        const raw = this.todos.get(entity);
        return raw && todoItems(raw.map((todo) => this.ticking.get(`${entity} ${todo.uid}`)?.held ?? todo));
    }

    /** Whether the item is shown done: as it was just ticked, or as its list has it. */
    private shownDone(list: ListConfig, item: Placed): boolean {
        return this.ticking.get(`${list.entity} ${item.uid}`)?.to ?? Boolean(item.done);
    }

    private features(entity: string): number {
        return Number(this.hass?.states[entity]?.attributes.supported_features ?? 0);
    }

    /** Whether the card may change a to-do list in this way: the list supports it, and the card is set to change everything. */
    private can(list: ListConfig, feature: TodoFeature): boolean {
        return (this.config?.editing ?? "full") === "full" && this.supports(list, feature);
    }

    /** Whether an item of the list can be ticked: the card isn't set to change nothing, and the list lets items be changed. */
    private canTick(list: ListConfig): boolean {
        return this.config?.editing !== "none" && this.supports(list, "update");
    }

    private supports(list: ListConfig, feature: TodoFeature): boolean {
        return Boolean(this.hass?.callService) && hasFeature(this.features(list.entity), feature);
    }

    private rawItem(entity: string, uid: string | undefined) {
        return uid === undefined ? undefined : this.todos.get(entity)?.find((todo) => todo.uid === uid);
    }

    private async callTodo(action: string, data: Record<string, unknown>, entity: string): Promise<void> {
        await this.hass?.callService?.("todo", action, data, { entity_id: entity });
    }

    /** Opens an item in the editor, or an empty one for a new item, in place of whatever was open. */
    private edit(list: ListConfig, item?: Placed): void {
        const raw = this.rawItem(list.entity, item?.uid);
        this.editing = raw ? draftOf(list.entity, raw) : { entity: list.entity, title: "", text: "", day: "", time: "" };
        this.focusEditor = true;
    }

    private async save(): Promise<void> {
        const draft = this.editing;
        if (!draft?.title.trim()) {
            return;
        }
        const before = this.rawItem(draft.entity, draft.uid);
        try {
            if (draft.uid !== undefined && !before) {
                throw new Error("The item is gone from its list.");
            }
            await this.callTodo(before ? "update_item" : "add_item", saveData(draft, this.features(draft.entity), before), draft.entity);
            if (this.editing === draft) {
                this.editing = undefined;
            }
        } catch {
            if (this.editing === draft) {
                this.editing = { ...draft, failed: true };
            }
        }
    }

    private async deleteItem(): Promise<void> {
        const draft = this.editing;
        if (!draft?.uid) {
            return;
        }
        try {
            await this.callTodo("remove_item", { item: [draft.uid] }, draft.entity);
            if (this.editing === draft) {
                this.editing = undefined;
            }
        } catch {
            if (this.editing === draft) {
                this.editing = { ...draft, failed: true };
            }
        }
    }

    /** Moves the open item one row up or down among the items without a date, which the list keeps in its own order. */
    private async move(direction: "up" | "down"): Promise<void> {
        const draft = this.editing;
        const target = draft?.uid ? moveTarget(this.todos.get(draft.entity) ?? [], draft.uid, direction) : null;
        if (!draft || target === null) {
            return;
        }
        try {
            await this.hass?.callWS?.({ type: "todo/item/move", entity_id: draft.entity, uid: draft.uid, previous_uid: target });
        } catch {
            if (this.editing === draft) {
                this.editing = { ...draft, failed: true };
            }
        }
    }

    /** Deletes every done item of the list, once the list has been asked and said yes. */
    private async clearDone(list: ListConfig): Promise<void> {
        const done = (this.todos.get(list.entity) ?? []).filter((todo) => todo.status === "completed").map((todo) => todo.uid);
        this.ask(list.entity, false);
        if (done.length > 0) {
            await this.callTodo("remove_item", { item: done }, list.entity).catch(() => undefined);
        }
    }

    private ask(entity: string, on: boolean): void {
        const asking = new Set(this.asking);
        if (on) {
            asking.add(entity);
        } else {
            asking.delete(entity);
        }
        this.asking = asking;
    }

    /** Ticks an item done, or open again. It is shown so at once, and keeps its place a moment before it moves. */
    private async tick(list: ListConfig, item: Placed): Promise<void> {
        const key = `${list.entity} ${item.uid}`;
        const current = this.ticking.get(key);
        const held = current?.held ?? this.todos.get(list.entity)?.find((todo) => todo.uid === item.uid);
        if (!held) {
            return;
        }
        const to = !(current?.to ?? Boolean(item.done));
        this.ticking = new Map(this.ticking).set(key, { held, to });
        window.clearTimeout(this.tickTimers.get(key));
        this.tickTimers.set(
            key,
            window.setTimeout(() => this.settle(key), TICK_HOLD_MS),
        );
        try {
            await this.hass?.callService?.(
                "todo",
                "update_item",
                { item: item.uid, status: to ? "completed" : "needs_action" },
                { entity_id: list.entity },
            );
        } catch {
            // Home Assistant tells the user why. The item goes back to what its list says.
            this.settle(key);
        }
    }

    private settle(key: string): void {
        window.clearTimeout(this.tickTimers.get(key));
        this.tickTimers.delete(key);
        const ticking = new Map(this.ticking);
        ticking.delete(key);
        this.ticking = ticking;
    }

    protected updated(): void {
        if (!this.isConnected) {
            return;
        }
        if (this.isLine()) {
            // One row, whatever it holds, with nothing to measure.
            if (this.inner) {
                this.inner.hass = this.hass;
            }
            return;
        }
        const card = this.renderRoot.querySelector("ha-card");
        if (card) {
            this.resizes?.observe(card);
        }
        if (this.focusEditor) {
            this.focusEditor = false;
            const text = this.renderRoot.querySelector<HTMLTextAreaElement>(".editor .f-text");
            if (text) {
                grow(text);
            }
            this.renderRoot.querySelector<HTMLInputElement>(".editor .f-title")?.focus();
        }
        this.measureSoon();
    }

    /**
     * How wide the buttons on a title's row are at most on the card, in rows: a link's button, and with the texts folded
     * away, the chevron that opens one. Every row makes that room at its end, so the dates end at the same place.
     */
    private titleButtonsPx = 0;

    private measureTitleButtons(): void {
        const fold = this.textMode() === "fold";
        this.titleButtonsPx =
            this.layoutMode() === "timeline"
                ? 0
                : Math.max(
                      0,
                      ...this.lists.flatMap((list) => {
                          const pen = this.can(list.config, "update") ? 32 : 0;
                          return (list.arranged?.groups.flatMap((group) => group.items) ?? []).map(
                              (item) => (item.link ? 32 : 0) + (item.uid !== undefined ? pen : 0) + (fold && item.text ? 26 : 0),
                          );
                      }),
                  );
    }

    protected render(): TemplateResult | typeof nothing {
        if (!this.hass || !this.config) {
            return nothing;
        }
        if (this.isLine()) {
            return this.renderLine();
        }
        const trouble = this.trouble();
        if (trouble) {
            return this.renderProblem(trouble);
        }
        this.measureTitleButtons();
        const several = this.lists.length > 1;
        return html`
            <ha-card style=${this.cardStyle()} class=${this.cardClass()} @transitionend=${this.slid}>
                ${this.header()}
                <div class="list look-scroll">
                    <div class="list-in">
                        ${this.lists.map((list, index) => (several ? this.listAsGroup(list, index) : this.listGroups(list, index)))}
                    </div>
                </div>
            </ha-card>
        `;
    }

    /**
     * What keeps the whole card from showing anything: no lists yet, or an only list that can't be read. The line has no
     * room to say it for each list, so there it is also that none of several can be read.
     */
    private trouble(beside = false): TemplateResult | undefined {
        if (this.lists.length === 0) {
            return problem("setup", this.text("common.no_lists"), { beside });
        }
        const [only] = this.lists;
        if ((this.lists.length > 1 && !beside) || this.lists.some((list) => list.loading || list.arranged)) {
            return undefined;
        }
        const { kind, text, ids } = this.unreadable(only);
        return problem(kind, text, { ids, beside });
    }

    // ---- The line ----

    /**
     * The first item of the first list that has one: its title and date over its label and text, or without the title,
     * its text on both lines. Its tick is a button of its own over the one that covers the line and opens the whole card.
     */
    private renderLine(): TemplateResult {
        // The dialog is there whatever the line shows, so an open one stays when the lists can't be read for a moment.
        return html`<ha-card class="as-line">
                <div class="look-line look-line-inset">${this.trouble(true) ?? this.lineContent()}</div>
            </ha-card>
            <dialog
                class="look-dialog"
                aria-label=${this.config?.title?.trim() || this.text("common.name")}
                @animationend=${this.wholeOpened}
                @close=${this.wholeClosed}
                @pointerdown=${this.wholePressed}
                @click=${this.wholeClicked}
            ></dialog>`;
    }

    private lineContent(): TemplateResult {
        // A list still loading may have the first item, so nothing is shown of the lists after it.
        const list = this.lists.find(({ loading, first }) => loading || first);
        const unread = this.lineUnread();
        // With nothing to show, the line speaks for the first list that could be read, as without trouble there is one.
        const line = list?.first
            ? this.lineItem(list.first, list, unread)
            : this.lineEmpty(list ?? this.lists.find(({ arranged }) => arranged) ?? this.lists[0], unread);
        return html`${line}${unread ? html`<ha-icon class="ln-unread" icon="mdi:help-circle-outline"></ha-icon>` : nothing}`;
    }

    private lineItem(item: Placed, { config }: Shown, unread: string): TemplateResult {
        const done = item.uid !== undefined && this.shownDone(config, item);
        const when = this.lineWhen(item);
        const others = this.lineOthers(item);
        const body = [item.label, item.text].filter(Boolean).join(" · ");
        const untitled = this.config?.show_item_title === false && Boolean(item.text);
        const whole = [item.title, this.longWhen(item), item.label, item.text].filter(Boolean).join("\n");
        const icon = item.icon ?? this.config?.icon;
        // The date is at the line's end, or on a narrow one before the text, so it is drawn in both and one is hidden.
        const date = when ? html`<span class="when">${when}</span>` : nothing;
        const leadDate = when ? html`<span class="ln-lead">${date}${body ? " · " : nothing}</span>` : nothing;
        const end =
            when || others
                ? html`<div class="ln-end">
                      ${date}${when && others ? html`<span> · </span>` : nothing}${others ? html`<span>+${others}</span>` : nothing}
                  </div>`
                : nothing;
        return html`${this.lineCover(whole, [item.title, when].filter(Boolean).join(", "), unread)}
            <div class="ln tone-${item.tone} ${done ? "done" : ""}">
                ${this.accent(item)}
                ${
                    item.uid !== undefined && this.canTick(config)
                        ? html`<span class="ln-tick">${this.tickBox(config, item, done)}</span>`
                        : icon
                          ? html`<span class="look-disc">${this.icon({ ...item, icon })}</span>`
                          : nothing
                }
                <div class="ln-text">
                    <div class="ln-first">
                        ${untitled ? html`<div class="ln-body">${leadDate}${body}</div>` : html`<div class="ln-title ${body ? "" : "alone"}">${item.title}</div>`}
                        ${end}
                    </div>
                    ${untitled ? nothing : html`<div class="ln-sub ${body ? "" : "bare"}">${leadDate}${body}</div>`}
                </div>
            </div>`;
    }

    /** The line while its lists load, with only the card's icon, or when they have nothing to show, which it says. */
    private lineEmpty({ config, loading }: Shown, unread: string): TemplateResult {
        const text = loading ? "" : config.empty || this.text("common.empty");
        return html`${this.lineCover(text, text || this.text("common.name"), unread)}
            <div class="ln">
                <span class="look-disc"><ha-icon icon=${this.config?.icon || this.emptyIcon(config)}></ha-icon></span>
                <div class="ln-text"><div class="ln-empty">${text}</div></div>
            </div>`;
    }

    /** The button under all of the line but the tick, which opens the whole card. Its texts also say what can't be read. */
    private lineCover(title: string, label: string, unread: string): TemplateResult {
        return html`<button
            class="cover"
            title=${[title, unread].filter(Boolean).join("\n")}
            aria-label=${[label, unread].filter(Boolean).join(", ")}
            aria-haspopup="dialog"
            @click=${this.openWhole}
        ></button>`;
    }

    /** How many of the card's lists can't be read, and how many calendars of those that can. The card it opens says which. */
    private lineUnread(): string {
        const lists = this.lists.filter(({ loading, arranged }) => !loading && !arranged).length;
        const calendars = this.lists.reduce((sum, { arranged, unread }) => sum + (arranged && unread ? unread.length : 0), 0);
        return [
            lists > 0 && this.countText("common.unread_lists", lists),
            calendars > 0 && this.countText("common.unread_calendars", calendars),
        ]
            .filter(Boolean)
            .join(", ");
    }

    private countText(key: string, n: number): string {
        return n === 1 ? this.text(`${key}_one`) : this.text(key, { n });
    }

    /**
     * How many items wait beside the one the line shows. They are counted as beside the title, but what is over is left out
     * however the list is grouped, as the line always goes by time. A list with `hide_more` says nothing of them.
     */
    private lineOthers(shown: Placed): number {
        return this.lists
            .filter((list) => !list.config.hide_more)
            .reduce((sum, list) => {
                const waiting = (list.whole?.groups ?? [])
                    .flatMap((group) => group.items)
                    .filter((item) => this.waits(list, item, true) && !this.isOver(list.config, item));
                return sum + waiting.filter((item) => list.first !== shown || item.key !== shown.key).length;
            }, 0);
    }

    /** When the item is, shorter than in rows: tomorrow by name, a period of several days without its times, and any other by its start. */
    private lineWhen(item: Placed): string {
        const start = item.start ?? item.end;
        if (!start) {
            return "";
        }
        const day = (when: When): When => ({ time: dayOf(when, this.timeZone()) * DAY_MS, allDay: true });
        // What ends at midnight ends on the day before it.
        const timed = item.end && !item.end.allDay && item.end.time > start.time;
        const end = item.end && timed ? { ...item.end, time: item.end.time - 1 } : (item.end ?? start);
        const [first, last] = [day(start), day(end)];
        return last.time > first.time
            ? this.whenText({ ...item, start: first, end: last })
            : this.whenText({ ...item, start, end: undefined }, true);
    }

    private readonly openWhole = (): void => {
        const dialog = this.renderRoot.querySelector<HTMLDialogElement>(".look-dialog");
        if (!dialog || dialog.open || !this.config) {
            return;
        }
        const own = Object.fromEntries(Object.entries(this.config).filter(([key]) => !LINE_OPTIONS.includes(key)));
        const inner = document.createElement("lists-card") as ListsCard;
        inner.toggleAttribute("in-dialog", true);
        inner.setConfig({ ...own, layout: this.config.popup_layout } as ListsCardConfig);
        inner.hass = this.hass;
        this.inner = inner;
        dialog.replaceChildren(inner);
        dialog.showModal();
        this.place();
        this.dialogResizes = new ResizeObserver(this.place);
        this.dialogResizes.observe(dialog);
        window.addEventListener("resize", this.place);
        window.addEventListener("scroll", this.place, true);
    };

    /** Over the line, where it stays through scrolls and resizes. */
    private readonly place = (): void => {
        const dialog = this.renderRoot.querySelector<HTMLDialogElement>("dialog[open]");
        const card = this.renderRoot.querySelector<HTMLElement>("ha-card");
        if (dialog && card) {
            placeDialog(dialog, card);
        }
    };

    private stopFollowing(): void {
        this.dialogResizes?.disconnect();
        window.removeEventListener("resize", this.place);
        window.removeEventListener("scroll", this.place, true);
    }

    private readonly wholeClosed = (): void => {
        this.stopFollowing();
        this.inner = undefined;
        this.renderRoot.querySelector(".look-dialog")?.replaceChildren();
        this.renderRoot.querySelector<HTMLElement>(".cover")?.focus();
    };

    /** The dialog opens a little smaller than it is, so a list that shows what fits is measured again at its full size. */
    private readonly wholeOpened = (): void => this.inner?.requestUpdate();

    /** Whether the last press began on the backdrop. One that selects text in the dialog may end there, which is a click too. */
    private pressedOutside = false;

    private readonly wholePressed = (event: PointerEvent): void => {
        this.pressedOutside = this.outsideWhole(event);
    };

    /** A tap on the backdrop closes the dialog. */
    private readonly wholeClicked = (event: MouseEvent): void => {
        if (this.pressedOutside && this.outsideWhole(event)) {
            (event.currentTarget as HTMLDialogElement).close();
        }
    };

    private outsideWhole({ target, currentTarget, clientX, clientY }: MouseEvent): boolean {
        const box = (currentTarget as HTMLElement).getBoundingClientRect();
        return target === currentTarget && (clientX < box.left || clientX > box.right || clientY < box.top || clientY > box.bottom);
    }

    private closeButton(): TemplateResult | typeof nothing {
        if (!this.inDialog()) {
            return nothing;
        }
        return html`<button
            class="ibtn hd-close"
            title=${this.text("common.close")}
            aria-label=${this.text("common.close")}
            @click=${() => this.closest("dialog")?.close()}
        >
            <ha-icon icon="mdi:close"></ha-icon>
        </button>`;
    }

    // ---- The whole card ----

    /** Why a list can't be read, with the entities that is about: they don't exist, have no list, or have no data right now. */
    private unreadable({ config }: Shown): { kind: "missing" | "unavailable"; text: string; ids: string[] } {
        const entities = isCalendarList(config) ? calendarEntities(config) : [config.entity];
        const missing = entities.filter((entity) => !this.hass?.states[entity]);
        if (missing.length > 0) {
            return { kind: "missing", text: this.text("common.missing"), ids: missing };
        }
        const subscribed = isCalendarList(config) || isTodoList(config);
        if (subscribed || ["unavailable", "unknown"].includes(this.hass!.states[config.entity]!.state)) {
            return { kind: "unavailable", text: this.text("common.unavailable"), ids: [] };
        }
        return { kind: "missing", text: this.text("common.no_list"), ids: entities };
    }

    private renderProblem(trouble: TemplateResult): TemplateResult {
        const header = this.config?.title || this.config?.icon || this.inDialog();
        return html`<ha-card style=${this.cardStyle()} class=${this.cardClass()}>
            ${header ? this.headerRow(this.closeButton()) : nothing}${trouble}
        </ha-card>`;
    }

    private header(): TemplateResult | typeof nothing {
        return this.hasHeader() ? this.headerRow(html`${this.pill()} ${this.addButton()} ${this.closeButton()}`) : nothing;
    }

    private headerRow(end: TemplateResult | typeof nothing = nothing): TemplateResult {
        const title = this.config?.title ?? "";
        return html`<div class="look-header hd">
            ${this.config?.icon ? html`<span class="look-disc"><ha-icon icon=${this.config.icon}></ha-icon></span>` : nothing}
            <div class="look-title" title=${title}>${title}</div>
            ${end}
        </div>`;
    }

    private addButton(): TemplateResult | typeof nothing {
        const list = this.addTarget();
        if (!list) {
            return nothing;
        }
        return html`<button
            class="ibtn hd-add"
            title=${this.text("common.add_item")}
            aria-label=${this.text("common.add_item")}
            @click=${() => this.edit(list)}
        >
            <ha-icon icon="mdi:plus"></ha-icon>
        </button>`;
    }

    /**
     * Beside the title: how many items the first group has, with its name, when its tone says it matters, as "2 late"
     * does. Otherwise the number of items on the card that aren't done, nor over in a list grouped by time. What is
     * late is not over: a to-do list's past items are still to do, and so are those a warning or highlight tone sets
     * off. What a list's limit leaves out is counted too, unless the list says nothing of it.
     */
    private pill(): TemplateResult | typeof nothing {
        const shown = (list: Shown) => (list.config.hide_more ? list.cut : list.whole)?.groups ?? [];
        const count = this.lists.reduce((sum, list) => {
            return sum + shown(list).reduce((items, group) => items + group.items.filter((item) => this.waits(list, item)).length, 0);
        }, 0);
        const lead = this.lists.length === 1 ? shown(this.lists[0])[0] : undefined;
        if (lead?.name && (lead.tone === "warning" || lead.tone === "highlight")) {
            return html`<span class="pill tone-${lead.tone}">${lead.items.length} ${lead.name.toLocaleLowerCase(this.language())}</span>`;
        }
        return count === 0 ? nothing : html`<span class="pill">${count}</span>`;
    }

    /** Whether an item is counted: not done, nor over in a list that goes by time unless its tone says it is late. */
    private waits({ config }: Shown, item: Placed, byTime = (config.group ?? "time") === "time"): boolean {
        const late = isTodoList(config) || item.tone === "warning" || item.tone === "highlight";
        return item.bucket !== "done" && !(byTime && item.bucket === "before" && !late);
    }

    /** Whether a named group is a panel. Left to the card, it is one when the card has more than one such group. */
    private panels(): boolean {
        const look = this.config?.group_look ?? "panel";
        if (look !== "auto") {
            return look === "panel";
        }
        if (this.lists.length !== 1) {
            return this.lists.length > 1;
        }
        return (this.lists[0].arranged?.groups.filter((group) => group.name !== undefined || group.untitled).length ?? 0) > 1;
    }

    /** One list on the card: its groups are the card's groups. */
    private listGroups(list: Shown, index: number): TemplateResult | typeof nothing {
        if (list.loading) {
            return nothing;
        }
        const groups = list.arranged?.groups ?? [];
        const adding = this.newEditor(list.config);
        if (groups.length === 0) {
            return html`${adding}${this.unreadLine(list)}${adding === nothing ? this.emptyNote(list) : nothing}`;
        }
        // A list that shows what fits has no room for the headings of the groups left out whole, so one line at its end
        // stands for them all and opens them. One that is only its first items has neither. They are drawn all the same,
        // folded away, as their items' heights are what the next measuring goes by.
        const out = (group: Group) => this.leftOut(list, group);
        const rest = `${index} rest`;
        const left = list.config.hide_more ? 0 : groups.filter(out).reduce((sum, group) => sum + group.items.length, 0);
        return html`${adding}${this.unreadLine(list)}${groups.map((group) => {
            const drawn = this.group(group, `${index} ${group.key}`, index, this.clearRow(list, group));
            return out(group) ? this.fold(this.expanded.has(rest), drawn) : drawn;
        })}${this.more(rest, left, "line", index)}`;
    }

    /** Whether a group is left out whole, heading and all: on a list that shows what fits, or one that is only its first items. */
    private leftOut(list: Shown, group: Group): boolean {
        return (
            (list.within !== undefined || Boolean(list.config.hide_more)) &&
            group.items.length > 0 &&
            group.items.every((item) => list.extra.has(item.key))
        );
    }

    /** One of several lists: a group of its own, under its name. */
    private listAsGroup(list: Shown, index: number): TemplateResult {
        const items = list.arranged?.groups.flatMap((group) => group.items) ?? [];
        const group: Group = { key: "list", name: list.name, tone: "plain", items };
        const empty = list.loading || items.length > 0 ? nothing : this.emptyNote(list);
        return this.group(group, `${index} list`, index, html`${empty}${this.clearRow(list, group)}`, this.unreadLine(list));
    }

    /** Over the events of a calendar list that could read only some of its calendars: how many it couldn't, with their IDs. */
    private unreadLine({ arranged, unread = [] }: Shown): TemplateResult | typeof nothing {
        if (!arranged || unread.length === 0) {
            return nothing;
        }
        return html`<div class="unread">
            <ha-icon icon="mdi:help-circle-outline"></ha-icon>
            <span>${this.countText("common.unread_calendars", unread.length)}</span>
            ${idsInfo(unread)}
        </div>`;
    }

    /** In place of a list's items: that it has none, or on a card with several lists, why this one can't be read. */
    private emptyNote(list: Shown): TemplateResult {
        if (!list.arranged) {
            const { kind, text, ids } = this.unreadable(list);
            return html`<div class="look-message">
                <ha-icon icon=${kind === "missing" ? "mdi:help-circle-outline" : "mdi:cloud-off-outline"}></ha-icon>
                <div class="look-message-text">
                    <span class="look-message-words">${text}</span>
                    ${ids.length > 0 ? idsInfo(ids) : nothing}
                </div>
            </div>`;
        }
        return nothingToShow(this.emptyIcon(list.config), list.config.empty || this.text("common.empty"));
    }

    private emptyIcon(list: ListConfig): string {
        return isCalendarList(list)
            ? "mdi:calendar-blank-outline"
            : isTodoList(list)
              ? "mdi:checkbox-marked-circle-outline"
              : "mdi:format-list-bulleted";
    }

    /**
     * What the list's limit leaves out of a group, as a button that opens it, and once opened shuts it again: at the end
     * of the group's heading, or a line of its own under a group without one.
     */
    private more(key: string, left: number, where: "head" | "line", list: number): TemplateResult | typeof nothing {
        if (left === 0) {
            return nothing;
        }
        const open = this.expanded.has(key);
        const toggle = () => {
            const expanded = new Set(this.expanded);
            if (!expanded.delete(key)) {
                expanded.add(key);
            }
            this.expanded = expanded;
            this.slide();
        };
        return html`<button class="more ${where}" data-list=${list} aria-expanded=${open ? "true" : "false"} @click=${toggle}>
            ${open ? this.text("common.less") : this.text("common.more", { n: left })}
        </button>`;
    }

    private group(
        group: Group,
        key: string,
        list: number,
        rest: TemplateResult | typeof nothing,
        lead: TemplateResult | typeof nothing = nothing,
    ): TemplateResult {
        const shown = this.lists[list];
        // An item the limit leaves out is folded away, and its group says how many there are, even when they are all it
        // has. A rule stands above each item that has one in sight before it.
        // A group left out whole is opened by the line at the list's end, not by a count of its own.
        const out = key !== `${list} list` && this.leftOut(shown, group);
        const left = shown.config.hide_more || out ? 0 : group.items.filter((item) => shown.extra.has(item.key)).length;
        const opened = this.expanded.has(key) || (out && this.expanded.has(`${list} rest`));
        let before = false;
        const items = html`${lead}
            <div class="items">
                ${repeat(
                    group.items,
                    (item) => item.key,
                    (item) => {
                        const extra = shown.extra.has(item.key);
                        const drawn = this.item(item, `${list} ${item.key}`, shown.config, before);
                        before ||= !extra || opened;
                        return extra ? this.fold(opened, drawn, "extra") : drawn;
                    },
                )}
            </div>`;
        const more = this.more(key, left, group.name === undefined ? "line" : "head", list);
        const panel = this.panels() ? "panel" : "";
        if (group.name === undefined) {
            // A group named with a space keeps its panel, and loses only its heading.
            return html`<div class="grp ${group.untitled ? panel : ""}">${items}${more}${rest}</div>`;
        }
        if (this.headings() === "plain") {
            const clear = group.key === "done" ? this.clearButton(shown) : nothing;
            return html`<div class="grp ${panel}">
                <div class="gh"><span class="gh-name" title=${group.name}>${group.name}</span>${more}${clear}</div>
                ${items}${rest}
            </div>`;
        }
        // The heading is covered by the button that folds it, as the button for what the limit left out can't be inside
        // another. That one stands over the cover while the group is open, with a dot between it and the group's count.
        const open = !this.shut.has(key);
        const over = open ? more : nothing;
        return html`<div class="grp ${panel}">
            <div class="gh folding ${open ? "open" : ""}">
                <button
                    class="cover"
                    aria-label=${group.name}
                    title=${group.name}
                    aria-expanded=${open ? "true" : "false"}
                    @click=${() => this.toggle("shut", key)}
                ></button>
                <span class="dot tone-${group.tone}"></span>
                <span class="gh-name">${group.name}</span>
                ${over}${over === nothing ? nothing : html`<span class="sep">·</span>`}
                <span class="count">${group.items.length}</span>
                <ha-icon class="chev" icon="mdi:chevron-right"></ha-icon>
            </div>
            ${this.fold(open, html`${items}${rest}`)}
        </div>`;
    }

    private item(item: Placed, key: string, list: ListConfig, ruled = false): TemplateResult {
        const editable = item.uid !== undefined && this.can(list, "update");
        if (editable && this.editing?.entity === list.entity && this.editing.uid === item.uid) {
            return this.openItem(item, list, ruled);
        }
        const mode = this.textMode();
        const open = this.opened.has(key);
        // A tap opens what isn't in sight: a folded text, or the rest of one cut to two lines.
        const can = Boolean(item.text) && (mode === "fold" || (mode === "clamp" && (open || this.cut.has(key))));
        const done = item.uid !== undefined && this.shownDone(list, item);
        const classes = [
            "item",
            this.layoutMode(),
            `tone-${item.tone}`,
            open && "open",
            can && "can",
            done && "done",
            ruled && "ruled",
            item.color && "lined",
        ]
            .filter(Boolean)
            .join(" ");
        const tick = item.uid === undefined ? nothing : this.tickBox(list, item, done);
        const toggle = can ? () => this.toggle("opened", key) : undefined;
        // Selecting a part of the text to copy it ends in a click too, which leaves the text as it is
        const toggleText = can ? () => getSelection()?.toString() || this.toggle("opened", key) : undefined;
        const source = item.link
            ? html`<a class="ibtn src" href=${item.link} target="_blank" rel="noreferrer" title=${this.text("common.open_source")}
                  ><ha-icon icon="mdi:open-in-new"></ha-icon
              ></a>`
            : nothing;
        // The chevron keeps its place on every item with a text that may be cut, so a text's width never depends on it.
        // It is the button that opens the text, and a click on the text itself does the same.
        const chevron =
            item.text && mode !== "full"
                ? can
                    ? html`<button class="chev" aria-label=${item.title} aria-expanded=${open ? "true" : "false"} @click=${toggle}>
                          <ha-icon icon="mdi:chevron-right"></ha-icon>
                      </button>`
                    : html`<ha-icon class="chev idle" icon="mdi:chevron-right"></ha-icon>`
                : nothing;
        const text = item.text
            ? html`<div class="tx ${mode === "clamp" && !open ? "clamp" : ""}" data-key=${key} @click=${toggleText}>${item.text}</div>`
            : nothing;
        const timeline = this.layoutMode() === "timeline";
        // In rows a text cut to two lines has its chevron at the end of its own row, so the title's row holds only the
        // date and its buttons, which end where every other row's do. A folded text is out of sight, so its chevron
        // stays on the title's row.
        const chevronOnTitle = timeline || mode === "fold";
        // A to-do item the card may change opens in the editor from a button of its own, so a tap only opens its text.
        const pen = editable
            ? html`<button
                  class="ibtn pen"
                  title=${this.text("common.edit_item")}
                  aria-label=${`${this.text("common.edit_item")}: ${item.title}`}
                  @click=${() => this.edit(list, item)}
              >
                  <ha-icon icon="mdi:pencil-outline"></ha-icon>
              </button>`
            : nothing;
        const titleButtons = [source, pen, chevronOnTitle ? chevron : nothing].filter((part) => part !== nothing);
        const actions =
            titleButtons.length > 0 || (!timeline && this.titleButtonsPx > 0) ? html`<span class="act">${titleButtons}</span>` : nothing;
        const label = item.label ? html`<div class="lb" title=${item.label}>${item.label}</div>` : nothing;
        const when = this.whenText(item);

        if (this.layoutMode() === "timeline") {
            const extra = this.timelineWhen(item);
            const line =
                item.label || extra
                    ? html`<div class="lb" title=${[item.label, extra].filter(Boolean).join(" · ")}>
                          ${item.label ?? nothing}${item.label && extra ? " · " : nothing}${extra ? html`<span class="when">${extra}</span>` : nothing}
                      </div>`
                    : nothing;
            return html`<div class=${classes} data-key=${key}>
                ${this.badge(item)}
                <div class="body">
                    <div class="ti" title=${item.title}>${tick}${this.icon(item, "ti-icon")}${item.title}</div>
                    ${line} ${mode === "fold" ? this.fold(open, text) : text}
                </div>
                ${actions}
            </div>`;
        }

        const folded = mode === "fold";
        return html`<div class=${classes} data-key=${key}>
            ${this.accent(item)}
            <div class="line">
                <span class="ic">${tick === nothing ? this.icon(item) : tick}</span>
                <span class="ti" title=${item.title}
                    >${item.title}${folded && !open && item.label ? html`<span class="inl"> · ${item.label}</span>` : nothing}</span
                >
                ${when ? html`<span class="when" title=${this.longWhen(item)}>${when}</span>` : nothing} ${actions}
            </div>
            ${
                folded
                    ? this.fold(open, html`<div class="sub">${label}${text}</div>`)
                    : label !== nothing || text !== nothing
                      ? html`<div class="sub">
                            ${label}${chevron === nothing ? text : html`<div class="tx-row">${text}${chevron}</div>`}
                        </div>`
                      : nothing
            }
        </div>`;
    }

    /** A to-do item open in the editor, which takes the place of its date and text and shows the whole text. */
    private openItem(item: Placed, list: ListConfig, ruled: boolean): TemplateResult {
        const done = this.shownDone(list, item);
        const classes = ["item", this.layoutMode(), `tone-${item.tone}`, done && "done", "editing", ruled && "ruled", item.color && "lined"]
            .filter(Boolean)
            .join(" ");
        const tick = this.tickBox(list, item, done);
        const editor = this.editor(list);

        if (this.layoutMode() === "timeline") {
            return html`<div class=${classes}>
                ${this.badge(item)}
                <div class="body">
                    <div class="ti" title=${item.title}>${tick}${item.title}</div>
                    ${editor}
                </div>
            </div>`;
        }
        return html`<div class=${classes}>
            ${this.accent(item)}
            <div class="line">
                <span class="ic">${tick}</span>
                <span class="ti" title=${item.title}>${item.title}</span>
            </div>
            ${editor}
        </div>`;
    }

    /** The editor of a new item, at the top of its list. */
    private newEditor(list: ListConfig): TemplateResult | typeof nothing {
        if (this.editing?.entity !== list.entity || this.editing.uid !== undefined) {
            return nothing;
        }
        return html`<div class="item new">${this.editor(list)}</div>`;
    }

    /** The open item's fields, those the list supports, and its buttons. Enter in the title saves, Escape closes it. */
    private editor(list: ListConfig): TemplateResult {
        const draft = this.editing!;
        const isNew = draft.uid === undefined;
        const set = (field: "title" | "text" | "day" | "time") => (event: Event) => {
            this.editing = { ...this.editing!, [field]: (event.target as HTMLInputElement).value, failed: false };
            if (field === "text") {
                grow(event.target as HTMLTextAreaElement);
            }
        };
        const keys = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                // In a line's dialog the key would close the dialog too.
                event.preventDefault();
                this.editing = undefined;
            } else if (event.key === "Enter" && (event.target as HTMLElement).classList.contains("f-title")) {
                void this.save();
            }
        };
        const field = (label: string, input: TemplateResult, classes = "") =>
            html`<label class="field ${classes}"><span>${label}</span>${input}</label>`;
        const text = this.can(list, "description")
            ? field(
                  this.text("common.edit_text"),
                  html`<textarea class="f-text" rows="2" .value=${draft.text} @input=${set("text")}></textarea>`,
              )
            : nothing;
        const days = this.can(list, "dueDate") || this.can(list, "dueDateTime");
        const day = days
            ? html`<div class="when-row">
                  ${field(this.text("common.edit_day"), html`<input class="f-day" type="date" .value=${draft.day} @input=${set("day")} />`, "grow")}
                  ${
                      this.can(list, "dueDateTime")
                          ? field(
                                this.text("common.edit_time"),
                                html`<input class="f-time" type="time" .value=${draft.time} @input=${set("time")} />`,
                            )
                          : nothing
                  }
                  ${
                      draft.day
                          ? html`<button
                                class="ibtn"
                                title=${this.text("common.clear_day")}
                                aria-label=${this.text("common.clear_day")}
                                @click=${() => (this.editing = { ...draft, day: "", time: "" })}
                            >
                                <ha-icon icon="mdi:close"></ha-icon>
                            </button>`
                          : nothing
                  }
              </div>`
            : nothing;
        const raw = this.todos.get(list.entity) ?? [];
        const moves =
            !isNew && this.can(list, "move") && ["up", "down"].some((d) => moveTarget(raw, draft.uid!, d as "up" | "down") !== null);
        const moveButton = (direction: "up" | "down") =>
            html`<button
                class="ibtn"
                ?disabled=${moveTarget(raw, draft.uid!, direction) === null}
                title=${this.text(`common.move_${direction}`)}
                aria-label=${this.text(`common.move_${direction}`)}
                @click=${() => this.move(direction)}
            >
                <ha-icon icon=${direction === "up" ? "mdi:arrow-up" : "mdi:arrow-down"}></ha-icon>
            </button>`;
        return html`<div class="editor" @keydown=${keys}>
            ${field(this.text("common.edit_title"), html`<input class="f-title" .value=${draft.title} @input=${set("title")} />`)} ${text}
            ${day} ${draft.failed ? html`<div class="failed">${this.text("common.save_failed")}</div>` : nothing}
            <div class="btns">
                ${
                    !isNew && this.can(list, "delete")
                        ? html`<button class="tbtn del" @click=${() => this.deleteItem()}>
                              <ha-icon icon="mdi:delete-outline"></ha-icon>${this.text("common.delete")}
                          </button>`
                        : nothing
                }
                ${moves ? html`${moveButton("up")}${moveButton("down")}` : nothing}
                <span class="sp"></span>
                <button class="tbtn" @click=${() => (this.editing = undefined)}>${this.text("common.cancel")}</button>
                <button class="tbtn fill" ?disabled=${!draft.title.trim()} @click=${() => this.save()}>
                    ${this.text(isNew ? "common.add" : "common.save")}
                </button>
            </div>
        </div>`;
    }

    /** "Delete done" beside the done group's heading, which asks before it deletes. */
    private clearButton(list: Shown | undefined): TemplateResult | typeof nothing {
        if (!list || !isTodoList(list.config) || !this.can(list.config, "delete")) {
            return nothing;
        }
        const entity = list.config.entity;
        const count = (this.todos.get(entity) ?? []).filter((todo) => todo.status === "completed").length;
        if (count === 0) {
            return nothing;
        }
        if (!this.asking.has(entity)) {
            return html`<button class="clear" @click=${() => this.ask(entity, true)}>${this.text("common.clear_done")}</button>`;
        }
        return html`<span class="asking">
            <span>${this.text(count === 1 ? "common.clear_done_ask_one" : "common.clear_done_ask", { n: count })}</span>
            <button class="clear del" @click=${() => this.clearDone(list.config)}>${this.text("common.delete")}</button>
            <button class="clear" @click=${() => this.ask(entity, false)}>${this.text("common.cancel")}</button>
        </span>`;
    }

    /** "Delete done" as a row of its own, where the done items have no plain heading to sit beside: under foldable headings, or among several lists. */
    private clearRow(list: Shown, group: Group): TemplateResult | typeof nothing {
        const plainDone = this.headings() === "plain" && group.key === "done" && this.lists.length === 1;
        const holdsDone = group.items.some((item) => item.bucket === "done");
        if (plainDone || !holdsDone) {
            return nothing;
        }
        const button = this.clearButton(list);
        return button === nothing ? nothing : html`<div class="clear-row">${button}</div>`;
    }

    /**
     * The line beside an item, in its list's or calendar's colour. In rows only an item with a colour has one. The
     * timeline's badge always does, in the theme's primary colour when the item has none.
     */
    private accent(item: Placed, always = false): TemplateResult | typeof nothing {
        const color = cssColor(item.color);
        return color || always ? html`<span class="acc" style=${color ? `--lc-acc: ${color}` : ""}></span>` : nothing;
    }

    /** A to-do item's round tick. On a list that can't be changed it only shows whether the item is done. */
    private tickBox(list: ListConfig, item: Placed, done: boolean): TemplateResult {
        const icon = html`<ha-icon icon="mdi:check"></ha-icon>`;
        if (!this.canTick(list)) {
            return html`<span class="tick ${done ? "on" : ""}">${icon}</span>`;
        }
        // A pointer over the ring shows what a click would do. Once clicked it shows what was done, until the pointer leaves.
        const quiet = (event: Event, on: boolean) => (event.currentTarget as HTMLElement).toggleAttribute("quiet", on);
        return html`<button
            class="tick ${done ? "on" : ""}"
            role="checkbox"
            aria-checked=${done ? "true" : "false"}
            aria-label=${item.title}
            title=${this.text(done ? "common.mark_open" : "common.mark_done")}
            @click=${(event: Event) => {
                quiet(event, true);
                void this.tick(list, item);
            }}
            @pointerleave=${(event: Event) => quiet(event, false)}
        >
            ${icon}
        </button>`;
    }

    private icon(item: Placed, classes = ""): TemplateResult | typeof nothing {
        if (!item.icon) {
            return nothing;
        }
        return ICON_NAME.test(item.icon)
            ? html`<ha-icon class=${classes} icon=${item.icon}></ha-icon>`
            : html`<span class="emoji ${classes}">${item.icon}</span>`;
    }

    private format(when: When, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
        // A whole day is held as its midnight in UTC, so it is written out in UTC whatever zone the viewer is in.
        return dateFormat(this.language(), { ...options, timeZone: when.allDay ? "UTC" : this.timeZone() });
    }

    private year(when: When): string {
        return this.format(when, { year: "numeric" }).format(when.time);
    }

    private thisYear(): string {
        return dateFormat(this.language(), { year: "numeric", timeZone: this.timeZone() }).format(Date.now());
    }

    /** The date's parts for a text: day and month, the year when it isn't this one, the time when the date has one. */
    private dateOptions(when: When, ...also: When[]): Intl.DateTimeFormatOptions {
        const year = [when, ...also].some((w) => this.year(w) !== this.thisYear());
        return {
            day: "numeric",
            month: "numeric",
            ...(year ? { year: "numeric" } : {}),
            ...(when.allDay ? {} : { hour: "numeric", minute: "2-digit" }),
        };
    }

    /**
     * When the item is, as a short text: a period as its range, today as "today", a day in a bucket toned as a warning
     * as how long ago it was, and any other day with its weekday. With `byName` tomorrow is a word too.
     */
    private whenText(item: Placed, byName = false): string {
        const start = item.start ?? item.end;
        if (!start) {
            return "";
        }
        const end = item.start && item.end ? item.end : undefined;
        if (end && (end.time !== start.time || end.allDay !== start.allDay)) {
            // One formatter writes both ends, so a period mixing a day and a time is written by its start's kind. A period
            // with times has its weekday, as a single day does.
            const options = this.dateOptions(start, end);
            return this.format(start, start.allDay ? options : { weekday: "short", ...options }).formatRange(start.time, end.time);
        }
        const away = dayOf(start, this.timeZone()) - zoneDay(Date.now(), this.timeZone());
        if (away === 0 || (byName && away === 1) || (away < 0 && item.tone === "warning")) {
            const relative = relativeFormat(this.language()).format(away, "day");
            return start.allDay || away < 0
                ? relative
                : `${relative} ${this.format(start, { hour: "numeric", minute: "2-digit" }).format(start.time)}`;
        }
        return this.format(start, { weekday: "short", ...this.dateOptions(start) }).format(start.time);
    }

    private longWhen(item: Placed): string {
        const start = item.start ?? item.end;
        if (!start) {
            return "";
        }
        const options: Intl.DateTimeFormatOptions = start.allDay ? { dateStyle: "full" } : { dateStyle: "full", timeStyle: "short" };
        const end = item.start && item.end ? item.end : undefined;
        const format = this.format(start, options);
        return end ? format.formatRange(start.time, end.time) : format.format(start.time);
    }

    private sameMonthDays(item: Placed): boolean {
        const { start, end } = item;
        return Boolean(
            start?.allDay &&
            end?.allDay &&
            end.time > start.time &&
            this.format(start, { year: "numeric", month: "numeric" }).format(start.time) ===
                this.format(end, { year: "numeric", month: "numeric" }).format(end.time),
        );
    }

    /** A period of whole days that isn't within one month, which the badge writes as its first and last day. */
    private acrossMonths(item: Placed): boolean {
        const { start, end } = item;
        return Boolean(start?.allDay && end?.allDay && end.time > start.time && !this.sameMonthDays(item));
    }

    /**
     * When the item is, as the timeline writes it under the title: nothing when the badge says it all, and only the time
     * when the item is within the badge's one day, as a meeting from 18 to 19.30 is. A past one in a group toned as a
     * warning still says how long ago it was.
     */
    private timelineWhen(item: Placed): string {
        if (this.badgeSaysIt(item)) {
            return "";
        }
        const start = (item.start ?? item.end)!;
        const end = item.start && item.end ? item.end : undefined;
        const zone = this.timeZone();
        const day = dayOf(start, zone);
        const oneDay = !start.allDay && (!end || (!end.allDay && dayOf(end, zone) === day));
        const late = day < zoneDay(Date.now(), zone) && item.tone === "warning";
        if (!oneDay || late) {
            return this.whenText(item);
        }
        const time = this.format(start, { hour: "numeric", minute: "2-digit" });
        return end && end.time !== start.time ? time.formatRange(start.time, end.time) : time.format(start.time);
    }

    /** Whether the timeline's badge already says when the item is, so the text needn't: a plain day, or a period of whole days. */
    private badgeSaysIt(item: Placed): boolean {
        const start = item.start ?? item.end;
        if (!start) {
            return true;
        }
        if (item.start && item.end && item.end.time !== item.start.time) {
            return this.sameMonthDays(item) || this.acrossMonths(item);
        }
        const away = dayOf(start, this.timeZone()) - zoneDay(Date.now(), this.timeZone());
        return start.allDay && away !== 0 && !(away < 0 && item.tone === "warning");
    }

    /**
     * The day large, or a period's days within one month, the month under it, and the year only when it isn't this
     * year's. A period across months has no one month to stand under, so it is its first and last day, one over the other.
     */
    private badge(item: Placed): TemplateResult {
        // The line beside the item is the badge's own, so it is always as tall as the badge, whatever stands beside it.
        const line = this.accent(item, true);
        const start = item.start ?? item.end;
        if (!start) {
            return html`<div class="badge">
                <div class="day">–</div>
                ${line}
            </div>`;
        }
        if (this.acrossMonths(item)) {
            const date = (when: When) => this.format(when, { day: "numeric", month: "numeric" }).format(when.time);
            const endYear = this.year(item.end!);
            return html`<div class="badge" title=${this.longWhen(item)}>
                <div class="end">${date(start)}</div>
                <div class="end">${date(item.end!)}</div>
                ${endYear === this.thisYear() ? nothing : html`<div class="year">${endYear}</div>`} ${line}
            </div>`;
        }
        const day = (when: When) => this.format(when, { day: "numeric" }).format(when.time);
        const days = this.sameMonthDays(item) ? `${day(start)}–${day(item.end!)}` : day(start);
        const year = this.year(start);
        return html`<div class="badge" title=${this.longWhen(item)}>
            <div class="day">${days}</div>
            <div class="month">${this.format(start, { month: "short" }).format(start.time)}</div>
            ${year === this.thisYear() ? nothing : html`<div class="year">${year}</div>`} ${line}
        </div>`;
    }

    private timeZone(): string | undefined {
        return this.hass?.locale?.time_zone === "server" ? this.hass.config?.time_zone : undefined;
    }

    private toggle(which: "opened" | "shut", key: string): void {
        const keys = new Set(this[which]);
        if (!keys.delete(key)) {
            keys.add(key);
        }
        this[which] = keys;
        // Only a fold slides. A text cut to two lines opens at once.
        if (which === "shut" || this.textMode() === "fold") {
            this.slide();
        }
    }

    /** A fold set sliding, until its slide ends, or a second in case no end comes. */
    private slide(): void {
        this.sliding = true;
        window.clearTimeout(this.slideTimer);
        this.slideTimer = window.setTimeout(() => (this.sliding = false), 1000);
        // With motion reduced nothing slides and no slide ends, so what opened is shown once it is drawn.
        if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
            const before = new Set(this.renderRoot.querySelectorAll(".fold.open"));
            void this.updateComplete.then(() =>
                requestAnimationFrame(() => {
                    this.renderRoot.querySelectorAll<HTMLElement>(".fold.open").forEach((fold) => !before.has(fold) && this.reveal(fold));
                    window.clearTimeout(this.slideTimer);
                    this.sliding = false;
                }),
            );
        }
    }

    /**
     * Scrolls the lists to show a fold that opened, with the line that opened it, as it may have opened under their edge.
     * What a list's limit left out of a group opens as many folds at once, so those are left where they are.
     */
    private reveal(fold: HTMLElement): void {
        const scroller = fold.closest<HTMLElement>(".list");
        if (!scroller || fold.classList.contains("extra")) {
            return;
        }
        const opener = fold.previousElementSibling;
        // A fold that ends its panel is shown with the panel's end, so the list can come to rest at its own.
        const panel = fold.parentElement;
        const last = panel?.classList.contains("panel") && panel.lastElementChild === fold ? panel : fold;
        revealIn(scroller, opener instanceof HTMLElement ? opener : fold, last);
    }

    private readonly slid = (event: TransitionEvent): void => {
        const fold = event.target as HTMLElement;
        if (event.propertyName !== "grid-template-rows" || !fold.classList?.contains("fold")) {
            return;
        }
        if (fold.classList.contains("open")) {
            this.reveal(fold);
        }
        // Another fold may still be sliding, as one reversed halfway ends before the one opening beside it.
        const moving = [...this.renderRoot.querySelectorAll(".fold")].some((f) => f !== fold && (f.getAnimations?.().length ?? 0) > 0);
        if (!moving) {
            window.clearTimeout(this.slideTimer);
            this.sliding = false;
        }
    };

    /** Content that slides open and shut. A shut one stays in the page, so the change can be animated. */
    private fold(isOpen: boolean, content: TemplateResult | typeof nothing, classes = ""): TemplateResult {
        return html`<div class="fold ${classes} ${isOpen ? "open" : ""}" ?inert=${!isOpen}>
            <div class="fold-in"><div class="fold-body">${content}</div></div>
        </div>`;
    }

    private measureSoon(): void {
        cancelAnimationFrame(this.frame ?? 0);
        this.frame = requestAnimationFrame(() => {
            markBar(this, this.renderRoot.querySelector<HTMLElement>(".look-scroll"));
            const width = this.renderRoot.querySelector<HTMLElement>("ha-card")?.offsetWidth ?? 0;
            // A change in the card's padding, or in which texts are cut, draws the card again, and that render measures on.
            if (width > 0 && width < NARROW_PX !== this.narrow) {
                this.narrow = !this.narrow;
                return;
            }
            if (!this.findCut() && !this.fit()) {
                this.fillRows();
            }
        });
    }

    /** Which texts, cut to two lines, have more to show. Only those open on a tap. True when the set changed. */
    private findCut(): boolean {
        const cut = new Set<string>();
        for (const text of this.renderRoot.querySelectorAll<HTMLElement>(".tx.clamp")) {
            if (text.scrollHeight > text.clientHeight + 1 && text.dataset.key) {
                cut.add(text.dataset.key);
            }
        }
        // An opened text isn't cut any more, and stays one that can be shut.
        for (const key of this.opened) {
            if (this.cut.has(key)) {
                cut.add(key);
            }
        }
        if (cut.size === this.cut.size && [...cut].every((key) => this.cut.has(key))) {
            return false;
        }
        this.cut = cut;
        return true;
    }

    /** All of the card's height but its lists. With no header the lists are centred, so their place says nothing. */
    private restHeight(card: HTMLElement, list: HTMLElement): number {
        const style = getComputedStyle(card);
        const header = card.querySelector<HTMLElement>(":scope > .hd");
        return (
            px(style.paddingTop) +
            px(style.borderTopWidth) +
            (header ? header.getBoundingClientRect().height + px(getComputedStyle(list).marginTop) : 0) +
            px(style.paddingBottom) +
            px(style.borderBottomWidth)
        );
    }

    /**
     * Cuts the lists with `limit: fit` to the items that fit without scrolling: in the height the card is held to, or
     * in the most its lists take while it follows its content. Each item's height is read from the page, those folded
     * away too, so the counts are worked out at once, and a count that turns out not to fit is refused and worked out
     * again. An opened group or text, an item being edited and a slide leave the counts as they are. True when a count changed,
     * which draws the card again.
     */
    private fit(): boolean {
        const fitting = this.lists.flatMap((list, index) => (list.within ? [index] : []));
        const card = this.renderRoot.querySelector<HTMLElement>("ha-card");
        const list = card?.querySelector<HTMLElement>(":scope > .list");
        const inner = list?.querySelector<HTMLElement>(":scope > .list-in");
        const busy = this.sliding || this.expanded.size > 0 || this.opened.size > 0 || this.editing;
        if (fitting.length === 0 || !card || !list || !inner || busy) {
            return false;
        }
        const rest = this.restHeight(card, list);
        const most = listHeight(this.config ?? {});
        const held = this.heightStyle() !== "";
        // Following its content on a sections view's rows, a full list also gets what the whole row leaves over.
        const box = card.getBoundingClientRect();
        const style = getComputedStyle(card);
        // Held, the list has its own height and what the card has free around it: under it, and with no header, where
        // the lists are centred, above it too.
        const header = card.querySelector<HTMLElement>(":scope > .hd");
        const top = header
            ? header.getBoundingClientRect().bottom + px(getComputedStyle(list).marginTop)
            : box.top + px(style.borderTopWidth) + px(style.paddingTop);
        const at = list.getBoundingClientRect();
        const free = box.bottom - px(style.borderBottomWidth) - px(style.paddingBottom) - at.bottom + (at.top - top);
        const room = held ? list.clientHeight + free : this.layout === "grid" ? (filledHeights(rest, most + 1, most).list ?? most) : most;
        // The height once the folds have slid, as a count that changed slides its items open or shut.
        const content = (list.scrollHeight > list.clientHeight ? list.scrollHeight : list.getBoundingClientRect().height) + slideLeft(list);
        if (room <= 0 || content <= 0) {
            return false;
        }
        const heights = new Map<string, number>();
        for (const item of inner.querySelectorAll<HTMLElement>(".item[data-key]")) {
            heights.set(item.dataset.key!, item.getBoundingClientRect().height);
        }
        const totals = fitting.map((index) => this.lists[index].whole?.groups.reduce((sum, group) => sum + group.items.length, 0) ?? 0);
        const items = (index: number, keys: string[]) => keys.reduce((sum, key) => sum + (heights.get(`${index} ${key}`) ?? 0), 0);
        const now = fitting.map((index) => this.lists[index].cut?.groups.flatMap((group) => group.items.map((item) => item.key)) ?? []);
        // The line that says how many were left out goes when nothing is.
        const lines = fitting.map((index) =>
            [...inner.querySelectorAll<HTMLElement>(`.more.line[data-list="${index}"]`)].reduce((sum, line) => sum + line.offsetHeight, 0),
        );
        const fixed = content - fitting.reduce((sum, index, at) => sum + items(index, now[at]), 0);
        const tall = (at: number, count: number) =>
            items(fitting[at], this.lists[fitting[at]].within!(count)) - (count >= totals[at] ? lines[at] : 0);
        const seenWith = [Math.round(room), card.offsetWidth, ...fitting.map((index, at) => `${index}:${totals[at]}`)].join(" ");
        if (seenWith !== this.refusedFor) {
            this.refusedFor = seenWith;
            this.refused.clear();
        }
        const counted = fitting.map((index) => this.fits.get(index));
        if (content > room + 0.5 && counted.every((count) => count !== undefined) && this.refused.size < 50) {
            this.refused.add(counted.join(" "));
        }
        const counts = fitCounts(totals, room - fixed + 0.5, tall, (of) => this.refused.has(of.join(" ")));
        if (fitting.every((index, at) => this.fits.get(index) === counts[at])) {
            return false;
        }
        this.fits = new Map(fitting.map((index, at) => [index, counts[at]]));
        return true;
    }

    /**
     * Following its content in a sections view, the card ends on a whole row, so the cards under it stay on the rows. What
     * that leaves over goes to a list that scrolls, and otherwise is under the lists, or on a card with no header above
     * and below them. The height is the one the card comes to once its folds have slid, so it slides there with them.
     */
    private fillRows(): void {
        const card = this.renderRoot.querySelector<HTMLElement>("ha-card");
        const list = card?.querySelector<HTMLElement>(":scope > .list");
        if (!card) {
            return;
        }
        if (this.layout !== "grid" || this.heightStyle() !== "") {
            card.style.minHeight = "";
            list?.style.removeProperty("max-height");
            return;
        }
        if (!list) {
            // A problem fills the card, so the card is measured without the height it was given the last time.
            card.style.minHeight = "";
            card.style.minHeight = `${wholeRows(card.getBoundingClientRect().height - 0.01)}px`;
            return;
        }
        const rest = this.restHeight(card, list);
        // A scroll height is a whole number, so a list that shows all of its content is measured by its box.
        const tall = (list.scrollHeight > list.clientHeight ? list.scrollHeight : list.getBoundingClientRect().height) + slideLeft(list);
        const fill = filledHeights(rest, tall, listHeight(this.config ?? {}));
        card.style.minHeight = `${fill.card}px`;
        if (fill.list === undefined) {
            list.style.removeProperty("max-height");
        } else {
            list.style.maxHeight = `${fill.list}px`;
        }
    }

    /** The card's inline style: the height it is held to, or the most its lists take while it follows its content. */
    private cardStyle(): string {
        const style = [this.heightStyle() || `--lc-list: ${listHeight(this.config ?? {})}px`];
        if (this.titleButtonsPx) {
            style.push(`--lc-title-buttons: ${this.titleButtonsPx}px`);
        }
        return style.join("; ");
    }

    private cardClass(): string {
        // Without a single icon or tick on the card, the rows give its column up.
        const icons = this.lists.some((list) => list.arranged?.groups.some((group) => group.items.some((item) => item.icon || item.uid)));
        return [
            this.heightStyle() ? "held" : "follows",
            this.sliding && "look-sliding",
            this.narrow && "narrow",
            !icons && "no-icons",
            this.titleButtonsPx && "rows-buttons",
            !this.hasHeader() && "no-header",
            this.lists.some((list, index) => list.within && !this.fits.has(index)) && "fitting",
        ]
            .filter(Boolean)
            .join(" ");
    }

    private text(key: string, values: Record<string, string | number> = {}): string {
        return Object.entries(values).reduce(
            (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
            translate(this.language(), key),
        );
    }

    private language(): string {
        return this.hass?.locale?.language ?? this.hass?.language ?? browserLanguage();
    }

    static get styles(): CSSResultGroup {
        return [
            lookHeader,
            lookMessage,
            lookScroll,
            lookLine,
            lookDialog,
            css`
                /*
                 * A column, so that with a height of its own, given in the options or by the dashboard's grid, the
                 * header keeps its place and the lists scroll in what is left.
                 */
                ha-card {
                    /* ha-card's own transition covers every property, so a change of its height would animate. Only a slide does. */
                    transition: none;
                    box-sizing: border-box;
                    display: flex;
                    flex-direction: column;
                    overflow: hidden;
                    padding: 16px;
                    container-type: inline-size;
                    --lc-warning: var(--warning-color, #ffa600);
                    --lc-highlight: var(--success-color, #43a047);
                }

                /* Under 400 px the card's padding is 12 px, with the scrollbar in its middle. */
                ha-card.narrow {
                    padding: 12px;
                    --look-pad: 12px;
                }

                /* A card with no header has no title to set its lists off, so they stand centred in any room left over. */
                ha-card.no-header {
                    justify-content: center;
                }

                button:focus-visible,
                .src:focus-visible {
                    outline: 2px solid var(--primary-color);
                    outline-offset: 1px;
                }

                /* As wide as the card, so the outline is inside them. */
                .gh .cover:focus-visible,
                button.more.line:focus-visible {
                    outline-offset: -2px;
                    border-radius: 4px;
                }

                /* The line, one row high wherever it is, its padding the shared row's own. */
                ha-card.as-line {
                    display: block;
                    height: 56px;
                    padding: 0;
                }

                .as-line .look-line {
                    position: relative;
                    border-radius: var(--ha-card-border-radius, 12px);
                }

                .as-line .cover {
                    position: absolute;
                    inset: 0;
                    padding: 0;
                    border: 0;
                    border-radius: inherit;
                    background: none;
                    cursor: pointer;
                }

                .as-line .cover:focus-visible {
                    outline-offset: -2px;
                }

                /* What lies over the cover lets its clicks through, but for the tick. */
                .ln {
                    position: relative;
                    flex: 1 1 auto;
                    min-width: 0;
                    display: flex;
                    align-items: center;
                    gap: 10px;
                    pointer-events: none;
                }

                .ln.tone-warning {
                    --look-state: var(--lc-warning);
                }

                .ln.tone-highlight {
                    --look-state: var(--lc-highlight);
                }

                .ln.tone-dimmed > * {
                    opacity: 0.6;
                }

                /* In the row's flow here, not beside an item that may slide. */
                .ln > .acc {
                    position: static;
                    flex: none;
                    height: 32px;
                }

                .ln-tick {
                    flex: none;
                    width: 32px;
                    text-align: center;
                    line-height: 0;
                }

                .ln-tick .tick {
                    margin: 0;
                    pointer-events: auto;
                }

                /* A finger needs more than the ring's 20 px. */
                .ln-tick .tick::before {
                    content: "";
                    position: absolute;
                    inset: -12px;
                }

                .ln-text {
                    flex: 1 1 0;
                    min-width: 0;
                }

                .ln-first {
                    display: flex;
                    align-items: baseline;
                    gap: 10px;
                }

                .ln-title,
                .ln-body {
                    flex: 1 1 0;
                    min-width: 0;
                }

                .ln-title,
                .ln-sub {
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                }

                .ln-title {
                    font-size: 14px;
                    font-weight: 500;
                    line-height: 18px;
                }

                /* With nothing under it, a long title has both lines. */
                .ln-title.alone {
                    display: -webkit-box;
                    -webkit-box-orient: vertical;
                    -webkit-line-clamp: 2;
                    white-space: normal;
                    overflow-wrap: anywhere;
                }

                .done .ln-title,
                .done .ln-body {
                    text-decoration: line-through;
                }

                .ln-sub {
                    font-size: 12px;
                    line-height: 16px;
                    color: var(--secondary-text-color);
                }

                .ln-body {
                    display: -webkit-box;
                    -webkit-box-orient: vertical;
                    -webkit-line-clamp: 2;
                    overflow: hidden;
                    overflow-wrap: anywhere;
                    font-size: 13px;
                    line-height: 18px;
                }

                .ln-empty {
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                    font-size: 13px;
                    line-height: 18px;
                    color: var(--secondary-text-color);
                }

                .ln-end {
                    flex: none;
                    font-size: 12px;
                    line-height: 18px;
                    white-space: nowrap;
                    color: var(--secondary-text-color);
                }

                .ln .when {
                    line-height: inherit;
                }

                .ln-lead,
                .ln-sub.bare {
                    display: none;
                }

                /* Under 280 px of card the title has the first line to itself, the date starts the second, and the count goes. */
                @container (max-width: 277px) {
                    .ln-end {
                        display: none;
                    }

                    .ln-lead {
                        display: inline;
                    }

                    .ln-sub.bare:has(.ln-lead) {
                        display: block;
                    }

                    .ln-first:has(+ .ln-sub .ln-lead) .ln-title.alone {
                        -webkit-line-clamp: 1;
                    }
                }

                .ln-unread {
                    position: relative;
                    flex: none;
                    color: var(--secondary-text-color);
                    --mdc-icon-size: 16px;
                    pointer-events: none;
                }

                /* As wide as the line and as high as the window lets it be. The dialog is its card's frame. */
                .look-dialog {
                    padding: 0;
                    max-height: calc(100dvh - 16px);
                    overflow: auto;
                }

                .look-dialog > * {
                    flex: none;
                    width: 100%;
                }

                :host([in-dialog]) ha-card {
                    --ha-card-border-width: 0;
                    --ha-card-box-shadow: none;
                    --ha-card-background: transparent;
                }

                /* The count beside the title. The header holds it and a to-do list's +, as the + alone would hide what is waiting. */
                .pill {
                    flex: none;
                    font-size: 12px;
                    line-height: 18px;
                    padding: 0 8px;
                    border-radius: 999px;
                    white-space: nowrap;
                    color: var(--secondary-text-color);
                    background: color-mix(in srgb, var(--secondary-text-color) 12%, transparent);
                }

                .pill.tone-warning {
                    color: var(--lc-warning);
                    background: color-mix(in srgb, var(--lc-warning) 15%, transparent);
                }

                .pill.tone-highlight {
                    color: var(--lc-highlight);
                    background: color-mix(in srgb, var(--lc-highlight) 15%, transparent);
                }

                /*
                 * The lists are as tall as their items, and scroll in a card that has less room. The room above them
                 * is a margin, so the scrollbar starts where the first item does. At their start they reach into the
                 * card's padding, so a focus ring there is whole.
                 */
                .list {
                    flex: 0 1 auto;
                    min-height: 0;
                    margin-top: 12px;
                    margin-inline-start: -6px;
                    padding-inline-start: 6px;
                }

                .no-header > .list {
                    margin-top: 0;
                }

                /* The scrollbar starts and ends where the lists' content does: in an item's padding, or at a panel's edge. */
                .list::-webkit-scrollbar-track {
                    margin-block: 6px;
                }

                .list:has(.panel)::-webkit-scrollbar-track {
                    margin-block: 0;
                }

                /* Following its content, the card lets its lists grow to the height the config gives them. */
                .follows > .list {
                    max-height: var(--lc-list);
                }

                /*
                 * The groups are 10 px apart. Each has the room under it, as a group folded away takes its own with it,
                 * and the lists take the last one's back.
                 */
                .list-in {
                    margin-bottom: -10px;
                }

                /* A fold shut at the lists' end takes the margin above it as the last part would, so it adds no height. */
                .list-in > .fold:last-child:not(.open) {
                    margin-top: -10px;
                    margin-bottom: 10px;
                }

                /* A list that shows what fits is out of sight until it has been measured. */
                .fitting > .list {
                    visibility: hidden;
                }

                .list-in > :not(.fold),
                .fold-body > .grp {
                    margin-bottom: 10px;
                }

                /* A named group is a panel, its name the first line, so what belongs to the group is plain to see. */
                .panel {
                    padding: 4px 10px;
                    border-radius: 10px;
                    background: color-mix(in srgb, var(--secondary-text-color) 6%, transparent);
                }

                .gh {
                    display: flex;
                    align-items: center;
                    gap: 8px;
                    box-sizing: border-box;
                    width: 100%;
                    padding: 6px 0;
                    font: inherit;
                    font-size: 14px;
                    font-weight: 600;
                    line-height: 18px;
                    text-align: start;
                    color: var(--primary-text-color);
                    background: none;
                    border: 0;
                    overflow-wrap: anywhere;
                }

                /* A heading that folds is covered by its button, and only what the limit left out is a button over it. */
                .gh.folding {
                    position: relative;
                }

                .gh .cover {
                    position: absolute;
                    inset: 0;
                    padding: 0;
                    border: 0;
                    background: none;
                    cursor: pointer;
                }

                .gh.folding > :not(button) {
                    pointer-events: none;
                }

                .gh .sep {
                    flex: none;
                    margin-inline: -2px;
                    font-size: 12px;
                    font-weight: 400;
                    color: var(--secondary-text-color);
                }

                .gh-name {
                    flex: 1 1 auto;
                    min-width: 0;
                }

                .count {
                    flex: none;
                    font-size: 12px;
                    font-weight: 400;
                    color: var(--secondary-text-color);
                }

                .dot {
                    flex: none;
                    width: 8px;
                    height: 8px;
                    border-radius: 2px;
                    background: var(--secondary-text-color);
                }

                .dot.tone-warning {
                    background: var(--lc-warning);
                }

                .dot.tone-highlight {
                    background: var(--lc-highlight);
                }

                .dot.tone-dimmed {
                    opacity: 0.5;
                }

                /* Points right while what it opens is shut, and turns down as it opens. */
                .chev {
                    flex: none;
                    --mdc-icon-size: 20px;
                    color: var(--secondary-text-color);
                    transition: transform var(--ha-animation-duration-normal, 250ms) ease;
                }

                .gh.open .chev,
                .item.open .act .chev,
                .item.open .tx-row .chev {
                    transform: rotate(90deg);
                }

                .chev.idle {
                    visibility: hidden;
                }

                .item {
                    position: relative;
                    padding: 6px 0;
                }

                /* In a panel a rule stands above each item but the first in sight. */
                .panel .item.ruled::before {
                    content: "";
                    position: absolute;
                    top: 0;
                    left: 0;
                    right: 0;
                    border-top: 1px solid var(--divider-color, rgba(0, 0, 0, 0.12));
                }

                /* An item's text opens from its chevron, a button, and from a click on the text. */
                button.chev {
                    display: grid;
                    margin: 0;
                    padding: 0;
                    border: 0;
                    border-radius: 4px;
                    background: none;
                    cursor: pointer;
                }

                .item.can .tx {
                    cursor: pointer;
                }

                .item.tone-dimmed > * {
                    opacity: 0.6;
                }

                /* An open editor isn't dimmed. The rule is as strong as the one above, so it wins by coming after it. */
                .tone-dimmed > .editor {
                    opacity: 1;
                }

                /* In the timeline the editor is inside the item's body, which an open item leaves undimmed. */
                .tone-dimmed.editing > .body {
                    opacity: 1;
                }

                /* The date and the buttons go to a line of their own when the title has too little room beside them. */
                .line {
                    display: flex;
                    flex-wrap: wrap;
                    justify-content: flex-end;
                    align-items: flex-start;
                    gap: 0 10px;
                    min-height: 24px;
                }

                /* As wide as its icon or tick, so those start where the group's heading does. */
                .ic {
                    flex: none;
                    width: 20px;
                    line-height: 24px;
                    text-align: center;
                    color: var(--state-icon-color);
                    --mdc-icon-size: 20px;
                }

                /* An emoji stands in for an icon, so it is sized as one, not as a text. */
                .emoji {
                    font-size: 17px;
                }

                .no-icons .ic {
                    display: none;
                }

                .no-icons .sub {
                    padding-left: 0;
                }

                .ti {
                    flex: 1 1 130px;
                    min-width: 0;
                    font-weight: 500;
                    line-height: 20px;
                    padding: 2px 0;
                    overflow-wrap: anywhere;
                }

                .inl {
                    font-weight: 400;
                    font-size: 12px;
                    color: var(--secondary-text-color);
                }

                .when {
                    flex: none;
                    font-size: 12px;
                    line-height: 24px;
                    white-space: nowrap;
                    color: var(--secondary-text-color);
                }

                .tone-warning .when {
                    color: var(--lc-warning);
                }

                .tone-highlight .when {
                    color: var(--lc-highlight);
                }

                /* The buttons' icons are smaller than the buttons, so the row is pulled out until the last icon ends where the texts do. */
                .act {
                    flex: none;
                    display: flex;
                    justify-content: flex-end;
                    align-items: center;
                    height: 24px;
                    margin-right: -6px;
                }

                .rows-buttons .line > .act {
                    min-width: var(--lc-title-buttons);
                }

                /* Outside a panel the row ends at the card's padding, where the scrollbar is, so the buttons keep 3 px off it. */
                .grp:not(.panel) .act {
                    margin-right: -3px;
                }

                .grp:not(.panel) .gh > .chev,
                .grp:not(.panel) .tx-row > .chev {
                    margin-right: 3px;
                }

                /* In a narrow card's padding the scrollbar is 2 px nearer. */
                .narrow .grp:not(.panel) .act {
                    margin-right: -1px;
                }

                .narrow .grp:not(.panel) .gh > .chev,
                .narrow .grp:not(.panel) .tx-row > .chev {
                    margin-right: 5px;
                }

                /* A text cut to two lines, with the chevron that opens it at the end of its row. */
                .tx-row {
                    display: flex;
                    align-items: flex-start;
                    gap: 8px;
                }

                .tx-row > .tx {
                    flex: 1 1 auto;
                    min-width: 0;
                }

                /*
                 * The chevron stands between the two lines of the cut text, and stays there once it is open. Moved, not
                 * pushed down, so a row whose text is a single line is no taller for its hidden chevron. Under an
                 * item's pencil it is centred on it, as both are centred 10 px from the text's edge.
                 */
                .tx-row > .chev {
                    position: relative;
                    top: 7px;
                }

                /*
                 * A text that isn't cut keeps its chevron's width, so the texts line up, but not its height. Moved down, it
                 * still counts towards what the list scrolls, and under a one-line text in the last item it reached 1 px past
                 * the list, which then scrolled by that pixel and showed its scrollbar.
                 */
                .tx-row > .chev.idle {
                    height: 0;
                    overflow: hidden;
                }

                /* A round icon button: the header's +, an item's link and pencil, the editor's own. */
                .ibtn {
                    flex: none;
                    display: grid;
                    place-items: center;
                    box-sizing: border-box;
                    width: 32px;
                    height: 32px;
                    margin: 0;
                    padding: 0;
                    border: 0;
                    border-radius: 50%;
                    background: none;
                    color: var(--secondary-text-color);
                    cursor: pointer;
                    --mdc-icon-size: 20px;
                }

                .ibtn ha-icon {
                    display: flex;
                }

                .ibtn:disabled {
                    opacity: 0.35;
                    cursor: default;
                }

                /* On an item's title row, 24 px high, the buttons reach into the item's own padding. */
                .act > .ibtn {
                    margin: -4px 0;
                }

                /* A chevron is as wide as its icon, so it gives back what the row was pulled out by. */
                .act > .chev {
                    margin-right: 6px;
                }

                /* The header's +, its icon ending where the items' buttons' icons do. */
                .hd-add {
                    margin-right: -6px;
                }

                /* The dialog's close button, larger than the others, but no higher a header and its icon at the same edge. */
                .hd-close {
                    width: 40px;
                    height: 40px;
                    margin: -4px -10px -4px 0;
                }

                /* A to-do item's tick: a ring, filled in the highlight colour once done. */
                .tick {
                    position: relative;
                    flex: none;
                    box-sizing: border-box;
                    display: inline-grid;
                    place-items: center;
                    width: 20px;
                    height: 20px;
                    margin: 2px;
                    padding: 0;
                    border: 2px solid var(--secondary-text-color);
                    border-radius: 50%;
                    background: none;
                    color: var(--card-background-color, #fff);
                    font: inherit;
                    vertical-align: top;
                    --mdc-icon-size: 15px;
                    /* The rows' 24 px line height would make the icon's box taller than the ring and sink the check to its bottom. */
                    line-height: 0;
                }

                button.tick {
                    cursor: pointer;
                }

                .ic > .tick {
                    margin: 2px 0;
                }

                .tick ha-icon {
                    display: flex;
                    visibility: hidden;
                }

                .tick.on {
                    border-color: var(--lc-highlight);
                    background: var(--lc-highlight);
                }

                .tick.on ha-icon {
                    visibility: visible;
                }

                /* In the timeline the tick is before the title, in its line's height. */
                .timeline .ti .tick {
                    margin: -2px 8px -2px 0;
                }

                .done .ti {
                    text-decoration: line-through;
                }

                @media (hover: hover) {
                    .as-line .cover:hover {
                        background: color-mix(in srgb, var(--secondary-text-color) 12%, transparent);
                    }
                    .ibtn:hover:not(:disabled) {
                        background: color-mix(in srgb, var(--secondary-text-color) 12%, transparent);
                        color: var(--primary-text-color);
                    }
                    button.more:hover,
                    .gh.folding:has(.cover:hover) .chev,
                    button.chev:hover,
                    .item.can .tx:hover,
                    .item.can:has(button.chev:hover) .tx,
                    .item.can:has(.tx:hover) button.chev {
                        color: var(--primary-text-color);
                    }
                    /* What a click would do: a checkmark in an empty ring, a ticked one's fill gone grey */
                    button.tick:not(.on):not([quiet]):hover {
                        border-color: var(--primary-text-color);
                        color: var(--primary-text-color);
                    }
                    button.tick:not(.on):not([quiet]):hover ha-icon {
                        visibility: visible;
                    }
                    button.tick.on:not([quiet]):hover {
                        border-color: var(--secondary-text-color);
                        background: var(--secondary-text-color);
                    }
                    .tbtn:not(.fill):not(:disabled):hover,
                    .clear:hover {
                        text-decoration: underline;
                    }
                    .tbtn.fill:not(:disabled):hover {
                        filter: brightness(1.1);
                    }
                }

                /* The editor, under an item's title, or at the top of the list for a new item. */
                .editor {
                    position: relative;
                    display: flex;
                    flex-direction: column;
                    gap: 10px;
                    padding: 8px 0 6px 30px;
                }

                .timeline .editor,
                .no-icons .editor {
                    padding-left: 0;
                }

                .item.new {
                    padding-top: 0;
                }

                .field {
                    display: flex;
                    flex-direction: column;
                    gap: 3px;
                    min-width: 0;
                    font-size: 11px;
                    color: var(--secondary-text-color);
                }

                .field input,
                .field textarea {
                    box-sizing: border-box;
                    width: 100%;
                    min-width: 0;
                    padding: 7px 10px;
                    font: inherit;
                    font-size: 14px;
                    color: var(--primary-text-color);
                    background: var(--input-fill-color, color-mix(in srgb, var(--primary-text-color) 6%, transparent));
                    border: 0;
                    border-bottom: 1px solid var(--secondary-text-color);
                    border-radius: 4px 4px 0 0;
                    outline: none;
                    color-scheme: inherit;
                }

                .field input:focus,
                .field textarea:focus {
                    border-bottom: 2px solid var(--primary-color);
                    padding-bottom: 6px;
                }

                .field textarea {
                    resize: vertical;
                    line-height: 18px;
                }

                .when-row {
                    display: flex;
                    align-items: flex-end;
                    gap: 8px;
                }

                .when-row .grow {
                    flex: 1 1 auto;
                }

                .when-row .ibtn {
                    margin-bottom: 2px;
                }

                .failed {
                    font-size: 13px;
                    color: var(--error-color, #db4437);
                }

                .btns {
                    display: flex;
                    flex-wrap: wrap;
                    align-items: center;
                    gap: 4px;
                }

                .btns .sp {
                    flex: 1 1 auto;
                }

                .tbtn {
                    display: inline-flex;
                    align-items: center;
                    gap: 4px;
                    padding: 6px 12px;
                    font: inherit;
                    font-size: 14px;
                    font-weight: 500;
                    color: var(--primary-color);
                    background: none;
                    border: 0;
                    border-radius: 16px;
                    cursor: pointer;
                    --mdc-icon-size: 18px;
                }

                .tbtn.fill {
                    color: var(--text-primary-color, #fff);
                    background: var(--primary-color);
                }

                .tbtn:disabled {
                    opacity: 0.5;
                    cursor: default;
                }

                .tbtn.del {
                    padding-left: 0;
                    color: var(--error-color, #db4437);
                }

                /* "Delete done", beside the done group's heading or on a row of its own, and its question. */
                .clear {
                    flex: none;
                    padding: 0;
                    font: inherit;
                    font-size: 12px;
                    font-weight: 400;
                    color: var(--primary-color);
                    background: none;
                    border: 0;
                    cursor: pointer;
                }

                .clear.del {
                    font-weight: 500;
                    color: var(--error-color, #db4437);
                }

                .asking {
                    flex: none;
                    display: flex;
                    gap: 10px;
                    font-size: 12px;
                    font-weight: 400;
                }

                .clear-row {
                    display: flex;
                    justify-content: flex-end;
                    padding: 2px 0 6px;
                }

                .sub {
                    padding: 0 0 0 30px;
                }

                .lb {
                    font-size: 12px;
                    line-height: 16px;
                    color: var(--secondary-text-color);
                    overflow-wrap: anywhere;
                }

                .tx {
                    font-size: 13px;
                    line-height: 18px;
                    color: var(--secondary-text-color);
                    overflow-wrap: anywhere;
                }

                .tx.clamp {
                    display: -webkit-box;
                    -webkit-line-clamp: 2;
                    -webkit-box-orient: vertical;
                    overflow: hidden;
                }

                /* The timeline: a date badge before each item. */
                /* A badge starts 6 px down its item, so the group's name gives 2 px of the room under it up. */
                .grp:has(.item.timeline) > .gh {
                    padding-bottom: 4px;
                }

                .item.timeline {
                    display: flex;
                    align-items: flex-start;
                    gap: 12px;
                    padding-top: 0;
                    padding-bottom: 0;
                }

                /*
                 * The line beside an item, in its list's or calendar's colour. In rows it stands at the item's start,
                 * with 12 px to the icon or title, and only an item with a colour has one. In the timeline it stands
                 * 12 px from the badge and from the text, as tall as the badge. It is placed absolutely, as a line
                 * stretched by the item would be measured at the item's height while a fold slides.
                 */
                .acc {
                    position: absolute;
                    width: 2px;
                    border-radius: 999px;
                    background: var(--lc-acc, var(--primary-color));
                    pointer-events: none;
                }

                .item.rows.lined {
                    padding-left: 14px;
                }

                .item.rows > .acc {
                    left: 0;
                    top: 8px;
                    bottom: 8px;
                }

                .item.timeline > .body {
                    margin-left: 14px;
                }

                .badge > .acc {
                    left: calc(100% + 12px);
                    top: 0;
                    bottom: 0;
                }

                .badge {
                    flex: none;
                    position: relative;
                    width: 52px;
                    /* Whole pixels, as its lines alone come to a fraction less, and the items beside a title alone would end a fraction short. */
                    min-height: 36px;
                    box-sizing: border-box;
                    margin: 6px 0;
                    text-align: center;
                    border-radius: 6px;
                    padding: 4px 0 3px;
                    line-height: 1.15;
                    box-shadow: inset 0 0 0 1px var(--divider-color, rgba(0, 0, 0, 0.12));
                }

                .tone-warning .badge {
                    box-shadow: inset 0 0 0 1.5px var(--lc-warning);
                }

                .tone-highlight .badge {
                    box-shadow: inset 0 0 0 1.5px var(--lc-highlight);
                }

                .day {
                    font-size: 14px;
                    font-weight: 500;
                    white-space: nowrap;
                }

                .end {
                    font-size: 12px;
                    font-weight: 500;
                    line-height: 1.25;
                    white-space: nowrap;
                }

                .month,
                .year {
                    font-size: 11px;
                    text-transform: uppercase;
                    letter-spacing: 0.04em;
                    color: var(--secondary-text-color);
                }

                /* A year is shown only when it isn't this one, and stands out, so a date a year old isn't read as this year's. */
                .year {
                    color: var(--lc-warning);
                }

                /*
                 * The title and the line under it stand centred against a badge of two lines, 36 px tall from 6 px down,
                 * so an item of one or two lines is 48 px tall, whatever its second line is, and the badges stand at
                 * even gaps. Anything more flows on below them. A title alone is centred against the badge by itself,
                 * as is a title with its text folded away. A description's line is 2 px taller than a time's, so the
                 * pair starts a pixel higher.
                 */
                .body {
                    flex: 1 1 auto;
                    min-width: 0;
                    padding: 6px 0;
                }

                .timeline .body:has(> .ti:only-child),
                .timeline .body:has(> .ti + .fold:not(.open):last-child) {
                    padding-top: 14px;
                }

                .timeline .body:has(> .ti + .tx) {
                    padding-top: 5px;
                    padding-bottom: 5px;
                }

                /*
                 * A description's lines are 17 px in the timeline, a one-line one still 18, so an item with two of them is
                 * 64 px, a row's step, and an item of one is the 48 of the rest. At 66 px, five such items missed a card
                 * held to seven rows by 3 px, which left the card nearly a row empty under the four that fit.
                 */
                .timeline .tx {
                    min-height: 18px;
                    line-height: 17px;
                }

                .timeline .ti {
                    padding: 0;
                }

                .ti-icon {
                    margin-right: 5px;
                    --mdc-icon-size: 18px;
                    color: var(--state-icon-color);
                }

                .timeline .act {
                    margin-top: 12px;
                }

                .timeline .lb .when {
                    line-height: inherit;
                }

                .unread {
                    display: flex;
                    align-items: center;
                    gap: 4px;
                    font-size: 12px;
                    line-height: 20px;
                    color: var(--secondary-text-color);
                    --mdc-icon-size: 16px;
                }

                .unread > ha-icon {
                    flex: none;
                    display: flex;
                }

                /* Under a list's name it has the room an item has. */
                .grp .look-message {
                    padding: 3px 0 6px;
                }

                /* The row of what the limit leaves out is a button that opens it. Under panels it starts where their texts do. */
                button.more {
                    display: block;
                    width: 100%;
                    padding: 2px 0;
                    border: 0;
                    background: none;
                    font: inherit;
                    font-size: 12px;
                    line-height: 16px;
                    text-align: start;
                    color: var(--secondary-text-color);
                    cursor: pointer;
                }

                /* On a heading's row it is as wide as its text, its own height reaching into the row's padding. */
                button.more.head {
                    flex: none;
                    position: relative;
                    width: auto;
                    margin: -5px 0;
                    padding: 6px 0;
                    font-weight: 400;
                    white-space: nowrap;
                }

                .fold {
                    display: grid;
                    grid-template-rows: 0fr;
                    min-width: 0;
                    transition: grid-template-rows var(--ha-animation-duration-normal, 250ms) ease;
                }

                .fold.open {
                    grid-template-rows: 1fr;
                }

                /* It clips what slides, so it reaches as far as a button's ground and a focus ring do. */
                .fold-in {
                    min-height: 0;
                    overflow: hidden;
                    margin-inline: -6px;
                    padding-inline: 6px;
                }

                /* In a narrow card there are only 4 px before the scrollbar, and reaching past them would scroll sideways. */
                .narrow .fold-in:not(.panel *) {
                    margin-inline-end: -4px;
                    padding-inline-end: 4px;
                }

                /* Held to a height, the texts keep to one line and the lists scroll, measured the same whether they do or not. */
                .held .ti,
                .held .lb,
                .held .gh-name {
                    white-space: nowrap;
                    overflow: hidden;
                    text-overflow: ellipsis;
                }

                .held .line {
                    flex-wrap: nowrap;
                }

                .held .ti {
                    flex-basis: 0;
                }

                /* The card slides to its new height with the fold that changes it. */
                ha-card.look-sliding {
                    transition: min-height var(--ha-animation-duration-normal, 250ms) ease;
                }

                @media (prefers-reduced-motion: reduce) {
                    .fold,
                    .chev,
                    ha-card.look-sliding {
                        transition: none;
                    }
                }
            `,
            fadeStyles,
        ];
    }
}

// Registered only once, as another copy of the card may already be loaded.
if (!customElements.get("lists-card")) {
    customElements.define("lists-card", ListsCard);
    console.info(
        `%c  LISTS-CARD \n%c  ${CARD_VERSION}    `,
        "color: orange; font-weight: bold; background: black",
        "color: white; font-weight: bold; background: dimgray",
    );
    const registry = window as unknown as { customCards?: CardRegistration[] };
    registry.customCards = registry.customCards ?? [];
    registry.customCards.push({
        type: "lists-card",
        name: translate(browserLanguage(), "common.name"),
        description: translate(browserLanguage(), "common.description"),
        documentationURL: "https://github.com/jesmak/lists-card",
        preview: true,
    });
}

declare global {
    interface HTMLElementTagNameMap {
        "lists-card": ListsCard;
    }
}
