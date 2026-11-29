import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { getHolidayDay, isWorkday } from "./holidays";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

beforeEach(() => vi.resetAllMocks());

describe("public holiday lookup", () => {
    it("returns the resolved status for the requested civil date", async () => {
        const day = { date: "2026-01-03", isOffDay: false, source: "official", label: "补班" };
        vi.mocked(invoke).mockResolvedValue({ days: [day], manualError: null });
        expect(await getHolidayDay(day.date)).toEqual(day);
        expect(await isWorkday(day.date)).toBe(true);
        expect(invoke).toHaveBeenCalledWith("holiday_snapshot", {
            start: day.date, end: day.date, year: 2026,
        });
        vi.mocked(invoke).mockResolvedValue({ days: [{ ...day, isOffDay: true, source: "manual" }], manualError: null });
        expect(await isWorkday(day.date)).toBe(false);
    });

    it("propagates unreadable manual data instead of returning an incomplete result", async () => {
        vi.mocked(invoke).mockResolvedValue({ days: [{ isOffDay: false }], manualError: "无法读取手动设置" });
        await expect(isWorkday("2026-01-03")).rejects.toThrow("无法读取手动设置");
    });
});
