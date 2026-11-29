import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Temporal } from "@js-temporal/polyfill";
import { HolidaySettingsPage } from "./HolidaySettingsPage";
import { fetchHolidayAnnouncement, getHolidayRange, setHolidayOverrides, toggleHolidayOverrides, type HolidayOverride } from "../../services/holidays";

vi.mock("../../services/holidays", () => ({
    getHolidayRange: vi.fn(),
    setHolidayOverrides: vi.fn(),
    toggleHolidayOverrides: vi.fn(),
    fetchHolidayAnnouncement: vi.fn(),
}));

let overrides: Record<string, HolidayOverride>;
let official: Record<string, HolidayOverride>;

beforeEach(() => {
    vi.resetAllMocks();
    overrides = {};
    official = {};
    vi.mocked(getHolidayRange).mockImplementation(async (start, end) => {
        const first = Temporal.PlainDate.from(start);
        const count = first.until(Temporal.PlainDate.from(end)).days + 1;
        const days = Array.from({ length: count }, (_, i) => {
            const date = first.add({ days: i });
            const key = date.toString();
            const weekend = date.dayOfWeek >= 6;
            const manual = overrides[key];
            const announcement = official[key];
            return {
                date: key, isOffDay: manual?.isOffDay ?? announcement?.isOffDay ?? weekend, isWeekend: weekend,
                source: manual ? "manual" as const : announcement ? "official" as const : "default" as const,
                label: manual?.remark ?? announcement?.remark ?? (weekend ? "休" : ""), isManual: !!manual,
                officialYear: announcement ? date.year : null, officialIsOffDay: announcement?.isOffDay ?? null, announcementYears: [],
            };
        });
        return { days, overrides: { ...overrides }, hasAnnouncement: true, fetching: false, manualError: null };
    });
    vi.mocked(setHolidayOverrides).mockImplementation(async (dates, value) => {
        for (const date of dates) {
            if (value) overrides[date] = value;
            else delete overrides[date];
        }
    });
    vi.mocked(toggleHolidayOverrides).mockImplementation(async (selections, expected, remark) => {
        for (const { date, isManual } of selections) {
            if (isManual) delete overrides[date];
            else overrides[date] = { isOffDay: !expected, remark };
        }
    });
    vi.mocked(fetchHolidayAnnouncement).mockResolvedValue();
});

function currentDates() {
    const first = Temporal.Now.plainDateISO().with({ day: 1 });
    const monday = first.add({ days: (8 - first.dayOfWeek) % 7 });
    return { monday, tuesday: monday.add({ days: 1 }), saturday: monday.add({ days: 5 }), sunday: monday.add({ days: 6 }) };
}

describe("HolidaySettingsPage", () => {
    it("pulls missing annual data and updates the button when available", async () => {
        const user = userEvent.setup();
        const year = new Date().getFullYear();
        const original = vi.mocked(getHolidayRange).getMockImplementation()!;
        let available = false;
        vi.mocked(getHolidayRange).mockImplementation(async (...args) => ({ ...await original(...args), hasAnnouncement: available }));
        vi.mocked(fetchHolidayAnnouncement).mockImplementation(async () => { available = true; });
        render(<HolidaySettingsPage onMessage={vi.fn()} />);
        await user.click(await screen.findByRole("button", { name: "拉取" }));
        await waitFor(() => expect(screen.getByRole("button", { name: "更新" })).toBeEnabled());
        expect(fetchHolidayAnnouncement).toHaveBeenCalledWith(year);
    });

    it("shows 42 dates but does not select or tab to dates in browse mode", async () => {
        const user = userEvent.setup();
        const today = Temporal.Now.plainDateISO();
        render(<HolidaySettingsPage onMessage={vi.fn()} />);
        const date = await screen.findByRole("button", { name: new RegExp(`^${today}`) });
        const grid = document.querySelector(".holiday-grid")!;
        await waitFor(() => expect(screen.getByRole("button", { name: "调整" })).toBeEnabled());
        expect(grid.querySelectorAll("button.holiday-day")).toHaveLength(42);
        expect(grid.querySelectorAll(".other-month").length).toBeGreaterThan(0);
        expect([...grid.querySelectorAll("button")].every((button) => button.tabIndex === -1)).toBe(true);
        await user.click(date);
        expect(date).toHaveAttribute("aria-pressed", "false");
        expect(screen.queryByRole("button", { name: /手动调整记录/ })).not.toBeInTheDocument();
        expect(screen.queryByRole("combobox", { name: "调整类型" })).not.toBeInTheDocument();
    });

    it("locks the direction to the first effective status and resets it only when empty", async () => {
        const user = userEvent.setup();
        const { monday, tuesday, saturday } = currentDates();
        render(<HolidaySettingsPage onMessage={vi.fn()} />);
        await waitFor(() => expect(screen.getByRole("button", { name: "调整" })).toBeEnabled());
        await user.click(screen.getByRole("button", { name: "调整" }));
        const mon = screen.getByRole("button", { name: new RegExp(`^${monday} 工作日`) });
        const tue = screen.getByRole("button", { name: new RegExp(`^${tuesday} 工作日`) });
        const sat = screen.getByRole("button", { name: new RegExp(`^${saturday} 休息日`) });
        await user.click(mon);
        expect(screen.getByText(/工作日 → 休息日/)).toBeInTheDocument();
        expect(sat).toBeDisabled();
        await user.click(tue);
        await user.click(screen.getByRole("button", { name: `移除 ${monday}` }));
        expect(sat).toBeDisabled();
        await user.type(screen.getByRole("textbox", { name: "备注（选填）" }), "备注");
        await user.click(screen.getByRole("button", { name: "清空" }));
        expect(sat).toBeEnabled();
        expect(screen.getByRole("textbox", { name: "备注（选填）" })).toHaveValue("备注");
        await user.click(sat);
        expect(screen.getByText(/休息日 → 工作日/)).toBeInTheDocument();
        await user.click(screen.getByRole("button", { name: "取消" }));
        expect(toggleHolidayOverrides).not.toHaveBeenCalled();
    });

    it("submits new and existing manual entries in one operation and preserves draft on failure", async () => {
        const user = userEvent.setup();
        const { monday, tuesday } = currentDates();
        official[monday.toString()] = { isOffDay: true, remark: "节日" };
        overrides[monday.toString()] = { isOffDay: false, remark: "旧" };
        vi.mocked(toggleHolidayOverrides).mockRejectedValueOnce(new Error("disk"));
        const message = vi.fn();
        render(<HolidaySettingsPage onMessage={message} />);
        await waitFor(() => expect(screen.getByRole("button", { name: "调整" })).toBeEnabled());
        await user.click(screen.getByRole("button", { name: "调整" }));
        await user.click(screen.getByRole("button", { name: new RegExp(`^${monday} 工作日`) }));
        await user.click(screen.getByRole("button", { name: new RegExp(`^${tuesday} 工作日`) }));
        await user.type(screen.getByRole("textbox", { name: "备注（选填）" }), "新");
        await user.click(screen.getByRole("button", { name: "确认" }));
        await waitFor(() => expect(message).toHaveBeenCalled());
        expect(screen.getByText(/已选日期 \(2\)/)).toBeInTheDocument();
        await waitFor(() => expect(screen.getByRole("button", { name: "确认" })).toBeEnabled());
        await user.click(screen.getByRole("button", { name: "确认" }));
        await waitFor(() => expect(screen.getByRole("button", { name: "调整" })).toBeInTheDocument());
        expect(toggleHolidayOverrides).toHaveBeenLastCalledWith([
            { date: monday.toString(), isManual: true }, { date: tuesday.toString(), isManual: false },
        ], false, "新");
        expect(overrides[monday.toString()]).toBeUndefined();
        expect(overrides[tuesday.toString()]).toEqual({ isOffDay: true, remark: "新" });
    });

    it("retains same-status selections and remarks across months", async () => {
        const user = userEvent.setup();
        const { monday } = currentDates();
        const nextFirst = Temporal.Now.plainDateISO().with({ day: 1 }).add({ months: 1 });
        const nextMonday = nextFirst.add({ days: (8 - nextFirst.dayOfWeek) % 7 });
        render(<HolidaySettingsPage onMessage={vi.fn()} />);
        await waitFor(() => expect(screen.getByRole("button", { name: "调整" })).toBeEnabled());
        await user.click(screen.getByRole("button", { name: "调整" }));
        await user.click(screen.getByRole("button", { name: new RegExp(`^${monday} 工作日`) }));
        await user.type(screen.getByRole("textbox", { name: "备注（选填）" }), "跨月");
        await user.click(screen.getByRole("button", { name: "下个月" }));
        await waitFor(() => expect(screen.getByRole("button", { name: new RegExp(`^${nextMonday} 工作日`) })).toBeEnabled());
        await user.click(screen.getByRole("button", { name: new RegExp(`^${nextMonday} 工作日`) }));
        expect(screen.getByText(/已选日期 \(2\)/)).toBeInTheDocument();
        expect(screen.getByRole("textbox", { name: "备注（选填）" })).toHaveValue("跨月");
        await user.click(screen.getByRole("button", { name: "确认" }));
        await waitFor(() => expect(toggleHolidayOverrides).toHaveBeenCalledWith([
            { date: monday.toString(), isManual: false }, { date: nextMonday.toString(), isManual: false },
        ], false, "跨月"));
    });

    it("retains the direction and selections across a year boundary", async () => {
        const user = userEvent.setup();
        const now = Temporal.Now.plainDateISO();
        const december = Temporal.PlainDate.from(`${now.year}-12-31`);
        const first = december.subtract({ days: december.dayOfWeek - 1 });
        const second = first.add({ days: 7 });
        render(<HolidaySettingsPage onMessage={vi.fn()} />);
        await waitFor(() => expect(screen.getByRole("button", { name: "调整" })).toBeEnabled());
        for (let month = now.month; month < 12; month++) await user.click(screen.getByRole("button", { name: "下个月" }));
        await waitFor(() => expect(screen.getByRole("button", { name: "调整" })).toBeEnabled());
        await user.click(screen.getByRole("button", { name: "调整" }));
        await user.click(screen.getByRole("button", { name: new RegExp(`^${first} 工作日`) }));
        await user.click(screen.getByRole("button", { name: "下个月" }));
        await waitFor(() => expect(screen.getByRole("button", { name: new RegExp(`^${second} 工作日`) })).toBeEnabled());
        await user.click(screen.getByRole("button", { name: new RegExp(`^${second} 工作日`) }));
        expect(screen.getByText(/已选日期 \(2\)/)).toBeInTheDocument();
        expect(screen.getByText(/工作日 → 休息日/)).toBeInTheDocument();
    });

    it("shows all official and manual records, restoring the official result or removing a manual-only row", async () => {
        const user = userEvent.setup();
        const { monday, saturday, sunday } = currentDates();
        official[monday.toString()] = { isOffDay: true, remark: "节日" };
        official[sunday.toString()] = { isOffDay: true, remark: "节日" };
        overrides[monday.toString()] = { isOffDay: false, remark: "手动" };
        overrides[saturday.toString()] = { isOffDay: false, remark: "临时" };
        render(<HolidaySettingsPage onMessage={vi.fn()} />);
        await user.click(screen.getByRole("button", { name: "日期调整记录" }));
        const dialog = screen.getByRole("dialog", { name: new RegExp(`日期调整记录 ${monday.year} 年`) });
        await waitFor(() => expect(within(dialog).getAllByRole("row")).toHaveLength(4));
        expect(within(dialog).getByText(sunday.toString())).toBeInTheDocument();
        await user.click(within(dialog).getByRole("button", { name: `恢复 ${monday}` }));
        await waitFor(() => expect(within(dialog).queryByRole("button", { name: `恢复 ${monday}` })).not.toBeInTheDocument());
        expect(within(dialog).getByText(monday.toString()).closest("tr")).toHaveTextContent("休息日节日");
        await user.click(within(dialog).getByRole("button", { name: `恢复 ${saturday}` }));
        await waitFor(() => expect(within(dialog).queryByText(saturday.toString())).not.toBeInTheDocument());
    });

    it("keeps 42 dates while loading and ignores outdated month responses", async () => {
        const user = userEvent.setup();
        const original = vi.mocked(getHolidayRange).getMockImplementation()!;
        const pending: Array<() => void> = [];
        let hold = false;
        vi.mocked(getHolidayRange).mockImplementation(async (...args) => {
            const result = await original(...args);
            if (hold && Temporal.PlainDate.from(args[0]).until(Temporal.PlainDate.from(args[1])).days === 41) {
                await new Promise<void>((resolve) => pending.push(resolve));
            }
            return result;
        });
        render(<HolidaySettingsPage onMessage={vi.fn()} />);
        await waitFor(() => expect(screen.getByRole("button", { name: "调整" })).toBeEnabled());
        hold = true;
        await user.click(screen.getByRole("button", { name: "下个月" }));
        await user.click(screen.getByRole("button", { name: "下个月" }));
        expect(document.querySelectorAll(".holiday-grid button.holiday-day")).toHaveLength(42);
        await act(async () => pending[1]());
        const displayed = [...document.querySelectorAll(".holiday-day")].map((day) => day.getAttribute("aria-label"));
        await act(async () => pending[0]());
        expect([...document.querySelectorAll(".holiday-day")].map((day) => day.getAttribute("aria-label"))).toEqual(displayed);
    });

    it("reports incomplete annual data and disables adjustment on unreadable manual data", async () => {
        const user = userEvent.setup();
        const original = vi.mocked(getHolidayRange).getMockImplementation()!;
        vi.mocked(getHolidayRange).mockImplementation(async (...args) => ({
            ...await original(...args), hasAnnouncement: false, manualError: "无法读取手动设置",
        }));
        render(<HolidaySettingsPage onMessage={vi.fn()} />);
        expect(await screen.findByRole("alert")).toHaveTextContent("无法读取手动设置");
        expect(screen.getByRole("button", { name: "调整" })).toBeDisabled();
        await user.click(screen.getByRole("button", { name: "日期调整记录" }));
        expect(await screen.findByText("尚未获取该年度节假日数据，列表可能不完整。")).toBeInTheDocument();
    });
});
