import { expect, test } from "@playwright/test";

test("holiday navigation and announcement loading keep the page geometry stable", async ({ page }) => {
    await page.setViewportSize({ width: 860, height: 590 });
    await page.route("**/src/services/holidays.ts*", (route) => route.fulfill({
        contentType: "application/javascript",
        body: `
            const wait = () => window.holidayHold ? new Promise(resolve => window.holidayPending.push(resolve)) : Promise.resolve();
            export async function getHolidayRange(start, end, year) {
                await wait();
                const days = [];
                for (let date = new Date(start + "T00:00:00Z"); date.toISOString().slice(0, 10) <= end; date.setUTCDate(date.getUTCDate() + 1)) {
                    const weekend = date.getUTCDay() === 0 || date.getUTCDay() === 6;
                    const changed = year % 2 === 0 && date.getUTCDate() <= 20;
                    days.push({ date: date.toISOString().slice(0, 10), isWeekend: weekend, isOffDay: changed ? !weekend : weekend,
                        source: changed ? "official" : "default", label: changed ? "节假日" : "", isManual: false,
                        officialYear: null, officialIsOffDay: null, announcementYears: [] });
                }
                return { days, overrides: {}, manualError: null, hasAnnouncement: true, fetching: false };
            }
            export async function fetchHolidayAnnouncement() { await wait(); }
            export async function setHolidayOverrides() {}
            export async function toggleHolidayOverrides() {}
        `,
    }));
    await page.goto("/");
    await page.getByRole("button", { name: "设置" }).click();
    await page.getByRole("button", { name: "快捷键", exact: true }).click();
    const content = page.locator(".settings-content-main");
    const shortcutTop = await content.evaluate((element) => element.querySelector(".settings-section-title")!.getBoundingClientRect().top - element.getBoundingClientRect().top);
    await page.getByRole("button", { name: "节假日设置" }).click();
    await expect(page.locator(".holiday-grid .holiday-day:not(:disabled)")).toHaveCount(42);
    expect(await page.locator(".holiday-day").evaluateAll((days) => days.every((day) => (day as HTMLButtonElement).tabIndex === -1))).toBe(true);
    const holidayTop = await content.evaluate((element) => element.querySelector(".holiday-toolbar")!.getBoundingClientRect().top - element.getBoundingClientRect().top);
    expect(Math.abs(holidayTop - shortcutTop)).toBeLessThan(2);
    const controls = await page.locator(".holiday-controls").boundingBox();
    const actions = await page.locator(".holiday-actions").boundingBox();
    expect(controls).not.toBeNull();
    expect(actions).not.toBeNull();
    expect(Math.abs((controls!.y + controls!.height / 2) - (actions!.y + actions!.height / 2))).toBeLessThan(2);
    expect(actions!.x).toBeGreaterThan(controls!.x);
    await content.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    const metrics = () => content.evaluate((element) => {
        const toolbar = element.querySelector(".holiday-toolbar")!.getBoundingClientRect();
        const grid = element.querySelector(".holiday-grid")!.getBoundingClientRect();
        const edit = element.querySelector(".holiday-edit-section")!.getBoundingClientRect();
        return { scrollTop: element.scrollTop, scrollHeight: element.scrollHeight, toolbar: toolbar.top, grid: grid.top, edit: edit.top };
    });
    const before = await metrics();
    await page.evaluate(() => { Object.assign(window, { holidayHold: true, holidayPending: [] }); });
    await page.getByRole("button", { name: "下一年" }).evaluate((element: HTMLButtonElement) => element.click());
    await expect(page.locator(".holiday-grid .holiday-day:disabled")).toHaveCount(42);
    expect(await metrics()).toEqual(before);
    await page.evaluate(() => {
        const state = window as unknown as { holidayPending: Array<() => void>; holidayHold: boolean };
        state.holidayHold = false;
        state.holidayPending.splice(0).forEach((resolve) => resolve());
    });
    await expect(page.locator(".holiday-grid .holiday-day:not(:disabled)")).toHaveCount(42);
    await expect(page.getByRole("button", { name: "更新", exact: true })).toBeEnabled();
    expect(await metrics()).toEqual(before);
    await page.evaluate(() => { Object.assign(window, { holidayHold: true, holidayPending: [] }); });
    await page.getByRole("button", { name: "下个月" }).evaluate((element: HTMLButtonElement) => element.click());
    await expect(page.locator(".holiday-grid .holiday-day:disabled")).toHaveCount(42);
    expect(await metrics()).toEqual(before);
    await page.evaluate(() => {
        const state = window as unknown as { holidayPending: Array<() => void>; holidayHold: boolean };
        state.holidayHold = false;
        state.holidayPending.splice(0).forEach((resolve) => resolve());
    });
    await expect(page.locator(".holiday-grid .holiday-day:not(:disabled)")).toHaveCount(42);
    expect(await metrics()).toEqual(before);
    await page.evaluate(() => { Object.assign(window, { holidayHold: true, holidayPending: [] }); });
    await page.getByRole("button", { name: "更新", exact: true }).evaluate((element: HTMLButtonElement) => element.click());
    await expect(page.getByRole("button", { name: "更新中" })).toBeDisabled();
    expect(await metrics()).toEqual(before);
    await page.evaluate(() => {
        const state = window as unknown as { holidayPending: Array<() => void>; holidayHold: boolean };
        state.holidayHold = false;
        state.holidayPending.splice(0).forEach((resolve) => resolve());
    });
    await expect(page.getByRole("button", { name: "更新", exact: true })).toBeEnabled();
    expect(await metrics()).toEqual(before);
    for (const theme of ["light", "dark"]) {
        await page.locator("html").evaluate((element, value) => element.setAttribute("data-theme", value), theme);
        const workDay = page.locator(".holiday-day.is-work-day").first();
        const restDay = page.locator(".holiday-day.is-off-day").first();
        const work = await workDay.evaluate((element) => getComputedStyle(element).backgroundColor);
        const rest = await restDay.evaluate((element) => getComputedStyle(element).backgroundColor);
        expect(work).not.toBe(rest);
        await expect(workDay).toHaveAttribute("aria-disabled", "true");
        const currentWork = page.locator(".holiday-day.is-work-day:not(.other-month)").first();
        const adjacentWork = page.locator(".holiday-day.is-work-day.other-month").first();
        if (await currentWork.count() && await adjacentWork.count()) {
            expect(await currentWork.evaluate((element) => getComputedStyle(element).backgroundColor))
                .not.toBe(await adjacentWork.evaluate((element) => getComputedStyle(element).backgroundColor));
        }
    }
    await expect(page.locator(".settings-content-main .holiday-annual")).toHaveCount(0);
    await page.getByRole("button", { name: "日期调整记录" }).click();
    const dialog = page.getByRole("dialog", { name: /日期调整记录 \d+ 年/ });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator(".holiday-annual-content")).toBeVisible();
    await dialog.getByRole("button", { name: "关闭" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("button", { name: /手动调整记录/ })).toHaveCount(0);
    await page.getByRole("button", { name: "调整", exact: true }).click();
    const editable = page.locator(".holiday-day.is-work-day:not(:disabled)").first();
    await editable.click();
    await expect(editable).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".holiday-day.is-off-day:disabled").first()).toBeDisabled();
    for (let i = 0; i < 5; i++) await page.locator(".holiday-day.is-work-day:not(.selected):not(:disabled)").first().click();
    const tags = page.locator(".holiday-tags");
    await expect(tags.locator("button")).toHaveCount(6);
    const tagLayout = await tags.evaluate((element) => {
        const buttons = [...element.querySelectorAll("button")].map((button) => button.getBoundingClientRect());
        return { firstTop: buttons[0].top, fifthTop: buttons[4].top, sixthTop: buttons[5].top, scrollWidth: element.scrollWidth, clientWidth: element.clientWidth, overflowX: getComputedStyle(element).overflowX };
    });
    expect(tagLayout.firstTop).toBe(tagLayout.fifthTop);
    expect(tagLayout.sixthTop).toBeGreaterThan(tagLayout.firstTop);
    expect(tagLayout.scrollWidth).toBeLessThanOrEqual(tagLayout.clientWidth);
    expect(tagLayout.overflowX).not.toBe("auto");
    await page.getByRole("button", { name: "取消", exact: true }).click();
    const adjust = page.getByRole("button", { name: "调整", exact: true });
    await adjust.focus();
    await adjust.press("Enter");
    const focusedDay = page.locator(".holiday-day:focus");
    await expect(focusedDay).toHaveCount(1);
    await focusedDay.press("Space");
    await expect(focusedDay).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Tab");
    await expect(page.locator(".holiday-day:focus")).toHaveCount(0);
});
