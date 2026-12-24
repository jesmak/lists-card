import { afterEach, describe, expect, it, vi } from "vitest";

import type { HassEntity, HomeAssistant } from "../src/hass";
import "../src/lists-card";
import type { ListsCard } from "../src/lists-card";
import type { ListsCardConfig } from "../src/types";

/** A day `offset` days from today, as the browser's zone has it, which is the zone the card goes by here. */
function day(offset: number): string {
    const date = new Date();
    date.setDate(date.getDate() + offset);
    const two = (n: number) => String(n).padStart(2, "0");
    return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

function sensor(entityId: string, name: string, attributes: Record<string, unknown>): HassEntity {
    return { entity_id: entityId, state: "0", last_changed: "", attributes: { friendly_name: name, ...attributes } };
}

const chores = sensor("sensor.chores", "Chores", {
    tasks: [
        { title: "Water the plants", due: day(-3), who: "Matti", icon: "🌿" },
        { title: "Dishes", due: day(0), who: "Maija", icon: "mdi:silverware" },
        { title: "Laundry", due: day(2), who: "Matti" },
    ],
});

const notices = sensor("sensor.notices", "Notices", {
    entries: [
        { title: "Road works", start: day(-1), end: day(1), text: "<p>The bridge is closed.</p>", link: "https://example.com/works" },
        { title: "Market day", start: day(5), text: "Stalls on the square.", link: "javascript:alert(1)" },
    ],
});

const hassWith = (...states: HassEntity[]): HomeAssistant => ({
    states: Object.fromEntries(states.map((s) => [s.entity_id, s])),
    language: "en",
});

const CHORES = { entity: "sensor.chores", attribute: "tasks", fields: { start: "due", label: "who" } };

async function card(hass: HomeAssistant, config: Partial<ListsCardConfig>): Promise<ListsCard> {
    const element = document.createElement("lists-card") as ListsCard;
    element.setConfig({ type: "custom:lists-card", lists: [], ...config });
    element.hass = hass;
    document.body.append(element);
    await element.updateComplete;
    return element;
}

const texts = (element: ListsCard, selector: string) =>
    [...element.shadowRoot!.querySelectorAll(selector)].map((e) => e.textContent!.replace(/\s+/g, " ").trim());

/** A message's text, and the IDs in its popup. */
const MESSAGE = ".look-message-words, .look-ids > div";

afterEach(() => {
    document.body.replaceChildren();
    vi.useRealTimers();
});

describe("the line", () => {
    const line = (lists: unknown[], extra: Record<string, unknown> = {}) =>
        ({ layout: "line", lists, ...extra }) as Partial<ListsCardConfig>;
    const LATE = { ...CHORES, before: { tone: "warning", farthest_first: true } };

    it("shows the list's first item alone, with its date, its label and how many others wait", async () => {
        const element = await card(hassWith(chores), line([LATE]));
        expect(texts(element, ".ln-title")).toEqual(["Water the plants"]);
        expect(texts(element, ".ln-end")).toEqual(["3 days ago · +2"]);
        expect(texts(element, ".ln-sub")).toEqual(["3 days ago · Matti"]);
        expect(element.shadowRoot!.querySelector(".ln")!.classList.contains("tone-warning")).toBe(true);
        expect(element.getGridOptions()).toMatchObject({ rows: 1, min_rows: 1, max_rows: 1 });
    });

    it("starts a list grouped by month with what is nearest, and keeps to the list's days and its limit for the past", async () => {
        const entries = [
            { title: "Long gone", start: day(-70) },
            { title: "Yesterday", start: day(-1) },
            { title: "Tomorrow", start: day(1) },
        ];
        const hass = hassWith(sensor("sensor.events", "Events", { entries }));
        const list = { entity: "sensor.events", attribute: "entries", group: "month" };
        expect(texts(await card(hass, line([list])), ".ln-title")).toEqual(["Yesterday"]);
        for (const none of [{ before: { days: 0 } }, { past_limit: 0 }]) {
            const element = await card(hass, line([{ ...list, ...none }]));
            expect(texts(element, ".ln-title")).toEqual(["Tomorrow"]);
            expect(texts(element, ".ln-end")).toEqual(["tomorrow"]);
        }
    });

    it("says nothing of the others when the list hides what it leaves out", async () => {
        const element = await card(hassWith(chores), line([{ ...LATE, limit: 1, hide_more: true }]));
        expect(texts(element, ".ln-end")).toEqual(["3 days ago"]);
    });

    it("leaves the title out only for an item that has a text", async () => {
        const list = { entity: "sensor.notices", attribute: "entries" };
        const element = await card(hassWith(notices, chores), line([list], { show_item_title: false }));
        expect(texts(element, ".ln-title")).toEqual([]);
        expect(texts(element, ".ln-body")[0]).toContain("The bridge is closed.");
        const bare = await card(hassWith(chores), line([CHORES], { show_item_title: false }));
        expect(texts(bare, ".ln-title")).toEqual(["Water the plants"]);
    });

    it("takes the first list that has something, marks one that can't be read, and says so when none has or can", async () => {
        const empty = sensor("sensor.empty", "Empty", { tasks: [] });
        const none = { entity: "sensor.empty", attribute: "tasks" };
        const gone = { entity: "sensor.gone", attribute: "tasks" };
        const some = await card(hassWith(chores, empty), line([none, gone, CHORES]));
        expect(texts(some, ".ln-title")).toEqual(["Water the plants"]);
        expect(some.shadowRoot!.querySelector(".ln-unread")).not.toBeNull();
        expect(some.shadowRoot!.querySelector(".cover")!.getAttribute("aria-label")).toContain("One list can't be read");
        expect(texts(await card(hassWith(empty), line([none])), ".ln-empty")).toEqual(["Nothing on the list"]);
        expect(texts(await card(hassWith(), line([gone, gone])), ".look-message-words")).toEqual(["List not found"]);
    });

    it("opens the whole card in the layout set for it, without the options that are the line's own", async () => {
        const element = await card(hassWith(chores), line([CHORES], { popup_layout: "timeline", rows: 3, grid_options: { rows: 1 } }));
        const dialog = element.shadowRoot!.querySelector("dialog")!;
        element.shadowRoot!.querySelector<HTMLButtonElement>(".cover")!.click();
        const whole = dialog.querySelector("lists-card") as ListsCard;
        await whole.updateComplete;
        expect(dialog.open).toBe(true);
        expect(whole.shadowRoot!.querySelectorAll(".item.timeline")).toHaveLength(3);
        expect(whole.shadowRoot!.querySelector("ha-card")!.className).toContain("follows");
        whole.shadowRoot!.querySelector<HTMLButtonElement>(".hd-close")!.click();
        expect(dialog.open).toBe(false);
        expect(dialog.childElementCount).toBe(0);
    });

    /** Home Assistant with a to-do list and calendars, whose answers a test sends itself. */
    function subscribing(...entities: string[]) {
        const send = new Map<string, (message: unknown) => void>();
        const hass: HomeAssistant = {
            ...hassWith(chores, ...entities.map((entity) => sensor(entity, entity, { supported_features: 127 }))),
            connection: {
                subscribeMessage: async <T>(callback: (message: T) => void, message: Record<string, unknown>) => {
                    if (message.entity_id === "calendar.gone") {
                        throw new Error("Unknown entity");
                    }
                    send.set(message.entity_id as string, callback as (message: unknown) => void);
                    return async () => undefined;
                },
            },
            callService: vi.fn(async () => undefined),
        };
        return { hass, send };
    }

    const TODOS = [
        { uid: "a", summary: "Dishes", status: "needs_action" },
        { uid: "b", summary: "Laundry", status: "needs_action" },
    ];

    it("keeps the dialog open when the list can't be read for a moment", async () => {
        const element = await card(hassWith(chores), line([CHORES]));
        const dialog = element.shadowRoot!.querySelector("dialog")!;
        element.shadowRoot!.querySelector<HTMLButtonElement>(".cover")!.click();
        for (const hass of [hassWith(), hassWith(chores)]) {
            element.hass = hass;
            await element.updateComplete;
            expect(element.shadowRoot!.querySelector("dialog")).toBe(dialog);
            expect(dialog.open).toBe(true);
            expect(dialog.childElementCount).toBe(1);
        }
    });

    it("counts the calendars that can't be read as calendars", async () => {
        const { hass, send } = subscribing("calendar.home", "calendar.gone");
        const element = await card(hass, line([{ entity: "calendar.home", entities: ["calendar.gone"] }]));
        send.get("calendar.home")!({ events: [{ summary: "Dentist", start: day(1), end: day(2), uid: "d" }] });
        await new Promise((resolve) => setTimeout(resolve));
        await element.updateComplete;
        expect(texts(element, ".ln-title")).toEqual(["Dentist"]);
        expect(element.shadowRoot!.querySelector(".cover")!.getAttribute("aria-label")).toContain("One calendar can't be read");
    });

    it("says that a list is empty in the words of one that could be read", async () => {
        const gone = { entity: "sensor.gone", attribute: "tasks", empty: "No chores" };
        const none = { entity: "sensor.empty", attribute: "tasks", empty: "No notices" };
        const element = await card(hassWith(sensor("sensor.empty", "Empty", { tasks: [] })), line([gone, none]));
        expect(texts(element, ".ln-empty")).toEqual(["No notices"]);
    });

    it("gives an event that ends at midnight its start, and one that goes on past it both its days", async () => {
        const shown = async (end: string) => {
            const entries = [{ title: "Concert", start: `${day(3)}T22:00:00`, end: `${day(4)}T${end}` }];
            const element = await card(
                hassWith(sensor("sensor.events", "Events", { entries })),
                line([{ entity: "sensor.events", attribute: "entries" }]),
            );
            return texts(element, ".ln-end")[0];
        };
        expect(await shown("00:00:00")).toContain("10:00");
        expect(await shown("01:00:00")).not.toContain("10:00");
    });

    it("shows nothing of the lists after one that is still loading", async () => {
        const { hass, send } = subscribing("todo.home");
        const element = await card(hass, line([{ entity: "todo.home" }, CHORES]));
        expect(texts(element, ".ln-title")).toEqual([]);
        send.get("todo.home")!({ items: [] });
        await element.updateComplete;
        expect(texts(element, ".ln-title")).toEqual(["Water the plants"]);
    });

    it("strikes a ticked item through before the next one takes its place, and has no tick when nothing may be edited", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const { hass, send } = subscribing("todo.home");
        const element = await card(hass, line([{ entity: "todo.home" }]));
        send.get("todo.home")!({ items: TODOS });
        await element.updateComplete;
        element.shadowRoot!.querySelector<HTMLElement>(".ln-tick .tick")!.click();
        send.get("todo.home")!({ items: [{ ...TODOS[0], status: "completed" }, TODOS[1]] });
        await element.updateComplete;
        expect(element.shadowRoot!.querySelector("dialog")!.open).toBe(false);
        expect(texts(element, ".ln.done .ln-title")).toEqual(["Dishes"]);
        vi.advanceTimersByTime(1000);
        await element.updateComplete;
        expect(texts(element, ".ln:not(.done) .ln-title")).toEqual(["Laundry"]);

        element.setConfig({ type: "custom:lists-card", ...line([{ entity: "todo.home" }], { editing: "none" }) } as ListsCardConfig);
        await element.updateComplete;
        expect(texts(element, ".ln-title")).toEqual(["Laundry"]);
        expect(element.shadowRoot!.querySelector(".tick")).toBeNull();
    });

    it("leaves the dialog open when Escape closes an item's editor in it", async () => {
        const { hass, send } = subscribing("todo.home");
        const element = await card(hass, line([{ entity: "todo.home" }]));
        send.get("todo.home")!({ items: TODOS });
        await element.updateComplete;
        element.shadowRoot!.querySelector<HTMLButtonElement>(".cover")!.click();
        const whole = element.shadowRoot!.querySelector("dialog lists-card") as ListsCard;
        await whole.updateComplete;
        send.get("todo.home")!({ items: TODOS });
        await whole.updateComplete;
        whole.shadowRoot!.querySelector<HTMLButtonElement>(".pen")!.click();
        await whole.updateComplete;
        const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
        whole.shadowRoot!.querySelector(".editor .f-title")!.dispatchEvent(escape);
        await whole.updateComplete;
        expect(whole.shadowRoot!.querySelector(".editor")).toBeNull();
        // The browser closes the dialog on an Escape that nobody has claimed.
        expect(escape.defaultPrevented).toBe(true);
    });

    const today = (time: string) => `${day(0)}T${time}:00`;
    const MEETINGS = [
        { title: "Morning", start: today("08:00"), end: today("09:00") },
        { title: "Afternoon", start: today("14:00"), end: today("15:00") },
    ];
    const meetings = { entity: "sensor.events", attribute: "entries" };

    it("moves on when an event ends, and back to the first once they all have", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now: new Date(today("08:59")) });
        const element = await card(hassWith(sensor("sensor.events", "Events", { entries: MEETINGS })), line([meetings]));
        expect([texts(element, ".ln-title"), texts(element, ".ln-end")]).toEqual([["Morning"], ["today 8:00 AM · +1"]]);
        vi.advanceTimersByTime(60_000);
        await element.updateComplete;
        expect([texts(element, ".ln-title"), texts(element, ".ln-end")]).toEqual([["Afternoon"], ["today 2:00 PM"]]);
        vi.setSystemTime(new Date(today("15:00")));
        vi.advanceTimersByTime(60_000);
        await element.updateComplete;
        expect([texts(element, ".ln-title"), texts(element, ".ln-end")]).toEqual([["Morning"], ["today 8:00 AM"]]);
    });

    it("keeps to what is late, and to an item with one date only, however long ago it was", async () => {
        vi.useFakeTimers({ toFake: ["Date"], now: new Date(today("12:00")) });
        const late = sensor("sensor.events", "Events", { entries: MEETINGS });
        expect(texts(await card(hassWith(late), line([{ ...meetings, before: { tone: "warning" } }])), ".ln-title")).toEqual(["Morning"]);
        const due = sensor("sensor.events", "Events", { entries: [{ title: "Due", start: today("08:00") }, MEETINGS[1]] });
        expect(texts(await card(hassWith(due), line([meetings])), ".ln-title")).toEqual(["Due"]);
    });

    it("closes the dialog on a click outside it, but not when the press began inside", async () => {
        const element = await card(hassWith(chores), line([CHORES]));
        const dialog = element.shadowRoot!.querySelector("dialog")!;
        element.shadowRoot!.querySelector<HTMLButtonElement>(".cover")!.click();
        dialog.getBoundingClientRect = () => new DOMRect(100, 100, 300, 200);
        const [inside, outside] = [
            { clientX: 200, clientY: 150 },
            { clientX: 600, clientY: 150 },
        ];
        const press = (from: MouseEventInit, to: MouseEventInit) => {
            dialog.dispatchEvent(new MouseEvent("pointerdown", from));
            dialog.dispatchEvent(new MouseEvent("click", to));
        };
        press(inside, inside);
        press(inside, outside);
        expect(dialog.open).toBe(true);
        press(outside, outside);
        expect(dialog.open).toBe(false);
    });

    it("closes the dialog when the card is taken off the page", async () => {
        const element = await card(hassWith(chores), line([CHORES]));
        const dialog = element.shadowRoot!.querySelector("dialog")!;
        element.shadowRoot!.querySelector<HTMLButtonElement>(".cover")!.click();
        expect(dialog.open).toBe(true);
        element.remove();
        expect(dialog.open).toBe(false);
        expect(dialog.childElementCount).toBe(0);
    });

    it("takes any rows and height, which it doesn't use", () => {
        const element = document.createElement("lists-card") as ListsCard;
        for (const extra of [{ rows: 1 }, { height: 56 }]) {
            expect(() => element.setConfig({ type: "custom:lists-card", ...line([CHORES], extra) } as ListsCardConfig)).not.toThrow();
        }
    });

    it("refuses a popup layout that isn't one, and a quoted switch", () => {
        const element = document.createElement("lists-card") as ListsCard;
        for (const extra of [{ popup_layout: "line" }, { show_item_title: "false" }]) {
            expect(() => element.setConfig({ type: "custom:lists-card", lists: [], ...extra } as never)).toThrow();
        }
    });
});

describe("one list", () => {
    it("is grouped by time under the buckets' names, with their tones", async () => {
        const element = await card(hassWith(chores), {
            title: "Home",
            lists: [{ ...CHORES, before: { name: "Late", tone: "warning" }, now: { name: "Today", tone: "highlight" } }],
        });
        expect(texts(element, ".gh")).toEqual(["Late", "Today", "Coming"]);
        expect(texts(element, ".ti")).toEqual(["Water the plants", "Dishes", "Laundry"]);
        expect(texts(element, ".lb")).toEqual(["Matti", "Maija", "Matti"]);
        expect([...element.shadowRoot!.querySelectorAll(".item")].map((e) => e.className)).toEqual([
            "item rows tone-warning",
            "item rows tone-highlight",
            "item rows tone-plain",
        ]);
        // The first group's tone says it matters, so the pill counts it by name.
        expect(texts(element, ".pill")).toEqual(["1 late"]);
    });

    it("shows an icon's name as an icon and anything else as text", async () => {
        const element = await card(hassWith(chores), { lists: [CHORES] });
        expect(element.shadowRoot!.querySelector(".ic ha-icon")?.getAttribute("icon")).toBe("mdi:silverware");
        expect(texts(element, ".ic .emoji")).toEqual(["🌿"]);
    });

    it("draws its named groups as panels, as headings only, or as panels when there are several", async () => {
        const panels = async (look: string | undefined, list: Record<string, unknown> = {}) => {
            const element = await card(hassWith(chores), { group_look: look, lists: [{ ...CHORES, ...list }] } as never);
            return element.shadowRoot!.querySelectorAll(".grp.panel").length;
        };
        const one = { limit: 1, hide_more: true };
        expect(await panels(undefined)).toBe(3);
        expect(await panels("plain")).toBe(0);
        expect(await panels("auto")).toBe(3);
        expect(await panels("panel", one)).toBe(1);
        expect(await panels("auto", one)).toBe(0);
    });

    it("has no headings when not grouped, and counts its items beside the title", async () => {
        const element = await card(hassWith(chores), { title: "Home", lists: [{ ...CHORES, group: "none" }] });
        expect(texts(element, ".gh")).toEqual([]);
        expect(texts(element, ".pill")).toEqual(["3"]);
    });

    it("keeps a list that shows what fits out of sight until it is measured, then cuts it to the count", async () => {
        const fitting = { ...CHORES, limit: "fit" as const };
        const element = await card(hassWith(chores), { lists: [fitting] });
        const shown = async (count: number) => {
            (element as unknown as { fits: Map<number, number> }).fits = new Map([[0, count]]);
            await element.updateComplete;
            return texts(element, ".ti").filter((title) => !texts(element, ".fold:not(.open) .ti").includes(title));
        };
        // happy-dom lays nothing out, so the card never measures, and the counts are set as its measuring would.
        expect(element.shadowRoot!.querySelector("ha-card.fitting")).not.toBeNull();
        expect(await shown(1)).toEqual(["Water the plants"]);
        expect(element.shadowRoot!.querySelector("ha-card.fitting")).toBeNull();
        // The groups left out whole have no heading in sight, and one line at the list's end stands for them.
        expect(texts(element, ".gh-name").filter((name) => !texts(element, ".fold:not(.open) .gh-name").includes(name))).toHaveLength(1);
        expect(texts(element, ".list-in > .more.line")).toEqual(["+ 2 more"]);
        element.shadowRoot!.querySelector<HTMLButtonElement>(".list-in > .more.line")!.click();
        await element.updateComplete;
        expect(texts(element, ".fold:not(.open) .ti")).toEqual([]);
        expect(await shown(3)).toEqual(["Water the plants", "Dishes", "Laundry"]);
        expect(texts(element, ".more")).toEqual([]);
        // A list that is only its first items says nothing of the rest, and counts beside the title only those in
        // sight that aren't over, one of the two.
        element.setConfig({ type: "custom:lists-card", title: "Home", lists: [{ ...fitting, hide_more: true }] });
        expect(await shown(2)).toEqual(["Water the plants", "Dishes"]);
        expect(texts(element, ".more")).toEqual([]);
        expect(texts(element, ".pill")).toEqual(["1"]);
    });

    it("refuses a quoted hide_scrollbar and a number as a title or an icon", () => {
        const element = document.createElement("lists-card") as ListsCard;
        for (const extra of [{ hide_scrollbar: "false" }, { title: 5 }, { icon: 5 }]) {
            expect(() => element.setConfig({ type: "custom:lists-card", lists: [], ...extra } as never)).toThrow();
        }
        expect(() => element.setConfig({ type: "custom:lists-card", lists: [], hide_scrollbar: true, title: "" })).not.toThrow();
    });

    it("says how many items its limit left out, slides them open on a tap and shut on another", async () => {
        const element = await card(hassWith(chores), { lists: [{ ...CHORES, group: "none" as const, limit: 1 }] });
        // What the limit leaves out is drawn folded away, so it can slide open.
        const inSight = () => texts(element, ".fold:not(.open) .ti");
        expect(texts(element, ".ti")).toEqual(["Water the plants", "Dishes", "Laundry"]);
        expect(inSight()).toEqual(["Dishes", "Laundry"]);
        expect(element.shadowRoot!.querySelectorAll(".fold.extra[inert]")).toHaveLength(2);
        // Without a heading the button is a line under the items.
        expect(texts(element, ".more.line")).toEqual(["+ 2 more"]);
        element.shadowRoot!.querySelector<HTMLButtonElement>("button.more")!.click();
        await element.updateComplete;
        expect(inSight()).toEqual([]);
        expect(texts(element, ".more")).toEqual(["Show less"]);
        element.shadowRoot!.querySelector<HTMLButtonElement>("button.more")!.click();
        await element.updateComplete;
        expect(inSight()).toEqual(["Dishes", "Laundry"]);
    });

    it("says on each group's heading what the limit left out of that group, and opens only that", async () => {
        // The limit keeps the first two items: the late one and today's first. Today's second and the coming one are left out.
        const tasks = sensor("sensor.chores", "Chores", {
            tasks: [
                { title: "Water the plants", due: day(-3) },
                { title: "Dishes", due: day(0) },
                { title: "Sweep", due: day(0) },
                { title: "Laundry", due: day(2) },
            ],
        });
        const element = await card(hassWith(tasks), { lists: [{ ...CHORES, limit: 2 }] });
        const inSight = () => texts(element, ".fold:not(.open) .ti");
        // A group left out whole still has its heading, which says how many it has.
        expect(texts(element, ".gh")).toEqual(["Earlier", "Now + 1 more", "Coming + 1 more"]);
        expect(element.shadowRoot!.querySelector(".more.line")).toBeNull();
        expect(inSight()).toEqual(["Sweep", "Laundry"]);
        element.shadowRoot!.querySelectorAll<HTMLButtonElement>("button.more")[1].click();
        await element.updateComplete;
        expect(inSight()).toEqual(["Sweep"]);
        expect(texts(element, ".gh")).toEqual(["Earlier", "Now + 1 more", "Coming Show less"]);
    });

    it("has a dot on a folding heading between what the limit left out and the group's count", async () => {
        const element = await card(hassWith(chores), { headings: "fold", lists: [{ ...CHORES, limit: 1 }] });
        expect(texts(element, ".gh")).toEqual(["Earlier 1", "Now + 1 more · 1", "Coming + 1 more · 1"]);
        element.shadowRoot!.querySelector<HTMLButtonElement>("button.more")!.click();
        await element.updateComplete;
        const now = element.shadowRoot!.querySelectorAll(".gh.folding")[1];
        expect(now.textContent!.replace(/\s+/g, " ").trim()).toBe("Now Show less · 1");
        // The button over the heading opened the items and left the group's own fold alone.
        const cover = now.querySelector<HTMLButtonElement>("button.cover")!;
        expect(cover.getAttribute("aria-expanded")).toBe("true");
        expect(now.nextElementSibling!.hasAttribute("inert")).toBe(false);
        // A group folded shut has nothing to open, so its heading is only its name and count.
        cover.click();
        await element.updateComplete;
        expect(now.textContent!.replace(/\s+/g, " ").trim()).toBe("Now 1");
        expect(now.querySelector(".more, .sep")).toBeNull();
    });

    it("has no button or dot on a folding heading when told to hide what the limit left out", async () => {
        const element = await card(hassWith(chores), { headings: "fold", lists: [{ ...CHORES, limit: 1, hide_more: true }] });
        expect(texts(element, ".gh")).toEqual(["Earlier 1"]);
        expect(element.shadowRoot!.querySelector(".more, .sep")).toBeNull();
    });

    it("rules off the items a group opens, but not the first of a group left out whole", async () => {
        const tasks = sensor("sensor.chores", "Chores", {
            tasks: [
                { title: "Water the plants", due: day(-3) },
                { title: "Dishes", due: day(0) },
                { title: "Sweep", due: day(0) },
            ],
        });
        const element = await card(hassWith(tasks), { lists: [{ ...CHORES, limit: 1 }] });
        const ruled = () => [...element.shadowRoot!.querySelectorAll(".item")].map((item) => item.classList.contains("ruled"));
        // Nothing of today's group is in sight, so none of its items has one before it.
        expect(ruled()).toEqual([false, false, false]);
        element.shadowRoot!.querySelector<HTMLButtonElement>("button.more")!.click();
        await element.updateComplete;
        expect(ruled()).toEqual([false, false, true]);
    });

    it("says nothing of what its limit left out when told to hide it", async () => {
        const element = await card(hassWith(chores), { lists: [{ ...CHORES, limit: 1, hide_more: true }] });
        expect(texts(element, ".ti")).toEqual(["Water the plants"]);
        expect(element.shadowRoot!.querySelector(".more")).toBeNull();
    });

    it("counts beside the title what its limit leaves out too, unless the list says nothing of it", async () => {
        const list = { ...CHORES, group: "none" as const, limit: 1 };
        expect(texts(await card(hassWith(chores), { title: "Home", lists: [list] }), ".pill")).toEqual(["3"]);
        expect(texts(await card(hassWith(chores), { title: "Home", lists: [{ ...list, hide_more: true }] }), ".pill")).toEqual(["1"]);
    });

    it("doesn't count what is over in a list grouped by time, and has no count when everything is", async () => {
        // The first group is the one that is over, with no tone to say it matters.
        expect(texts(await card(hassWith(chores), { title: "Home", lists: [CHORES] }), ".pill")).toEqual(["2"]);
        const over = { ...CHORES, order: ["before" as const] };
        expect(texts(await card(hassWith(chores), { title: "Home", lists: [over] }), ".pill")).toEqual([]);
        // A tone that sets the past items off says they are late, not over. Two lists, so no group leads the count.
        const late = { ...CHORES, before: { name: "Late", tone: "warning" as const } };
        expect(texts(await card(hassWith(chores), { title: "Home", lists: [late, over] }), ".pill")).toEqual(["3"]);
    });

    it("folds each item its limit leaves out of a group that is partly in sight, and rules off every item but the first", async () => {
        const element = await card(hassWith(chores), { lists: [{ ...CHORES, group: "none", limit: 1 }] });
        const items = [...element.shadowRoot!.querySelectorAll(".item")];
        expect(items.map((item) => item.closest(".fold.extra") !== null)).toEqual([false, true, true]);
        expect(items.map((item) => item.classList.contains("ruled"))).toEqual([false, true, true]);
    });

    it("has a line beside its rows only when the list has a colour", async () => {
        const lined = async (color?: string) =>
            (await card(hassWith(chores), { lists: [{ ...CHORES, color }] })).shadowRoot!.querySelectorAll(".item.lined").length;
        expect(await lined()).toBe(0);
        expect(await lined("red")).toBe(3);
    });

    it("says so when the list is empty, in the list's own words when it has them", async () => {
        const empty = sensor("sensor.chores", "Chores", { tasks: [] });
        expect(texts(await card(hassWith(empty), { lists: [CHORES] }), MESSAGE)).toEqual(["Nothing on the list"]);
        expect(texts(await card(hassWith(empty), { lists: [{ ...CHORES, empty: "All done." }] }), MESSAGE)).toEqual(["All done."]);
    });

    it("says which entity it couldn't read a list from", async () => {
        expect(texts(await card(hassWith(), { lists: [CHORES] }), MESSAGE)).toEqual(["List not found", "sensor.chores"]);
        const other = await card(hassWith(notices), { lists: [{ ...CHORES, entity: "sensor.notices" }] });
        expect(texts(other, MESSAGE)).toEqual(["The selected entity has no list", "sensor.notices"]);
    });
});

describe("several lists", () => {
    it("are a group each, under the list's name, and an empty one says so in its place", async () => {
        const element = await card(hassWith(chores, sensor("sensor.notices", "Notices", { entries: [] })), {
            lists: [
                { ...CHORES, name: "Home" },
                { entity: "sensor.notices", attribute: "entries" },
            ],
        });
        expect(texts(element, ".gh")).toEqual(["Home", "Notices"]);
        expect(texts(element, ".grp:first-child .ti")).toEqual(["Water the plants", "Dishes", "Laundry"]);
        expect(texts(element, ".grp:last-child .look-message-words")).toEqual(["Nothing on the list"]);
    });

    it("each open what their own limit left out, from their own heading", async () => {
        const element = await card(hassWith(chores, notices), {
            lists: [
                { ...CHORES, name: "Home", limit: 1 },
                { entity: "sensor.notices", attribute: "entries", name: "Town", limit: 1 },
            ],
        });
        expect(texts(element, ".gh")).toEqual(["Home + 2 more", "Town + 1 more"]);
        element.shadowRoot!.querySelector<HTMLButtonElement>("button.more")!.click();
        await element.updateComplete;
        expect(texts(element, ".gh")).toEqual(["Home Show less", "Town + 1 more"]);
        expect(texts(element, ".fold:not(.open) .ti")).toEqual(["Market day"]);
    });
});

describe("an item's text and link", () => {
    const list = { entity: "sensor.notices", attribute: "entries" };

    it("is shown whole with nothing to tap", async () => {
        const element = await card(hassWith(notices), { text: "full", lists: [list] });
        expect(texts(element, ".tx")).toEqual(["The bridge is closed.", "Stalls on the square."]);
        expect(element.shadowRoot!.querySelector("button.chev")).toBeNull();
    });

    it("is folded away until a tap opens the item", async () => {
        const element = await card(hassWith(notices), { text: "fold", lists: [list] });
        const item = element.shadowRoot!.querySelector(".item")!;
        const chevron = () => item.querySelector<HTMLButtonElement>("button.chev")!;
        expect(chevron().getAttribute("aria-expanded")).toBe("false");
        expect(item.querySelector(".fold")!.classList.contains("open")).toBe(false);
        chevron().click();
        await element.updateComplete;
        expect(chevron().getAttribute("aria-expanded")).toBe("true");
        expect(item.querySelector(".fold")!.classList.contains("open")).toBe(true);
        // A click on the text does the same, and one on the title does nothing
        item.querySelector<HTMLElement>(".tx")!.click();
        await element.updateComplete;
        expect(item.querySelector(".fold")!.classList.contains("open")).toBe(false);
        item.querySelector<HTMLElement>(".ti")!.click();
        await element.updateComplete;
        expect(item.querySelector(".fold")!.classList.contains("open")).toBe(false);
    });

    it("has its folds foldable headings too", async () => {
        const element = await card(hassWith(notices), { headings: "fold", lists: [list] });
        const heading = element.shadowRoot!.querySelector(".gh.folding")!;
        const cover = heading.querySelector<HTMLButtonElement>("button.cover")!;
        expect(texts(element, ".gh .count")).toEqual(["1", "1"]);
        cover.click();
        await element.updateComplete;
        expect(cover.getAttribute("aria-expanded")).toBe("false");
        expect(heading.nextElementSibling!.hasAttribute("inert")).toBe(true);
    });

    it("gets a link of its own, opened in a new tab without a referrer", async () => {
        const element = await card(hassWith(notices), { lists: [list] });
        const links = [...element.shadowRoot!.querySelectorAll<HTMLAnchorElement>("a.src")];
        expect(links).toHaveLength(1);
        expect([links[0].getAttribute("target"), links[0].getAttribute("rel")]).toEqual(["_blank", "noreferrer"]);
    });
});

describe("the rows' right edge", () => {
    const entries = [
        { title: "With a text", start: "2020-03-01", text: "Short." },
        { title: "Plain", start: "2020-03-02" },
        { title: "With a link", start: "2020-03-03", link: "https://example.com/a" },
    ];
    const rows = (text: "clamp" | "fold") =>
        card(hassWith(sensor("sensor.notices", "Notices", { entries })), {
            text,
            lists: [{ entity: "sensor.notices", attribute: "entries", group: "none" }],
        });
    const titleRow = (element: ListsCard, title: string) =>
        [...element.shadowRoot!.querySelectorAll(".item")]
            .find((e) => e.querySelector(".ti")!.textContent!.includes(title))!
            .querySelector(".line")!;

    it("puts a cut text's chevron at the end of the text's row, so the title's row has only the date and the link", async () => {
        const element = await rows("clamp");
        expect(titleRow(element, "With a text").querySelector(".chev")).toBeNull();
        expect(element.shadowRoot!.querySelector(".tx-row > .chev")).not.toBeNull();
        // Every title row makes the same room at its end as the one with a link's button.
        expect(element.shadowRoot!.querySelector("ha-card")!.getAttribute("style")).toContain("--lc-title-buttons: 32px");
        expect(titleRow(element, "Plain").querySelector(".act")).not.toBeNull();
    });

    it("keeps a folded text's chevron on the title's row, where it can be seen, and makes room for it on every row", async () => {
        const element = await rows("fold");
        expect(titleRow(element, "With a text").querySelector(".act .chev")).not.toBeNull();
        expect(element.shadowRoot!.querySelector("ha-card")!.getAttribute("style")).toContain("--lc-title-buttons: 32px");
    });
});

describe("when an item is", () => {
    // Whole days in a past year read the same in any zone and on any day the tests run.
    const dated = (entries: Array<Record<string, unknown>>, tone?: "warning") =>
        card(hassWith(sensor("sensor.notices", "Notices", { entries })), {
            lists: [{ entity: "sensor.notices", attribute: "entries", before: { tone } }],
        });
    const timeline = (entries: Array<Record<string, unknown>>, tone?: "warning") =>
        card(hassWith(sensor("sensor.notices", "Notices", { entries })), {
            layout: "timeline",
            lists: [{ entity: "sensor.notices", attribute: "entries", before: { tone } }],
        });
    const thisYear = new Date().getFullYear();
    // A day of this year that isn't today.
    const midsummer = day(0) === `${thisYear}-06-15` ? `${thisYear}-06-16` : `${thisYear}-06-15`;

    it("is written with its weekday, and its year only when that isn't this year", async () => {
        expect(texts(await dated([{ title: "Old", start: "2020-03-01" }]), ".when")).toEqual(["Sun, 3/1/2020"]);
        expect(texts(await dated([{ title: "This year", start: midsummer }]), ".when")[0]).toMatch(/^[A-Z][a-z]{2}, 6\/1[56]$/);
    });

    it("is today for a day that is today, and how long ago only in a bucket toned as a warning", async () => {
        const entries = [
            { title: "Now", start: day(0) },
            { title: "Late", start: day(-3) },
        ];
        expect(texts(await dated(entries, "warning"), ".when")).toEqual(["3 days ago", "today"]);
        expect(texts(await dated(entries), ".when")[0]).not.toMatch(/ago/);
    });

    it("has its weekday when it has times, as a single day does", async () => {
        const [range] = texts(await dated([{ title: "Meeting", start: "2020-03-10T14:00:00Z", end: "2020-03-10T15:00:00Z" }]), ".when");
        expect(range).toMatch(/^Tue, 3\/10\/2020/);
    });

    it("is a range for a period", async () => {
        const [range] = texts(await dated([{ title: "Works", start: "2020-03-30", end: "2020-04-02" }]), ".when");
        expect(range).toMatch(/^3\/30\/2020\s*–\s*4\/2\/2020$/);
    });

    it("is only its time under a timeline's title when it is within the badge's one day", async () => {
        const element = await timeline([
            { title: "Choir", start: "2020-03-10T18:00:00Z", end: "2020-03-10T19:30:00Z" },
            { title: "Dentist", start: "2020-03-12T08:15:00Z" },
            { title: "Night shift", start: "2020-03-14T20:00:00Z", end: "2020-03-15T06:00:00Z" },
        ]);
        const when = (title: string) =>
            [...element.shadowRoot!.querySelectorAll(".item")]
                .find((e) => e.querySelector(".ti")!.textContent!.includes(title))!
                .querySelector(".lb .when")!.textContent!;
        const [choir, dentist, night] = [when("Choir"), when("Dentist"), when("Night shift")];
        // The times in the browser's zone, with no date, as the badge has it.
        expect(choir).not.toMatch(/3\/10|2020/);
        expect(choir).toMatch(/\d:\d{2}.*–.*\d:\d{2}/);
        expect(dentist).not.toMatch(/3\/12|2020/);
        // Over two days, so the dates are written out.
        expect(night).toMatch(/2020/);
    });

    it("is in the timeline's badge: the day, the month, and the year when it isn't this year", async () => {
        const old = await timeline([{ title: "Old", start: "2020-03-01" }]);
        expect(texts(old, ".badge > :not(.acc)")).toEqual(["1", "Mar", "2020"]);
        // The badge says it all, so the text under the title doesn't repeat it.
        expect(texts(old, ".lb")).toEqual([]);
        expect(texts(await timeline([{ title: "This year", start: midsummer }]), ".badge > :not(.acc)")).toHaveLength(2);
    });

    it("is a period's days in the badge within one month, and its first and last day across two", async () => {
        const within = await timeline([{ title: "Works", start: "2020-03-01", end: "2020-03-03" }]);
        expect(texts(within, ".badge > :not(.acc)")).toEqual(["1–3", "Mar", "2020"]);
        expect(texts(within, ".lb")).toEqual([]);
        const across = await timeline([{ title: "Works", start: "2020-03-30", end: "2020-04-02" }]);
        expect(texts(across, ".badge > :not(.acc)")).toEqual(["3/30", "4/2", "2020"]);
        // The badge says it all, so nothing is written under the title.
        expect(texts(across, ".lb")).toEqual([]);
    });

    it("is under the title for a period with times, which the badge can't hold", async () => {
        const timed = await timeline([{ title: "Works", start: "2020-03-30T10:00:00Z", end: "2020-04-02T12:00:00Z" }]);
        expect(texts(timed, ".badge .end")).toEqual([]);
        expect(texts(timed, ".lb")[0]).toMatch(/2020/);
    });

    it("is said under the title in the timeline when the badge can't: today, and late under a warning", async () => {
        const element = await timeline(
            [
                { title: "Now", start: day(0) },
                { title: "Late", start: day(-3) },
            ],
            "warning",
        );
        expect(texts(element, ".lb")).toEqual(["3 days ago", "today"]);
    });

    it("moves to another group when the day changes, with no change in the entity", async () => {
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
        const noon = new Date();
        noon.setHours(12, 0, 0, 0);
        vi.setSystemTime(noon);
        const element = await card(hassWith(sensor("sensor.notices", "Notices", { entries: [{ title: "Due", start: day(0) }] })), {
            lists: [{ entity: "sensor.notices", attribute: "entries" }],
        });
        expect(texts(element, ".gh")).toEqual(["Now"]);
        vi.setSystemTime(noon.getTime() + 24 * 3_600_000);
        vi.advanceTimersByTime(60_000);
        await element.updateComplete;
        expect(texts(element, ".gh")).toEqual(["Earlier"]);
    });

    it("draws no heading, and keeps no room for one, for a group named with a space, which keeps its panel", async () => {
        const element = await card(hassWith(sensor("sensor.notices", "Notices", { entries: [{ title: "Due", start: day(0) }] })), {
            lists: [{ entity: "sensor.notices", attribute: "entries", now: { name: " " } }],
        });
        expect(element.shadowRoot!.querySelectorAll(".gh")).toHaveLength(0);
        expect(element.shadowRoot!.querySelectorAll(".grp.panel")).toHaveLength(1);
    });

    it("draws a list without groups bare, as before", async () => {
        const element = await card(hassWith(sensor("sensor.notices", "Notices", { entries: [{ title: "Due", start: day(0) }] })), {
            lists: [{ entity: "sensor.notices", attribute: "entries", group: "none" }],
        });
        expect(element.shadowRoot!.querySelectorAll(".grp.panel")).toHaveLength(0);
    });
});

describe("a to-do list", () => {
    /** A connection that hands each subscription's callback out, so a test can send the list's items. */
    function todoHass(features = 127) {
        const send = new Map<string, (message: unknown) => void>();
        const unsubscribed: string[] = [];
        const callService = vi.fn<(...args: unknown[]) => Promise<undefined>>(async () => undefined);
        const callWS = vi.fn<(...args: unknown[]) => Promise<undefined>>(async () => undefined);
        const hass: HomeAssistant = {
            ...hassWith({
                entity_id: "todo.chores",
                state: "2",
                last_changed: "",
                attributes: { friendly_name: "Chores", supported_features: features },
            }),
            connection: {
                subscribeMessage: async <T>(callback: (message: T) => void, message: Record<string, unknown>) => {
                    expect(message.type).toBe("todo/item/subscribe");
                    const entity = message.entity_id as string;
                    send.set(entity, callback as (message: unknown) => void);
                    return async () => {
                        unsubscribed.push(entity);
                    };
                },
            },
            callService,
            callWS: callWS as unknown as HomeAssistant["callWS"],
        };
        return { hass, send, unsubscribed, callService, callWS };
    }

    const ITEMS = {
        items: [
            { uid: "a", summary: "Dishes", status: "needs_action", due: day(-1) },
            { uid: "b", summary: "Laundry", status: "needs_action" },
            { uid: "c", summary: "Plants", status: "completed", completed: new Date().toISOString() },
        ],
    };

    async function todoCard(features?: number) {
        const todo = todoHass(features);
        const element = await card(todo.hass, { lists: [{ entity: "todo.chores", before: { name: "Late", tone: "warning" } }] });
        todo.send.get("todo.chores")!(ITEMS);
        await element.updateComplete;
        return { ...todo, element };
    }

    const ticks = (element: ListsCard) => [...element.shadowRoot!.querySelectorAll<HTMLElement>(".tick")];

    it("shows nothing until its items come, then each with a round tick, the done ones struck through in their own group", async () => {
        const todo = todoHass();
        const element = await card(todo.hass, { lists: [{ entity: "todo.chores" }] });
        expect(texts(element, ".item, .look-message")).toEqual([]);
        todo.send.get("todo.chores")!(ITEMS);
        await element.updateComplete;
        expect(texts(element, ".gh-name")).toEqual(["Earlier", "Now", "Ticked"]);
        expect(texts(element, ".ti")).toEqual(["Dishes", "Laundry", "Plants"]);
        expect(ticks(element).map((t) => t.getAttribute("aria-checked"))).toEqual(["false", "false", "true"]);
        expect([...element.shadowRoot!.querySelectorAll(".item")].map((e) => e.className)).toEqual([
            "item rows tone-plain",
            "item rows tone-plain",
            "item rows tone-dimmed done",
        ]);
    });

    it("doesn't count what is done in the pill", async () => {
        const { element } = await todoCard();
        element.setConfig({ type: "custom:lists-card", title: "Chores", lists: [{ entity: "todo.chores" }] });
        await element.updateComplete;
        expect(texts(element, ".pill")).toEqual(["2"]);
    });

    it("ticks an item done at once, and moves it to the done group only a moment later", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const { element, callService, send } = await todoCard();
        ticks(element)[0].click();
        await element.updateComplete;
        expect(callService).toHaveBeenCalledWith("todo", "update_item", { item: "a", status: "completed" }, { entity_id: "todo.chores" });
        // Home Assistant sends the list as it now is, and the ticked item keeps its place and its date until the moment is over.
        const ticked = new Date(Date.now() + 1000).toISOString();
        send.get("todo.chores")!({ items: ITEMS.items.map((i) => (i.uid === "a" ? { ...i, status: "completed", completed: ticked } : i)) });
        await element.updateComplete;
        expect(texts(element, ".gh-name")).toEqual(["Late", "Now", "Ticked"]);
        expect(texts(element, ".when")[0]).toBe("yesterday");
        expect(element.shadowRoot!.querySelectorAll(".item")[0].classList.contains("done")).toBe(true);
        vi.advanceTimersByTime(1000);
        await element.updateComplete;
        expect(texts(element, ".gh-name")).toEqual(["Now", "Ticked"]);
        expect(texts(element, ".ti")).toEqual(["Laundry", "Dishes", "Plants"]);
    });

    it("unticks a done item, and a tick undone in time leaves the item where it was", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const { element, callService } = await todoCard();
        ticks(element)[2].click();
        await element.updateComplete;
        expect(callService).toHaveBeenLastCalledWith(
            "todo",
            "update_item",
            { item: "c", status: "needs_action" },
            { entity_id: "todo.chores" },
        );
        ticks(element)[2].click();
        await element.updateComplete;
        expect(callService).toHaveBeenLastCalledWith(
            "todo",
            "update_item",
            { item: "c", status: "completed" },
            { entity_id: "todo.chores" },
        );
        vi.advanceTimersByTime(1000);
        await element.updateComplete;
        expect(texts(element, ".gh-name")).toEqual(["Late", "Now", "Ticked"]);
    });

    it("shows a tick that can't be pressed when the list can't be changed", async () => {
        const { element } = await todoCard(0);
        expect(ticks(element).map((t) => t.tagName)).toEqual(["SPAN", "SPAN", "SPAN"]);
    });

    it("puts the tick before the title in the timeline", async () => {
        const { element } = await todoCard();
        element.setConfig({ type: "custom:lists-card", layout: "timeline", lists: [{ entity: "todo.chores" }] });
        await element.updateComplete;
        expect(element.shadowRoot!.querySelectorAll(".ti .tick")).toHaveLength(3);
    });

    it("lets go of its list when it no longer shows it", async () => {
        const { element, unsubscribed } = await todoCard();
        element.setConfig({ type: "custom:lists-card", lists: [CHORES] });
        await element.updateComplete;
        await Promise.resolve();
        expect(unsubscribed).toEqual(["todo.chores"]);
    });

    it("says it found no list when the subscription is refused", async () => {
        const hass: HomeAssistant = {
            ...hassWith(),
            connection: { subscribeMessage: () => Promise.reject(new Error("not found")) },
        };
        const element = await card(hass, { lists: [{ entity: "todo.missing" }] });
        await new Promise((resolve) => setTimeout(resolve));
        await element.updateComplete;
        expect(texts(element, MESSAGE)).toEqual(["List not found", "todo.missing"]);
    });
});

describe("editing a to-do list", () => {
    const LIST = {
        items: [
            { uid: "a", summary: "Dishes", status: "needs_action", due: day(-1), description: "Both sinks." },
            { uid: "b", summary: "Laundry", status: "needs_action" },
            { uid: "x", summary: "Gutters", status: "needs_action", due: day(3) },
            { uid: "c", summary: "Plants", status: "needs_action" },
            { uid: "d", summary: "Windows", status: "completed", completed: new Date().toISOString() },
            { uid: "e", summary: "Sauna", status: "completed", completed: new Date().toISOString() },
        ],
    };

    async function editable(config: Partial<ListsCardConfig> = {}, features = 127) {
        const send = new Map<string, (message: unknown) => void>();
        const callService = vi.fn<(...args: unknown[]) => Promise<undefined>>(async () => undefined);
        const callWS = vi.fn<(...args: unknown[]) => Promise<undefined>>(async () => undefined);
        const hass: HomeAssistant = {
            ...hassWith({
                entity_id: "todo.chores",
                state: "3",
                last_changed: "",
                attributes: { friendly_name: "Chores", supported_features: features },
            }),
            connection: {
                subscribeMessage: async <T>(callback: (message: T) => void, message: Record<string, unknown>) => {
                    send.set(message.entity_id as string, callback as (message: unknown) => void);
                    return async () => undefined;
                },
            },
            callService,
            callWS: callWS as unknown as HomeAssistant["callWS"],
        };
        const element = await card(hass, { title: "Chores", lists: [{ entity: "todo.chores" }], ...config });
        send.get("todo.chores")!(LIST);
        await element.updateComplete;
        return { element, callService, callWS };
    }

    const root = (element: ListsCard) => element.shadowRoot!;
    const typeInto = async (element: ListsCard, selector: string, value: string) => {
        const input = root(element).querySelector<HTMLInputElement>(selector)!;
        input.value = value;
        input.dispatchEvent(new Event("input"));
        await element.updateComplete;
    };
    const press = async (element: ListsCard, text: string) => {
        [...root(element).querySelectorAll<HTMLButtonElement>(".editor button, .gh button, .clear-row button")]
            .find((b) => b.textContent!.trim() === text)!
            .click();
        await element.updateComplete;
    };
    const openItem = async (element: ListsCard, title: string) => {
        [...root(element).querySelectorAll<HTMLButtonElement>(".pen")].find((b) => b.getAttribute("aria-label")!.endsWith(title))!.click();
        await element.updateComplete;
    };

    it("adds an item from the header's +, with a day, and closes the editor once Home Assistant takes it", async () => {
        const { element, callService } = await editable();
        root(element).querySelector<HTMLButtonElement>(".hd-add")!.click();
        await element.updateComplete;
        expect(root(element).querySelector(".item.new .editor")).not.toBeNull();
        await typeInto(element, ".f-title", "  Vacuum ");
        await typeInto(element, ".f-day", "2026-12-01");
        await press(element, "Add");
        await new Promise((resolve) => setTimeout(resolve));
        await element.updateComplete;
        expect(callService).toHaveBeenCalledWith(
            "todo",
            "add_item",
            { item: "Vacuum", due_date: "2026-12-01" },
            { entity_id: "todo.chores" },
        );
        expect(root(element).querySelector(".editor")).toBeNull();
    });

    it("doesn't mark an item open in the editor as one whose parts let clicks through", async () => {
        const { element } = await editable();
        await openItem(element, "Laundry");
        const open = root(element).querySelector(".item.editing")!;
        expect(open.classList.contains("can")).toBe(false);
        expect(open.querySelector("button.chev")).toBeNull();
    });

    it("opens an item from its edit button, and saves its changes, a day taken away as null", async () => {
        const { element, callService } = await editable();
        await openItem(element, "Dishes");
        expect(root(element).querySelector<HTMLInputElement>(".f-title")!.value).toBe("Dishes");
        expect(root(element).querySelector<HTMLTextAreaElement>(".f-text")!.value).toBe("Both sinks.");
        await typeInto(element, ".f-title", "Dishes and pans");
        // The day's clear button.
        root(element).querySelector<HTMLButtonElement>(".when-row .ibtn")!.click();
        await element.updateComplete;
        await press(element, "Save");
        expect(callService).toHaveBeenLastCalledWith(
            "todo",
            "update_item",
            { item: "a", rename: "Dishes and pans", description: "Both sinks.", due_date: null },
            { entity_id: "todo.chores" },
        );
    });

    it("keeps the editor open and says so when a change doesn't go through", async () => {
        const { element, callService } = await editable();
        callService.mockRejectedValueOnce(new Error("nope"));
        await openItem(element, "Laundry");
        await press(element, "Save");
        await element.updateComplete;
        expect(texts(element, ".failed")).toEqual(["The change didn't go through. Try again."]);
    });

    it("deletes the open item", async () => {
        const { element, callService } = await editable();
        await openItem(element, "Laundry");
        await press(element, "Delete");
        expect(callService).toHaveBeenCalledWith("todo", "remove_item", { item: ["b"] }, { entity_id: "todo.chores" });
    });

    it("moves an item with no day one row up or down among those without one", async () => {
        const { element, callWS } = await editable();
        await openItem(element, "Plants");
        const buttons = () => [...root(element).querySelectorAll<HTMLButtonElement>(".btns .ibtn")];
        expect(buttons().map((b) => [b.title, b.disabled])).toEqual([
            ["Move up", false],
            ["Move down", true],
        ]);
        buttons()[0].click();
        // Before Laundry, so after Dishes, which is before it in the whole list.
        expect(callWS).toHaveBeenCalledWith({ type: "todo/item/move", entity_id: "todo.chores", uid: "c", previous_uid: "a" });
        await openItem(element, "Gutters");
        expect(buttons()).toHaveLength(0);
    });

    it("asks before it deletes what is done", async () => {
        const { element, callService } = await editable();
        await press(element, "Delete ticked");
        expect(texts(element, ".asking > span")).toEqual(["Delete 2 ticked?"]);
        await press(element, "Cancel");
        expect(callService).not.toHaveBeenCalled();
        await press(element, "Delete ticked");
        await press(element, "Delete");
        expect(callService).toHaveBeenCalledWith("todo", "remove_item", { item: ["d", "e"] }, { entity_id: "todo.chores" });
    });

    it("asks about a single done item in the singular", async () => {
        const { element } = await editable();
        element.setConfig({ type: "custom:lists-card", title: "Chores", lists: [{ entity: "todo.chores" }] });
        // Only one done item left on the list.
        (element as unknown as { todos: Map<string, unknown[]> }).todos = new Map([["todo.chores", LIST.items.slice(0, 5)]]);
        await element.updateComplete;
        await press(element, "Delete ticked");
        expect(texts(element, ".asking > span")).toEqual(["Delete the ticked item?"]);
    });

    it("leaves an item's text shut on a tick, and keeps the ring quiet until the pointer leaves it", async () => {
        const { element } = await editable({ text: "fold" });
        const item = [...root(element).querySelectorAll(".item")].find((e) => e.querySelector("button.chev"))!;
        const tick = item.querySelector<HTMLButtonElement>("button.tick")!;
        expect(tick.hasAttribute("quiet")).toBe(false);
        tick.click();
        await element.updateComplete;
        expect(item.querySelector(".fold")!.classList.contains("open")).toBe(false);
        expect(tick.hasAttribute("quiet")).toBe(true);
        tick.dispatchEvent(new Event("pointerleave"));
        expect(tick.hasAttribute("quiet")).toBe(false);
    });

    it("opens the editor from an item's edit button, and gives an item with no cut text nothing to open", async () => {
        const { element } = await editable();
        const item = [...root(element).querySelectorAll(".item")].find((e) => e.querySelector(".ti")!.textContent === "Dishes")!;
        // happy-dom lays nothing out, so no text is cut, and the item has nothing to open.
        expect(item.querySelector("button.chev")).toBeNull();
        expect(item.querySelector(".pen")!.getAttribute("aria-label")).toBe("Edit: Dishes");
        expect(item.querySelector(".act .pen")).not.toBeNull();
        await openItem(element, "Dishes");
        expect(root(element).querySelector(".item.editing .f-title")).not.toBeNull();
    });

    it("shows only the fields the list supports", async () => {
        const { element } = await editable({}, 1 | 2 | 4);
        await openItem(element, "Laundry");
        expect([...root(element).querySelectorAll(".field > span")].map((e) => e.textContent)).toEqual(["Item"]);
    });

    it("only ticks with editing set to tick: no +, no editor, no deleting, a tap opens the text", async () => {
        const { element, callService } = await editable({ editing: "tick" });
        expect(root(element).querySelector(".hd-add")).toBeNull();
        expect(root(element).querySelector(".clear")).toBeNull();
        expect(root(element).querySelector(".pen")).toBeNull();
        root(element).querySelector<HTMLButtonElement>("button.tick")!.click();
        expect(callService).toHaveBeenCalledWith("todo", "update_item", { item: "a", status: "completed" }, { entity_id: "todo.chores" });
    });

    it("changes nothing with editing set to none: no +, no editor, and ticks that only show", async () => {
        const { element } = await editable({ editing: "none" });
        expect(root(element).querySelector(".hd-add")).toBeNull();
        expect(root(element).querySelector("button.chev")).toBeNull();
        expect(root(element).querySelector(".pen")).toBeNull();
        expect(root(element).querySelector("button.tick")).toBeNull();
        expect(root(element).querySelector(".clear")).toBeNull();
    });
});

describe("a calendar", () => {
    function calendarHass(refuse: string[] = []) {
        const send = new Map<string, (message: unknown) => void>();
        const asked: Array<Record<string, unknown>> = [];
        const hass: HomeAssistant = {
            ...hassWith(sensor("calendar.home", "Home", {}), sensor("calendar.holidays", "Holidays", {})),
            connection: {
                subscribeMessage: async <T>(callback: (message: T) => void, message: Record<string, unknown>) => {
                    asked.push(message);
                    if (refuse.includes(message.entity_id as string)) {
                        throw new Error("Unknown entity");
                    }
                    send.set(message.entity_id as string, callback as (message: unknown) => void);
                    return async () => undefined;
                },
            },
        };
        return { hass, send, asked };
    }

    it("merges its calendars' events into one list once all have come, a whole day ending on the day itself", async () => {
        const { hass, send, asked } = calendarHass();
        const element = await card(hass, { lists: [{ entity: "calendar.home", entities: ["calendar.holidays"] }] });
        expect(asked.map((m) => [m.type, m.entity_id])).toEqual([
            ["calendar/event/subscribe", "calendar.home"],
            ["calendar/event/subscribe", "calendar.holidays"],
        ]);
        send.get("calendar.home")!({ events: [{ summary: "Dentist", start: `${day(2)}T09:00:00`, end: `${day(2)}T10:00:00` }] });
        await element.updateComplete;
        // Still waiting for the holidays.
        expect(texts(element, ".ti")).toEqual([]);
        send.get("calendar.holidays")!({ events: [{ summary: "Holiday", start: day(1), end: day(2), all_day: true }] });
        await element.updateComplete;
        expect(texts(element, ".ti")).toEqual(["Holiday", "Dentist"]);
        expect(element.shadowRoot!.querySelector("button.tick")).toBeNull();
    });

    it("draws the line beside each event in its calendar's colour, or the list's", async () => {
        const { hass, send } = calendarHass();
        const element = await card(hass, {
            lists: [{ entity: "calendar.home", color: "blue", entities: [{ entity: "calendar.holidays", color: "red" }] }],
        });
        send.get("calendar.home")!({ events: [{ summary: "Dentist", start: day(2), end: day(3) }] });
        send.get("calendar.holidays")!({ events: [{ summary: "Holiday", start: day(1), end: day(2) }] });
        await element.updateComplete;
        const lines = [...element.shadowRoot!.querySelectorAll(".item")].map((item) => [
            item.querySelector(".ti")!.textContent!.trim(),
            item.querySelector(".acc")!.getAttribute("style"),
        ]);
        expect(lines).toEqual([
            ["Holiday", "--lc-acc: var(--red-color)"],
            ["Dentist", "--lc-acc: var(--blue-color)"],
        ]);
    });

    const UNREAD = ".unread > span, .unread .look-ids > div";

    it("takes null for events that couldn't be fetched, and keeps those it had until they can be again", async () => {
        const { hass, send } = calendarHass();
        const element = await card(hass, { lists: [{ entity: "calendar.home", entities: ["calendar.holidays"] }] });
        const events = [{ summary: "Dentist", start: day(2), end: day(3) }];
        const answer = async (entity: string, of: unknown) => {
            send.get(entity)!({ events: of });
            await element.updateComplete;
        };
        await answer("calendar.home", events);
        await answer("calendar.holidays", null);
        expect(texts(element, ".ti")).toEqual(["Dentist"]);
        expect(texts(element, UNREAD)).toEqual(["One calendar can't be read", "calendar.holidays"]);
        await answer("calendar.home", null);
        expect(texts(element, ".ti")).toEqual(["Dentist"]);
        expect(texts(element, UNREAD)[0]).toBe("2 calendars can't be read");
        await answer("calendar.home", events);
        await answer("calendar.holidays", []);
        expect(texts(element, UNREAD)).toEqual([]);
    });

    it("asks a calendar again once its entity comes to be", async () => {
        const refuse = ["calendar.holidays"];
        const { hass, send, asked } = calendarHass(refuse);
        const element = await card(
            { ...hass, states: { ...hass.states, "calendar.holidays": undefined } },
            { lists: [{ entity: "calendar.home", entities: ["calendar.holidays"] }] },
        );
        send.get("calendar.home")!({ events: [] });
        await new Promise((resolve) => setTimeout(resolve));
        await element.updateComplete;
        expect(texts(element, UNREAD)[1]).toBe("calendar.holidays");
        refuse.pop();
        element.hass = hass;
        await element.updateComplete;
        expect(asked).toHaveLength(3);
        send.get("calendar.holidays")!({ events: [{ summary: "Holiday", start: day(1), end: day(2) }] });
        await element.updateComplete;
        expect(texts(element, ".ti")).toEqual(["Holiday"]);
        expect(texts(element, UNREAD)).toEqual([]);
    });

    it("shows what the calendars it could read hold, and says so when it could read none", async () => {
        const some = calendarHass(["calendar.holidays"]);
        const element = await card(some.hass, { lists: [{ entity: "calendar.home", entities: ["calendar.holidays"] }] });
        some.send.get("calendar.home")!({ events: [{ summary: "Dentist", start: day(2), end: day(3) }] });
        await new Promise((resolve) => setTimeout(resolve));
        await element.updateComplete;
        expect(texts(element, ".ti")).toEqual(["Dentist"]);
        expect(texts(element, UNREAD)).toEqual(["One calendar can't be read", "calendar.holidays"]);

        const none = calendarHass(["calendar.home"]);
        const empty = await card(none.hass, { lists: [{ entity: "calendar.home" }] });
        await new Promise((resolve) => setTimeout(resolve));
        await empty.updateComplete;
        expect(texts(empty, MESSAGE)).toEqual(["The list is not available right now"]);
    });
});

describe("the card's height", () => {
    const style = async (config: Partial<ListsCardConfig>) =>
        (await card(hassWith(chores), { lists: [CHORES], ...config })).shadowRoot!.querySelector("ha-card")!;

    it("follows its content, its lists as tall as list_rows at most", async () => {
        const element = await style({ list_rows: 3 });
        expect(element.getAttribute("style")).toContain("--lc-list: 192px");
        expect(element.classList.contains("follows")).toBe(true);
    });

    it("is held by its own rows or by a height in pixels", async () => {
        expect((await style({ rows: 5 })).getAttribute("style")).toContain("height: 312px");
        const held = await style({ height: 296 });
        expect(held.getAttribute("style")).toContain("height: 296px");
        expect(held.classList.contains("held")).toBe(true);
    });
});

describe("the configuration", () => {
    const set = (config: Record<string, unknown>) => () =>
        (document.createElement("lists-card") as ListsCard).setConfig({
            type: "custom:lists-card",
            lists: [],
            ...config,
        } as ListsCardConfig);

    it("is refused with a reason when a value isn't one the card knows", () => {
        expect(set({ lists: [{ attribute: "tasks" }] })).toThrow(/Invalid configuration/);
        expect(set({ lists: "sensor.chores" })).toThrow(/Invalid configuration/);
        expect(set({ layout: "table" })).toThrow(/Invalid layout/);
        expect(set({ text: "short" })).toThrow(/Invalid text mode/);
        expect(set({ headings: "none" })).toThrow(/Invalid headings/);
        expect(set({ editing: true })).toThrow(/Invalid editing/);
        expect(set({ group_look: "boxes" })).toThrow(/Invalid group_look/);
    });

    it("is refused for the height options it had before rows, by name, and for rows, a height or list rows too small", () => {
        expect(set({ height_mode: "max", max_height: 300 })).toThrow(/no longer in use, height_mode, max_height\./);
        expect(set({ row_step: "half", scroll_indicator: "fade" })).toThrow(/no longer in use, row_step, scroll_indicator\./);
        expect(set({ rows: 2 })).toThrow(/Invalid rows.*at least 3\./);
        expect(set({ rows: 3.5 })).toThrow(/Invalid rows/);
        expect(set({ height: 183 })).toThrow(/Invalid height.*at least 184\./);
        expect(set({ list_rows: 0 })).toThrow(/Invalid list_rows/);
        expect(set({ rows: 3, height: 184, list_rows: 1 })).not.toThrow();
    });

    it("tells the layout its least rows, and its rows only when its own options hold it", () => {
        const options = (config: Record<string, unknown>) => {
            const element = document.createElement("lists-card") as ListsCard;
            element.setConfig({ type: "custom:lists-card", lists: [], ...config } as ListsCardConfig);
            return element.getGridOptions();
        };
        expect(options({})).toEqual({ columns: 12, min_columns: 6, max_columns: 12, min_rows: 3 });
        expect(options({ rows: 5 })).toEqual({ columns: 12, min_columns: 6, max_columns: 12, min_rows: 3, rows: 5 });
        expect(options({ height: 296 })).toEqual({ columns: 12, min_columns: 6, max_columns: 12, min_rows: 3, rows: 5 });
    });

    it("keeps only the icon and the title of its header over a problem", async () => {
        const element = await card(hassWith(), { title: "Home", icon: "mdi:home", lists: [CHORES] });
        expect(texts(element, "ha-card > .look-message .look-message-words")).toEqual(["List not found"]);
        expect(texts(element, ".hd")).toEqual(["Home"]);
        const bare = await card(hassWith(), { lists: [CHORES] });
        expect(bare.shadowRoot!.querySelector(".hd")).toBeNull();
    });

    it("says under a list's name why it can't be read, beside one that can", async () => {
        const away = { ...sensor("sensor.away", "Away", {}), state: "unavailable" };
        const lists = [CHORES, { entity: "sensor.away", attribute: "tasks" }, { entity: "sensor.gone", name: "Gone" }];
        const element = await card(hassWith(chores, away), { lists });
        expect(texts(element, `.grp :is(${MESSAGE})`)).toEqual(["The list is not available right now", "List not found", "sensor.gone"]);
    });

    it("may have no lists yet, and then says where to add one", async () => {
        const element = await card(hassWith(), {});
        expect(texts(element, MESSAGE)).toEqual(["Add the lists in the card's settings"]);
    });

    it("starts from the first entity that holds a list of objects with something like a title", () => {
        const stub = (customElements.get("lists-card") as unknown as typeof ListsCard).getStubConfig(
            hassWith(
                sensor("sensor.temperature", "Temperature", { options: ["a", "b"] }),
                sensor("sensor.news", "News", { items: [{ name: "One" }] }),
            ),
        );
        expect(stub).toEqual({ lists: [{ entity: "sensor.news", attribute: "items", fields: { title: "name" } }] });
    });

    it("starts from the first to-do list when no entity holds a list in an attribute", () => {
        const stub = (customElements.get("lists-card") as unknown as typeof ListsCard).getStubConfig(
            hassWith(sensor("sensor.temperature", "Temperature", {}), sensor("todo.shopping", "Shopping", {})),
        );
        expect(stub).toEqual({ lists: [{ entity: "todo.shopping" }] });
    });
});
