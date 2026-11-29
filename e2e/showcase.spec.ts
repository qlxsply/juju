import { expect, test, type Locator } from "@playwright/test";

async function openDateTimePicker(input: Locator) {
    const id = (await input.getAttribute("id"))!.replace(/[^a-zA-Z0-9_-]/g, "");
    await input.click();
    const popup = input.page().locator(`.air-datepicker.juju-air-picker-${id}`);
    await expect(popup).toBeVisible();
    return popup;
}

async function setSlider(slider: Locator, value: number) {
    await slider.dispatchEvent("mousedown");
    await slider.focus();
    const current = Number(await slider.inputValue());
    const step = Number(await slider.getAttribute("step") || 1);
    const count = Math.round(Math.abs(value - current) / step);
    for (let i = 0; i < count; i++) await slider.press(value > current ? "ArrowRight" : "ArrowLeft");
    await expect(slider).toHaveValue(String(value));
}

async function selectTime(input: Locator, value: string) {
    const popup = await openDateTimePicker(input);
    const [hour, minute] = value.split(":").map(Number);
    await setSlider(popup.locator('input[name="hours"]'), hour);
    await setSlider(popup.locator('input[name="minutes"]'), minute);
    return popup;
}

async function selectDate(input: Locator, value: string) {
    const popup = await openDateTimePicker(input);
    const [year, month, day] = value.split("-").map(Number);
    await popup.locator(".air-datepicker-nav--title").click();
    await popup.locator(".air-datepicker-nav--title").click();
    await popup.locator(`.air-datepicker-cell.-year-[data-juju-year="${year}"]`).click();
    await popup.locator(`.air-datepicker-cell.-month-[data-juju-month="${month}"]`).click();
    await popup.locator(`.air-datepicker-cell.-day-:not(.-other-month-)`).filter({ hasText: new RegExp(`^${day}$`) }).click();
    return popup;
}

async function selectDateTime(input: Locator, value: string) {
    const [date, time] = value.split(" ");
    await selectDate(input, date);
    await selectTime(input, time);
    await expect(input).toHaveValue(value);
}

test("overflow text shows and copies complete truncated content", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto("/");
    const [design] = await Promise.all([
        page.waitForEvent("popup"),
        page.getByRole("button", { name: /设计系统工作台/ }).click(),
    ]);
    const section = design.locator("#data");
    const short = section.getByText("简短内容", { exact: true });
    await expect(short).not.toHaveAttribute("tabindex");
    const text = "这是超出单元格宽度的长文本，可以展开查看和复制完整内容。";
    const trigger = section.getByRole("button", { name: `查看完整内容：${text}` });
    await expect(trigger).toBeVisible();
    await trigger.focus();
    await trigger.press("Enter");
    const popover = design.locator(".ju-overflow-popover");
    await expect(popover).toBeVisible();
    await expect(popover.locator(".ju-overflow-full-text")).toHaveText(text);
    await popover.getByRole("button", { name: "复制" }).click();
    await expect(popover.getByRole("status")).toHaveText("已复制");
    expect(await design.evaluate(() => navigator.clipboard.readText())).toBe(text);
    await design.keyboard.press("Escape");
    await expect(popover).toBeHidden();
    await trigger.hover();
    await expect(popover).toBeVisible();
    await trigger.click();
    await popover.getByRole("button", { name: "复制" }).click();
    await expect(popover.getByRole("status")).toHaveText("已复制");
    await design.close();
});

test("reference launcher and settings control the workbench theme", async ({
    page,
}) => {
    await page.goto("/");
    await expect(page.getByText("juju", { exact: true })).toBeVisible();
    const titlebar = page.locator(".main-window .titlebar");
    expect(await titlebar.evaluate((element) => getComputedStyle(element).cursor)).toBe("default");
    await expect(titlebar).not.toHaveAttribute("data-tauri-drag-region");
    await page.getByRole("button", { name: "设置" }).click();
    await page.getByRole("button", { name: "显示设置" }).click();
    await page.getByRole("combobox", { name: "应用主题" }).click();
    await page.getByRole("option", { name: "深色" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.getByRole("button", { name: "关闭设置" }).click();
    const [showcase] = await Promise.all([
        page.waitForEvent("popup"),
        page.getByRole("button", { name: /设计系统工作台/ }).click(),
    ]);
    await expect(
        showcase.getByRole("heading", { name: "Design Tokens" }),
    ).toBeVisible();
    await expect(showcase.locator(".token-card")).toHaveCount(0);
    await expect(showcase.locator(".color-token:not(.layout-token)")).toHaveCount(27);
    await showcase.close();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});

test("button and status examples document each variant and provide a working actions menu", async ({ page }) => {
    await page.goto("/");
    const [design] = await Promise.all([
        page.waitForEvent("popup"),
        page.getByRole("button", { name: /设计系统工作台/ }).click(),
    ]);
    const section = design.locator("#buttons");
    const examples = section.locator(".showcase-example");
    await expect(examples).toHaveCount(16);
    for (const example of await examples.all()) {
        await expect(example.locator("h4")).not.toBeEmpty();
        await expect(example.locator("code")).not.toBeEmpty();
        await expect(example.locator("p")).not.toBeEmpty();
        await expect(example.locator(".showcase-example-preview")).toBeVisible();
        await expect(example).toHaveCSS("border-top-width", "0px");
    }
    await expect(section.getByRole("button", { name: "不可用" })).toBeDisabled();
    await expect(section.getByRole("button", { name: "正在处理" })).toHaveAttribute("aria-busy", "true");
    const more = section.getByRole("button", { name: "更多操作" });
    await more.click();
    for (const name of ["编辑", "复制", "删除"]) {
        await expect(design.getByRole("menuitem", { name })).toBeVisible();
    }
    await design.getByRole("menuitem", { name: "复制" }).click();
    await expect(section.getByRole("status").filter({ hasText: "示例操作：复制" })).toBeVisible();
    await expect(design.getByRole("menu")).toHaveCount(0);
    await more.focus();
    await more.press("Enter");
    await expect(design.getByRole("menu")).toBeVisible();
    await design.keyboard.press("Escape");
    await expect(design.getByRole("menu")).toHaveCount(0);
    await expect(more).toBeFocused();
    await design.close();
});

test("showcase rows highlight on hover and keyboard focus in both themes", async ({ page }) => {
    await page.goto("/");
    const [design] = await Promise.all([
        page.waitForEvent("popup"),
        page.getByRole("button", { name: /设计系统工作台/ }).click(),
    ]);
    const row = design.locator("#forms .showcase-example").filter({ has: design.getByRole("heading", { name: "文本输入", exact: true }) });
    const neighbor = design.locator("#forms .showcase-example").filter({ has: design.getByRole("heading", { name: "字段提醒图标", exact: true }) });
    const hoverColor = () => design.evaluate(() => {
        const probe = document.createElement("span");
        probe.style.color = "var(--surface-hover)";
        document.body.appendChild(probe);
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
    });
    for (const theme of ["light", "dark"]) {
        await design.locator("html").evaluate((element, value) => element.setAttribute("data-theme", value), theme);
        const color = await hoverColor();
        await row.hover({ position: { x: 8, y: 8 } });
        await expect(row).toHaveCSS("background-color", color);
        await expect(neighbor).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
        await design.locator(".showcase-sidebar").hover();
        await expect(row).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
        const input = row.getByRole("textbox", { name: "名称", exact: true });
        await input.focus();
        await expect(input).toBeFocused();
        await expect(row).toHaveCSS("background-color", color);
        await expect(input).toHaveCSS("outline-style", "solid");
        await input.blur();
    }
    await design.emulateMedia({ reducedMotion: "reduce" });
    await expect(row).toHaveCSS("transition-duration", "0s");
    await design.close();
});

test("date and time pickers use bounded sliders and native navigation visuals", async ({ page }) => {
    await page.goto("/");
    const [design] = await Promise.all([
        page.waitForEvent("popup"),
        page.getByRole("button", { name: /设计系统工作台/ }).click(),
    ]);
    const pickerFor = async (name: string) => {
        const input = design.getByRole("textbox", { name, exact: true });
        const id = await input.getAttribute("id");
        await input.click();
        const picker = design.locator(`.air-datepicker.juju-air-picker-${id!.replace(/[^a-zA-Z0-9_-]/g, "")}`);
        await expect(picker).toHaveClass(/-juju-visible-/);
        return { input, picker };
    };

    const { input: dateInput, picker: date } = await pickerFor("计划日期");
    await expect(date.locator(".air-datepicker--pointer")).toBeVisible();
    const pointerCenterOffset = await date.evaluate((element) => {
        const popup = element.getBoundingClientRect();
        const arrow = element.querySelector(".air-datepicker--pointer")!.getBoundingClientRect();
        return Math.abs(arrow.left + arrow.width / 2 - (popup.left + popup.width / 2));
    });
    expect(pointerCenterOffset).toBeLessThan(2);
    await expect(date.locator(".air-datepicker-body--cells.-days- .air-datepicker-cell")).toHaveCount(42);
    await expect(date.locator(".air-datepicker-nav--action svg").first()).toHaveCSS("width", "32px");
    const dayColor = await date.locator(".air-datepicker-body--day-name").first().evaluate((element) => getComputedStyle(element).color);
    const mutedColor = await date.locator(".air-datepicker-nav--action path").first().evaluate((element) => getComputedStyle(element).stroke);
    expect(dayColor).not.toBe(mutedColor);
    await expect(date).toHaveCSS("transform-origin", /^[\d.]+px 0px/);
    const openAnimation = await date.evaluate((element) => element.getAnimations().map((animation) => ({
        duration: animation.effect?.getTiming().duration,
        easing: animation.effect?.getTiming().easing,
        frames: (animation.effect as KeyframeEffect).getKeyframes().map((frame) => frame.transform),
    })));
    expect(openAnimation.some((animation) => animation.duration === 520 && animation.frames.some((frame) => frame?.includes("rotateX(-88deg)")))).toBe(true);
    await dateInput.press("Escape");
    await design.getByRole("textbox", { name: "名称", exact: true }).focus();
    await dateInput.focus();
    await expect(date).toHaveClass(/-juju-visible-/);
    await date.evaluate(async (element) => { await Promise.allSettled(element.getAnimations().map((animation) => animation.finished)); });
    await expect(date).toBeVisible();

    const { input: timeInput, picker: time } = await pickerFor("计划时间");
    await expect(time.locator(".air-datepicker--time")).toHaveCSS("border-top-width", "0px");
    const hours = time.locator('input[name="hours"]');
    const minutes = time.locator('input[name="minutes"]');
    await expect(hours).toHaveAttribute("min", "0");
    await expect(hours).toHaveAttribute("max", "23");
    await expect(minutes).toHaveAttribute("min", "0");
    await expect(minutes).toHaveAttribute("max", "59");
    await expect(timeInput).toHaveAttribute("readonly", "");
    await selectTime(timeInput, "23:59");
    await expect(timeInput).not.toHaveAttribute("aria-invalid", "true");
    await expect(timeInput).toHaveValue("23:59");
    await timeInput.focus();
    await timeInput.press("Escape");

    const { input: boundedInput, picker: bounded } = await pickerFor("时间范围与步长");
    await expect(bounded.locator('input[name="hours"]')).toHaveAttribute("min", "8");
    await expect(bounded.locator('input[name="hours"]')).toHaveAttribute("max", "18");
    await expect(bounded.locator('input[name="minutes"]')).toHaveAttribute("step", "5");
    await expect(bounded.locator('input[name="minutes"]')).toHaveAttribute("max", "59");
    await selectTime(boundedInput, "18:00");
    await expect(boundedInput).toHaveValue("18:00");
    await design.getByRole("textbox", { name: "名称", exact: true }).focus();
    await boundedInput.click();
    await expect(bounded.locator('input[name="minutes"]')).toHaveAttribute("max", "0");

    await design.getByRole("textbox", { name: "名称", exact: true }).focus();
    const { picker: datetime } = await pickerFor("日期和时间");
    await expect(datetime.locator(".air-datepicker--time")).toHaveCSS("border-top-width", "1px");
    await expect(datetime.locator(".air-datepicker--pointer")).toBeVisible();
    await expect(datetime.locator('input[name="hours"]')).toHaveAttribute("max", "23");
    await expect(datetime.locator('input[name="minutes"]')).toHaveAttribute("max", "59");
    await design.close();
});

test("time popup clears selected time while preserving slider position", async ({ page }) => {
    await page.goto("/");
    const [design] = await Promise.all([
        page.waitForEvent("popup"),
        page.getByRole("button", { name: /设计系统工作台/ }).click(),
    ]);
    const input = design.getByRole("textbox", { name: "计划时间", exact: true });
    await selectTime(input, "14:18");
    const id = (await input.getAttribute("id"))!.replace(/[^a-zA-Z0-9_-]/g, "");
    const popup = design.locator(`.air-datepicker.juju-air-picker-${id}`);
    const hours = popup.locator('input[name="hours"]');
    const minutes = popup.locator('input[name="minutes"]');
    await expect(hours).toHaveValue("14");
    await expect(minutes).toHaveValue("18");
    await design.getByRole("button", { name: "清空计划时间" }).click();
    await expect(input).toHaveValue("");
    await expect(popup).toHaveClass(/-juju-time-empty-/);
    await expect(hours).toHaveValue("14");
    await expect(minutes).toHaveValue("18");
    await minutes.focus();
    await minutes.press("ArrowRight");
    await expect(input).toHaveValue("14:19");
    await expect(popup).not.toHaveClass(/-juju-time-empty-/);
    await design.getByRole("button", { name: "清空计划时间" }).focus();
    await design.keyboard.press("Enter");
    await expect(input).toHaveValue("");
    await design.getByRole("textbox", { name: "备注", exact: true }).click();
    await input.click();
    await expect(input).toHaveValue("");
    await expect(popup).toHaveClass(/-juju-time-empty-/);
    await expect(minutes).toHaveValue("19");
    await minutes.click();
    await expect(input).not.toHaveValue("");
    await input.focus();
    await input.press("Escape");
    const bounded = design.getByRole("textbox", { name: "时间范围与步长", exact: true });
    await bounded.click();
    const boundedId = (await bounded.getAttribute("id"))!.replace(/[^a-zA-Z0-9_-]/g, "");
    const boundedPopup = design.locator(`.air-datepicker.juju-air-picker-${boundedId}`);
    await expect(boundedPopup.locator('input[name="minutes"]')).toHaveValue("30");
    await design.getByRole("button", { name: "清空时间范围与步长" }).click();
    await expect(bounded).toHaveValue("");
    const boundedMinutes = boundedPopup.locator('input[name="minutes"]');
    await expect(boundedMinutes).toHaveValue("30");
    await boundedMinutes.focus();
    await boundedMinutes.press("ArrowRight");
    await expect(bounded).toHaveValue("09:35");
    await boundedMinutes.press("ArrowRight");
    await expect(bounded).toHaveValue("09:40");
    await bounded.click();
    await design.getByRole("button", { name: "清空时间范围与步长" }).click();
    await expect(bounded).toHaveValue("");
    await boundedMinutes.focus();
    await boundedMinutes.press("ArrowLeft");
    await expect(bounded).toHaveValue("09:35");
    const dateTime = design.getByRole("textbox", { name: "日期和时间", exact: true });
    await dateTime.click();
    const datetimeId = (await dateTime.getAttribute("id"))!.replace(/[^a-zA-Z0-9_-]/g, "");
    await expect(design.locator(`.air-datepicker.juju-air-picker-${datetimeId} [data-juju-time-toggle]`)).toHaveCount(0);
    await design.close();
});

test("clearing a dragged time preserves the rendered slider thumb positions", async ({ page }) => {
    await page.goto("/");
    const [design] = await Promise.all([
        page.waitForEvent("popup"),
        page.getByRole("button", { name: /设计系统工作台/ }).click(),
    ]);
    await design.emulateMedia({ reducedMotion: "reduce" });
    await design.evaluate(() => { document.documentElement.dataset.theme = "light"; });
    const input = design.getByRole("textbox", { name: "时间范围与步长", exact: true });
    await input.click();
    const id = (await input.getAttribute("id"))!.replace(/[^a-zA-Z0-9_-]/g, "");
    const popup = design.locator(`.air-datepicker.juju-air-picker-${id}`);
    const hours = popup.locator('input[name="hours"]');
    const minutes = popup.locator('input[name="minutes"]');
    const box = (await hours.boundingBox())!;
    await design.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2);
    await design.mouse.down();
    await design.mouse.move(box.x + box.width * 0.31, box.y + box.height / 2, { steps: 12 });
    await design.mouse.up();
    await expect(input).toHaveValue("11:30");
    await expect(hours).toHaveAttribute("min", "8");
    await expect(hours).toHaveAttribute("max", "18");
    await expect(minutes).toHaveAttribute("step", "5");

    const measureThumbs = async () => {
        const boxes = await Promise.all([hours.boundingBox(), minutes.boundingBox()]);
        const image = (await design.screenshot()).toString("base64");
        return design.evaluate(async ({ image, boxes }) => {
            const bitmap = new Image();
            bitmap.src = `data:image/png;base64,${image}`;
            await bitmap.decode();
            const canvas = document.createElement("canvas");
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
            const context = canvas.getContext("2d")!;
            context.drawImage(bitmap, 0, 0);
            const scale = bitmap.width / window.innerWidth;
            return boxes.map((box) => {
                if (!box) throw new Error("Slider is not visible");
                // The two short dark runs are the thumb's left and right borders.
                const pixels = context.getImageData(
                    Math.floor(box.x * scale), Math.round((box.y + box.height / 2 - 5) * scale),
                    Math.floor(box.width * scale), 1,
                ).data;
                const runs: [number, number][] = [];
                let start = -1;
                for (let x = 0; x < pixels.length / 4; x++) {
                    const offset = x * 4;
                    const dark = pixels[offset] < 245 || pixels[offset + 1] < 245 || pixels[offset + 2] < 245;
                    if (dark && start < 0) start = x;
                    if (!dark && start >= 0) { runs.push([start, x - 1]); start = -1; }
                }
                if (runs.length !== 2) throw new Error(`Could not locate thumb borders: ${JSON.stringify(runs)}`);
                return (runs[0][0] + runs[1][1]) / (2 * scale);
            });
        }, { image, boxes });
    };

    const before = await measureThumbs();
    await design.getByRole("button", { name: "清空时间范围与步长" }).click();
    await expect(input).toHaveValue("");
    await expect(hours).toHaveValue("11");
    await expect(minutes).toHaveValue("30");
    await expect(hours).toHaveAttribute("min", "8");
    await expect(hours).toHaveAttribute("max", "18");
    const after = await measureThumbs();
    expect(Math.abs(after[0] - before[0])).toBeLessThanOrEqual(2);
    expect(Math.abs(after[1] - before[1])).toBeLessThanOrEqual(2);
    const currentBox = (await hours.boundingBox())!;
    await design.mouse.click(currentBox.x + after[0], currentBox.y + currentBox.height / 2);
    await expect(input).toHaveValue("11:30");
    await expect(hours).toHaveAttribute("min", "8");
    await expect(hours).toHaveAttribute("max", "18");
    const reselected = await measureThumbs();
    expect(Math.abs(reselected[0] - before[0])).toBeLessThanOrEqual(2);
    expect(Math.abs(reselected[1] - before[1])).toBeLessThanOrEqual(2);
    await design.close();
});

test("bounded time sliders enforce limits while changing hours", async ({ page }) => {
    await page.goto("/");
    const [design] = await Promise.all([
        page.waitForEvent("popup"),
        page.getByRole("button", { name: /设计系统工作台/ }).click(),
    ]);
    const input = design.getByRole("textbox", { name: "时间范围与步长", exact: true });
    await selectTime(input, "16:55");
    const id = (await input.getAttribute("id"))!.replace(/[^a-zA-Z0-9_-]/g, "");
    const popup = design.locator(`.air-datepicker.juju-air-picker-${id}`);
    const hours = popup.locator('input[name="hours"]');
    const minutes = popup.locator('input[name="minutes"]');
    await hours.dispatchEvent("mousedown");
    await hours.focus();
    await hours.press("ArrowRight");
    await expect(input).toHaveValue("17:55");
    await hours.press("ArrowRight");
    await expect(input).toHaveValue("18:00");
    await expect(input).not.toHaveAttribute("aria-invalid", "true");
    await expect(minutes).toHaveAttribute("max", "0");
    await hours.press("ArrowLeft");
    await expect(input).toHaveValue("17:00");
    await expect(minutes).toHaveAttribute("max", "59");
    await hours.press("Home");
    await expect(input).toHaveValue("08:00");
    await hours.press("End");
    await expect(input).toHaveValue("18:00");
    await hours.press("Home");
    await minutes.focus();
    await minutes.press("End");
    await expect(input).toHaveValue("08:55");
    const track = (await hours.boundingBox())!;
    await design.mouse.move(track.x + 6, track.y + track.height / 2);
    await design.mouse.down();
    await design.mouse.move(track.x + track.width - 6, track.y + track.height / 2, { steps: 12 });
    await design.mouse.up();
    await expect(input).toHaveValue("18:00");
    await expect(minutes).toHaveAttribute("max", "0");
    await design.close();
});

test("field indicators document their types and bounded picker examples", async ({ page }) => {
    await page.goto("/");
    const [design] = await Promise.all([
        page.waitForEvent("popup"),
        page.getByRole("button", { name: /设计系统工作台/ }).click(),
    ]);
    const legend = design.locator(".showcase-validation-indicators");
    for (const [label, code] of [["提示", "info"], ["警告", "warning"], ["错误", "error"], ["成功", "success"]]) {
        const row = legend.locator(".showcase-validation-indicator").filter({ has: design.getByText(code, { exact: true }) });
        await expect(row.getByRole("button", { name: `查看${label}信息` })).toBeVisible();
        await row.getByRole("button", { name: `查看${label}信息` }).click();
        await expect(design.locator(".ju-validation-popover")).toBeVisible();
        await design.keyboard.press("Escape");
    }
    const input = design.getByRole("textbox", { name: "时间范围与步长", exact: true });
    await expect(input).toHaveAccessibleDescription(/08:00.*18:00.*5 分钟/);
    const heading = input.locator("xpath=../..").locator(".ju-field-heading");
    await heading.getByRole("button", { name: "查看提示信息" }).click();
    await expect(design.locator(".ju-validation-popover").getByText("此示例允许选择 08:00 至 18:00（包含边界），分钟步长为 5 分钟。")).toBeVisible();
    await design.keyboard.press("Escape");
    await expect(input).toHaveAttribute("readonly", "");
    const popup = await openDateTimePicker(input);
    await expect(popup.locator('input[name="hours"]')).toHaveAttribute("max", "18");
    const date = design.getByRole("textbox", { name: "日期范围限制", exact: true });
    await expect(date).toHaveAccessibleDescription("提示：可选择 2026-11-01 至 2026-11-30（包含起止日期）。");
    const dateHeading = date.locator("xpath=../..").locator(".ju-field-heading");
    await dateHeading.getByRole("button", { name: "查看提示信息" }).click();
    await expect(design.locator(".ju-validation-popover")).toContainText("可选择 2026-11-01 至 2026-11-30（包含起止日期）。");
    await design.keyboard.press("Escape");
    const datePopup = await openDateTimePicker(date);
    await datePopup.locator(".air-datepicker-cell.-day-:not(.-other-month-)").filter({ hasText: /^1$/ }).click();
    await expect(date).toHaveValue("2026-11-01");
    await expect(datePopup.locator('.air-datepicker-cell.-day-.-other-month-[data-date="31"]')).toHaveClass(/-disabled-/);
    await design.close();
});

test("selects dismiss without blocking the next control and retain keyboard semantics", async ({ page }) => {
    await page.goto("/");
    const [design] = await Promise.all([
        page.waitForEvent("popup"),
        page.getByRole("button", { name: /设计系统工作台/ }).click(),
    ]);
    const select = design.getByRole("combobox", { name: "工具分类" });
    const date = design.getByRole("textbox", { name: "计划日期", exact: true });
    await select.evaluate((element) => Object.assign(element.style, { position: "fixed", top: "20px", left: "20px", width: "240px", zIndex: "1000" }));
    await date.evaluate((element) => Object.assign(element.style, { position: "fixed", top: "140px", left: "20px", width: "240px", zIndex: "1000" }));
    const closedBorder = await select.evaluate((element) => getComputedStyle(element).borderTopColor);
    await select.click();
    await expect(select).toHaveAttribute("aria-expanded", "true");
    expect(await select.evaluate((element) => getComputedStyle(element).borderTopColor)).not.toBe(closedBorder);
    await date.click();
    await expect(select).toHaveAttribute("aria-expanded", "false");
    await expect(date).toBeFocused();
    const dateId = (await date.getAttribute("id"))!.replace(/[^a-zA-Z0-9_-]/g, "");
    await expect(design.locator(`.air-datepicker.juju-air-picker-${dateId}`)).toHaveClass(/-juju-visible-/);
    await select.click();
    await expect(select).toHaveAttribute("aria-expanded", "true");
    await design.getByRole("option", { name: "数据工具" }).click();
    await expect(select).toHaveText(/数据工具/);
    await expect(select).toBeFocused();
    await select.press("ArrowDown");
    await select.press("Home");
    await select.press("Enter");
    await expect(select).toHaveText(/通用工具/);
    await expect(select).toBeFocused();
    await select.press("ArrowDown");
    await select.press("Escape");
    await expect(select).toHaveAttribute("aria-expanded", "false");
    await expect(select).toBeFocused();
    await select.press("ArrowDown");
    await select.press("Tab");
    await expect(select).toHaveAttribute("aria-expanded", "false");
    const grouped = design.getByRole("combobox", { name: "分组选项" });
    await expect(grouped).toBeFocused();
    await grouped.press("ArrowDown");
    await expect(design.getByRole("option", { name: "不可用选项" })).toHaveAttribute("aria-disabled", "true");
    await grouped.press("End");
    await grouped.press("Enter");
    await expect(grouped).toHaveText("JSON");
    await expect(grouped).toBeFocused();
    await design.close();
});

test("range pickers select complete ranges and clear explicitly", async ({ page }) => {
    await page.goto("/");
    const [design] = await Promise.all([
        page.waitForEvent("popup"),
        page.getByRole("button", { name: /设计系统工作台/ }).click(),
    ]);
    const input = design.getByRole("textbox", { name: "日期范围", exact: true });
    await expect(input).toHaveAttribute("readonly", "");
    await input.click();
    const rangeId = (await input.getAttribute("id"))!.replace(/[^a-zA-Z0-9_-]/g, "");
    const popup = design.locator(`.air-datepicker.juju-air-picker-${rangeId}`);
    await expect(popup).toBeVisible();
    await popup.locator(".air-datepicker-cell.-day-:not(.-other-month-)").nth(4).click();
    await expect(input).not.toHaveValue("");
    await popup.locator(".air-datepicker-cell.-day-:not(.-other-month-)").nth(8).click();
    await expect(input).toHaveValue(/ → /);
    const previous = await input.inputValue();
    await popup.locator(".air-datepicker-cell.-day-:not(.-other-month-)").nth(4).click();
    await expect(input).not.toHaveValue(previous);
    await expect(input).not.toHaveValue(/ → /);
    await popup.locator(".air-datepicker-cell.-day-:not(.-other-month-)").nth(4).click();
    let [endpointStart, endpointEnd] = (await input.inputValue()).split(" → ");
    expect(endpointStart).toBe(endpointEnd);
    await popup.locator(".air-datepicker-cell.-day-:not(.-other-month-)").nth(8).click();
    await popup.locator(".air-datepicker-cell.-day-:not(.-other-month-)").nth(10).click();
    await popup.locator(".air-datepicker-cell.-day-:not(.-other-month-)").nth(9).click();
    await popup.locator(".air-datepicker-cell.-day-:not(.-other-month-)").nth(9).click();
    const single = await input.inputValue();
    [endpointStart, endpointEnd] = single.split(" → ");
    expect(endpointStart).toBe(endpointEnd);
    await input.press("Delete");
    await expect(input).toHaveValue(single);
    await design.getByRole("button", { name: "清空日期范围", exact: true }).click();
    await expect(input).toHaveValue("");
    await design.close();
});

test("preset ranges share the calendar and follow the bound range", async ({ page }) => {
    await page.goto("/");
    const [design] = await Promise.all([
        page.waitForEvent("popup"),
        page.getByRole("button", { name: /设计系统工作台/ }).click(),
    ]);
    const input = design.getByRole("textbox", { name: "预设日期范围", exact: true });
    await input.click();
    const id = (await input.getAttribute("id"))!.replace(/[^a-zA-Z0-9_-]/g, "");
    const popup = design.locator(`.air-datepicker.juju-air-picker-${id}`);
    const presets = popup.getByRole("group", { name: "日期范围预设" });
    await expect(presets.getByRole("button")).toHaveCount(6);
    await expect(presets.getByRole("button", { name: "本月", exact: true })).toHaveAttribute("aria-pressed", "false");
    await presets.getByRole("button", { name: "本月", exact: true }).click();
    await expect(input).toHaveValue(/ → /);
    await expect(popup).toBeVisible();
    await expect(presets.getByRole("button", { name: "本月", exact: true })).toHaveAttribute("aria-pressed", "true");
    await popup.locator(".air-datepicker-cell.-day-:not(.-other-month-)").nth(9).click();
    await expect(presets.locator('[aria-pressed="true"]')).toHaveCount(0);
    await presets.getByRole("button", { name: "本月", exact: true }).click();
    await expect(presets.getByRole("button", { name: "本月", exact: true })).toHaveAttribute("aria-pressed", "true");
    await design.getByRole("button", { name: "清空预设日期范围" }).click();
    await expect(input).toHaveValue("");
    await expect(presets.getByRole("button", { name: "本月", exact: true })).toHaveAttribute("aria-pressed", "false");
    await design.close();
});

test("date pickers reopen at their committed date and show today consistently", async ({ page }) => {
    await page.goto("/");
    const [design] = await Promise.all([
        page.waitForEvent("popup"),
        page.getByRole("button", { name: /设计系统工作台/ }).click(),
    ]);
    const date = design.getByRole("textbox", { name: "开始日期", exact: true });
    const range = design.getByRole("textbox", { name: "日期范围", exact: true });
    const preset = design.getByRole("textbox", { name: "预设日期范围", exact: true });
    let todayMonth = "";
    for (const input of [date, range, preset]) {
        const popup = await openDateTimePicker(input);
        const title = popup.locator(".air-datepicker-nav--title");
        const month = await title.innerText();
        if (!todayMonth) todayMonth = month;
        expect(month).toBe(todayMonth);
        const today = popup.locator(".air-datepicker-cell.-juju-business-today-:not(.-other-month-)");
        await expect(today).toHaveCount(1);
        await expect(today).toHaveCSS("box-shadow", "none");
        await popup.locator(".air-datepicker-nav--action").last().click();
        await expect(title).not.toHaveText(month);
        await design.locator(".showcase-sidebar").click({ position: { x: 8, y: 8 } });
        await expect(popup).toBeHidden();
        await openDateTimePicker(input);
        await expect(title).toHaveText(month);
        await design.locator(".showcase-sidebar").click({ position: { x: 8, y: 8 } });
    }
    const selected = design.getByRole("textbox", { name: "计划日期", exact: true });
    const popup = await openDateTimePicker(selected);
    const selectedMonth = await popup.locator(".air-datepicker-nav--title").innerText();
    await expect(popup.locator(".air-datepicker-cell.-day-.-selected-")).toHaveText("21");
    await popup.locator(".air-datepicker-nav--action").last().click();
    await design.locator(".showcase-sidebar").click({ position: { x: 8, y: 8 } });
    await openDateTimePicker(selected);
    await expect(popup.locator(".air-datepicker-nav--title")).toHaveText(selectedMonth);
    await expect(selected).toHaveValue("2026-11-21");
    await design.close();
});

test("range drafts are cancelled on close and committed ranges determine reopening month", async ({ page }) => {
    await page.goto("/");
    const [design] = await Promise.all([
        page.waitForEvent("popup"),
        page.getByRole("button", { name: /设计系统工作台/ }).click(),
    ]);
    for (const name of ["日期范围", "预设日期范围"]) {
        const input = design.getByRole("textbox", { name, exact: true });
        let popup = await openDateTimePicker(input);
        await popup.locator(".air-datepicker-nav--action").last().click();
        const selectedMonth = await popup.locator(".air-datepicker-nav--title").innerText();
        const days = popup.locator(".air-datepicker-cell.-day-:not(.-other-month-)");
        await days.nth(8).click();
        await expect(input).not.toHaveValue(/ → /);
        await days.nth(4).click();
        const committed = await input.inputValue();
        const [start, end] = committed.split(" → ");
        expect(start < end).toBe(true);
        await days.nth(6).click();
        await expect(input).not.toHaveValue(committed);
        await design.locator(".showcase-sidebar").click({ position: { x: 8, y: 8 } });
        await expect(input).toHaveValue(committed);
        popup = await openDateTimePicker(input);
        await expect(popup.locator(".air-datepicker-nav--title")).toHaveText(selectedMonth);
        await popup.locator(".air-datepicker-nav--action").last().click();
        await design.locator(".showcase-sidebar").click({ position: { x: 8, y: 8 } });
        popup = await openDateTimePicker(input);
        await expect(popup.locator(".air-datepicker-nav--title")).toHaveText(selectedMonth);
        await design.locator(".showcase-sidebar").click({ position: { x: 8, y: 8 } });
    }
    await design.close();
});

test("data and feedback components use individual showcase rows", async ({ page }) => {
    await page.goto("/");
    const [design] = await Promise.all([
        page.waitForEvent("popup"),
        page.getByRole("button", { name: /设计系统工作台/ }).click(),
    ]);
    const data = design.locator("#data");
    const feedback = design.locator("#feedback");
    await expect(data.locator(".showcase-example")).toHaveCount(5);
    await expect(feedback.locator(".showcase-example")).toHaveCount(7);
    await expect(data.locator(".component-card")).toHaveCount(0);
    await expect(feedback.locator(".component-card")).toHaveCount(0);
    const table = data.getByRole("region", { name: "数据表格" });
    await expect(table.locator('[data-slot="table"]')).toHaveCount(1);
    await data.getByRole("searchbox", { name: "搜索" }).fill("Toto");
    await expect(table.getByRole("cell", { name: "Toto 提醒" })).toBeVisible();
    await expect(table.getByRole("cell", { name: "JSON 文档" })).toHaveCount(0);
    await feedback.getByRole("button", { name: "打开弹窗" }).click();
    await expect(design.getByRole("dialog", { name: "示例弹窗" })).toBeVisible();
    await design.getByRole("button", { name: "完成", exact: true }).click();
    await feedback.getByRole("tab", { name: "详情" }).click();
    await expect(feedback.getByText("第二个面板内容。")).toBeVisible();
    await design.close();
});

test("form showcase exposes checkbox icons and keyboard tooltips", async ({ page }) => {
    await page.goto("/");
    const [design] = await Promise.all([
        page.waitForEvent("popup"),
        page.getByRole("button", { name: /设计系统工作台/ }).click(),
    ]);
    const mixed = design.getByRole("checkbox", { name: "部分选中" });
    await expect(mixed).toHaveAttribute("aria-checked", "mixed");
    await expect(mixed.locator(".ju-checkbox-minus")).toBeVisible();
    await expect(mixed.locator(".ju-checkbox-check")).toBeHidden();
    const tooltipTrigger = design.getByRole("button", { name: "悬停或聚焦" });
    await design.bringToFront();
    await tooltipTrigger.scrollIntoViewIfNeeded();
    await design.getByRole("switch", { name: "无效开关" }).focus();
    await design.keyboard.press("Tab");
    await design.keyboard.press("Tab");
    await expect(design.getByRole("tooltip", { name: "保存当前内容" })).toBeVisible();
    await design.keyboard.press("Escape");
    await expect(design.getByRole("tooltip", { name: "保存当前内容" })).toBeHidden();
    await design.close();
});

test("form controls share a compact visible focus outline", async ({ page }) => {
    await page.goto("/");
    const [design] = await Promise.all([
        page.waitForEvent("popup"),
        page.getByRole("button", { name: /设计系统工作台/ }).click(),
    ]);
    for (const name of ["名称", "备注", "错误示例"]) {
        const field = design.getByRole("textbox", { name, exact: true });
        await field.focus();
        await expect(field).toHaveCSS("outline-width", "2px");
        await expect(field).toHaveCSS("outline-offset", "0px");
        if (name === "错误示例") {
            await expect(field).toHaveAttribute("aria-invalid", "true");
            expect(await field.evaluate((node) => getComputedStyle(node).borderTopColor)).toBe(
                await field.evaluate((node) => getComputedStyle(node).outlineColor),
            );
        }
    }
    await design.close();
});

test("focus showcase covers keyboard, pointer, errors and forced colors", async ({ page }) => {
    await page.goto("/");
    const [design] = await Promise.all([
        page.waitForEvent("popup"),
        page.getByRole("button", { name: /设计系统工作台/ }).click(),
    ]);
    const demo = design.locator("#focus-demo");
    const button = demo.getByRole("button", { name: "焦点示例按钮", exact: true });
    const icon = demo.getByRole("button", { name: "焦点示例图标按钮" });
    const link = demo.getByRole("link", { name: "焦点示例链接" });
    const normal = demo.getByRole("textbox", { name: "焦点示例普通输入" });
    const warning = demo.getByRole("textbox", { name: "焦点示例警告输入" });
    const error = demo.getByRole("textbox", { name: "焦点示例错误输入" });
    await button.focus();
    await button.press("Tab");
    await expect(icon).toBeFocused();
    await expect(icon).toHaveCSS("outline-width", "2px");
    await icon.press("Tab");
    await expect(link).toBeFocused();
    await expect(link).toHaveCSS("outline-width", "2px");
    await link.press("Tab");
    await expect(normal).toBeFocused();
    await normal.click();
    await expect(normal).toHaveCSS("outline-width", "2px");
    const normalColor = await normal.evaluate((element) => getComputedStyle(element).outlineColor);
    await warning.click();
    await expect(warning).not.toHaveAttribute("aria-invalid", "true");
    await expect(warning).toHaveCSS("outline-color", normalColor);
    await error.click();
    await expect(error).toHaveAttribute("aria-invalid", "true");
    const errorColor = await error.evaluate((element) => getComputedStyle(element).borderColor);
    await expect(error).toHaveCSS("outline-color", errorColor);
    expect(errorColor).not.toBe(normalColor);
    const select = demo.getByRole("combobox", { name: "焦点示例选择器", exact: true });
    await select.click();
    await expect(select).toHaveCSS("outline-width", "2px");
    await expect(select).toHaveCSS("outline-color", normalColor);
    await select.press("Escape");
    const invalidSelect = demo.getByRole("combobox", { name: "焦点示例错误选择器", exact: true });
    await invalidSelect.click();
    await expect(invalidSelect).toHaveCSS("outline-color", errorColor);
    await invalidSelect.press("Escape");
    for (const fieldName of ["焦点示例多行输入", "焦点示例日期", "焦点示例日期范围", "焦点示例时间", "焦点示例日期时间"]) {
        const field = demo.getByRole("textbox", { name: fieldName, exact: true });
        await field.focus();
        await expect(field).toHaveCSS("outline-width", "2px");
    }
    await demo.getByRole("checkbox", { name: "焦点示例复选框" }).focus();
    await expect(demo.getByRole("checkbox", { name: "焦点示例复选框" })).toHaveCSS("outline-width", "2px");
    await design.keyboard.press("Tab");
    await expect(demo.getByRole("switch", { name: "焦点示例开关" })).toBeFocused();
    await expect(demo.getByRole("switch", { name: "焦点示例开关" })).toHaveCSS("outline-width", "2px");
    await design.keyboard.press("Tab");
    await expect(demo.getByRole("button", { name: "焦点示例菜单" })).toBeFocused();
    await design.keyboard.press("Enter");
    const menuItem = design.getByRole("menuitem", { name: "焦点菜单选项" });
    await expect(menuItem).toBeFocused();
    await expect(menuItem).toHaveCSS("outline-width", "2px");
    await design.keyboard.press("Escape");
    const radio = demo.getByRole("radio", { name: "焦点单选一" });
    await radio.focus();
    await expect(radio).toHaveCSS("outline-width", "2px");
    const tab = demo.getByRole("tab", { name: "焦点标签一" });
    await tab.focus();
    await expect(tab).toHaveCSS("outline-width", "2px");
    await design.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
    await error.focus();
    await expect(error).toHaveCSS("outline-color", await error.evaluate((element) => getComputedStyle(element).borderColor));
    await design.emulateMedia({ forcedColors: "active" });
    await error.focus();
    await expect(error).toHaveCSS("outline-style", "solid");
    await expect(error).toHaveCSS("outline-width", "2px");
    await design.close();
});

test("date picker browses year and month without committing and locks popup direction", async ({ page }) => {
    await page.goto("/");
    const [design] = await Promise.all([
        page.waitForEvent("popup"),
        page.getByRole("button", { name: /设计系统工作台/ }).click(),
    ]);
    const input = design.getByRole("textbox", { name: "计划日期", exact: true });
    await selectDate(input, "2026-03-31");
    await input.press("Escape");
    await design.getByRole("textbox", { name: "名称", exact: true }).focus();
    await design.evaluate((id) => {
        const el = document.getElementById(id) as HTMLElement;
        Object.assign(el.style, { position: "fixed", top: "auto", bottom: "20px", left: "20px", zIndex: "1000" });
    }, (await input.getAttribute("id"))!);
    await design.waitForTimeout(400);
    await input.click();
    const id = (await input.getAttribute("id"))!.replace(/[^a-zA-Z0-9_-]/g, "");
    const picker = design.locator(`.air-datepicker.juju-air-picker-${id}`);
    await expect(picker).toHaveAttribute("data-popper-placement", /^top/);
    await picker.locator(".air-datepicker-nav--title").click();
    await picker.locator(".air-datepicker-nav--title").click();
    await picker.locator('[data-juju-year="2024"]').click();
    await expect(input).toHaveValue("2026-03-31");
    await expect(picker).toHaveAttribute("data-popper-placement", /^top/);
    await picker.locator('[data-juju-month="2"]').click();
    await expect(input).toHaveValue("2026-03-31");
    await expect(picker).toHaveAttribute("data-popper-placement", /^top/);
    await picker.locator(".air-datepicker-cell.-day-:not(.-other-month-)").filter({ hasText: /^29$/ }).click();
    await expect(input).toHaveValue("2024-02-29");
    await picker.locator(".air-datepicker-nav--title").click();
    await picker.locator(".air-datepicker-nav--action").first().click();
    await expect(input).toHaveValue("2024-02-29");
    await picker.locator('[data-juju-month="4"][data-juju-year="2023"]').click();
    await expect(input).toHaveValue("2024-02-29");
    await input.press("Escape");
    await expect(input).toHaveValue("2024-02-29");
    await design.close();
});

test("datetime picker hides time controls while browsing periods and commits only a selected day", async ({ page }) => {
    await page.goto("/");
    const [design] = await Promise.all([
        page.waitForEvent("popup"),
        page.getByRole("button", { name: /设计系统工作台/ }).click(),
    ]);
    const input = design.getByRole("textbox", { name: "日期和时间", exact: true });
    await selectDateTime(input, "2024-04-10 16:21");
    const picker = await openDateTimePicker(input);
    const time = picker.locator(".air-datepicker--time");
    await expect(time).toBeVisible();
    await picker.locator(".air-datepicker-nav--title").click();
    await expect(time).toBeHidden();
    await expect(input).toHaveValue("2024-04-10 16:21");
    await picker.locator(".air-datepicker-nav--title").click();
    await expect(time).toBeHidden();
    await picker.locator('.air-datepicker-cell.-year-[data-juju-year="2023"]').click();
    await expect(time).toBeHidden();
    await expect(input).toHaveValue("2024-04-10 16:21");
    await picker.locator('.air-datepicker-cell.-month-[data-juju-month="5"]').click();
    await expect(time).toBeVisible();
    await expect(input).toHaveValue("2024-04-10 16:21");
    await picker.locator(".air-datepicker-cell.-day-:not(.-other-month-)").filter({ hasText: /^15$/ }).click();
    await expect(input).toHaveValue("2023-05-15 16:21");
    await picker.locator(".air-datepicker-nav--title").click();
    await expect(time).toBeHidden();
    await input.press("Escape");
    await expect(input).toHaveValue("2023-05-15 16:21");
    await design.getByRole("textbox", { name: "名称", exact: true }).focus();
    await openDateTimePicker(input);
    await expect(time).toBeVisible();
    await expect(picker.locator(".air-datepicker-nav--title")).toContainText("2023");
    await design.close();
});

test("rapid picker reopen and switching keep one correctly positioned popup", async ({ page }) => {
    await page.goto("/");
    const [design] = await Promise.all([
        page.waitForEvent("popup"),
        page.getByRole("button", { name: /设计系统工作台/ }).click(),
    ]);
    const names = ["计划日期", "计划时间", "日期和时间", "日期范围"];
    const inputs = await Promise.all(names.map(async (name, index) => {
        const input = design.getByRole("textbox", { name, exact: true });
        await input.evaluate((element, left) => Object.assign(element.style, {
            position: "fixed", top: "auto", bottom: "45px", left: `${left}px`, width: "160px", zIndex: "1000",
        }), 20 + index * 180);
        return input;
    }));
    for (const input of inputs) {
        await input.focus();
        const id = (await input.getAttribute("id"))!.replace(/[^a-zA-Z0-9_-]/g, "");
        const popup = design.locator(`.air-datepicker.juju-air-picker-${id}`);
        await expect(popup).toHaveAttribute("data-popper-placement", /^top/);
        await input.evaluate((element) => { element.blur(); element.focus(); });
        await expect(popup).toHaveAttribute("data-popper-placement", /^top/);
        await expect(popup).toHaveClass(/-juju-visible-/);
        await expect(popup).not.toHaveCSS("overflow-y", "auto");
        await expect(popup).toHaveCount(1);
        await design.waitForTimeout(400);
        await expect(popup).toHaveClass(/-juju-visible-/);
    }
    const first = inputs[0];
    const second = inputs[1];
    await first.focus();
    const duringSwitch = await second.evaluate((element) => {
        element.focus();
        return document.querySelectorAll(".air-datepicker.juju-air-date-picker").length;
    });
    expect(duringSwitch).toBe(1);
    await expect(design.locator(".air-datepicker.juju-air-date-picker.-active-")).toHaveCount(1);
    await design.waitForTimeout(400);
    await expect(design.locator(".air-datepicker.juju-air-date-picker.-active-")).toHaveCount(1);
    await second.evaluate((element) => element.blur());
    await expect(design.locator(".air-datepicker.juju-air-date-picker")).toHaveCount(0);
    await design.close();
});

test("design workbench showcases public components and keeps theme controls stable", async ({ page }) => {
    await page.goto("/");
    const [design] = await Promise.all([
        page.waitForEvent("popup"),
        page.getByRole("button", { name: /设计系统工作台/ }).click(),
    ]);
    await expect(design.locator(".showcase-header")).toHaveCount(0);
    const navigation = design.getByRole("navigation", { name: "设计系统导航" });
    await expect(navigation).toBeVisible();
    await expect(design.locator(".sidebar-heading")).toHaveCount(0);
    await expect(navigation.getByRole("link", { name: "预览环境" })).toBeVisible();
    await expect(design.locator(".showcase-section")).toHaveCount(6);
    for (const section of ["#forms", "#data", "#feedback"]) {
        const borders = await design.locator(`${section} .showcase-example`).evaluateAll((rows) =>
            rows.map((row) => getComputedStyle(row).borderBottomWidth),
        );
        expect(borders.every((width) => width === "0px")).toBe(true);
    }
    for (const heading of ["预览环境", "Design Tokens", "按钮与状态", "表单组件", "数据组件", "弹窗与反馈"]) {
        await expect(design.getByRole("heading", { name: heading })).toBeVisible();
    }
    const headingStyles = await design.locator("#environment h2, #design-tokens h2").evaluateAll((headings) =>
        headings.map((heading) => {
            const style = getComputedStyle(heading);
            return [style.fontFamily, style.fontSize, style.fontWeight, style.lineHeight];
        }),
    );
    expect(headingStyles[0]).toEqual(headingStyles[1]);
    await expect(design.locator("#environment + #design-tokens")).toHaveCount(1);
    await navigation.getByRole("link", { name: "颜色", exact: true }).click();
    await expect(design).toHaveURL(/#token-/);
    await expect(design.locator("#token-颜色")).toBeInViewport();
    await navigation.getByText("组件示例", { exact: true }).click();
    await expect(navigation.getByRole("link", { name: "表单组件" })).toBeHidden();
    await navigation.getByText("组件示例", { exact: true }).click();
    await navigation.getByRole("link", { name: "表单组件" }).click();
    await expect(design.locator("#forms")).toBeInViewport();
    await expect(design.getByRole("button", { name: "返回 Juju" })).toHaveCount(0);
    await expect(design.locator(".token-environment-settings")).toBeVisible();
    await expect(design.locator(".token-environment-settings")).toHaveCSS("border-top-width", "0px");
    await expect(design.locator(".token-environment-settings")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(design.locator(".token-card")).toHaveCount(0);
    await expect(design.locator(".theme-hint")).toHaveCount(0);
    const colorTokens = design.locator(".color-token:not(.layout-token)");
    await expect(colorTokens).toHaveCount(27);
    const swatchColors = await design.locator(".color-token-swatch").evaluateAll((swatches) =>
        swatches.map((swatch) => getComputedStyle(swatch).backgroundColor),
    );
    expect(swatchColors).toHaveLength(27);
    expect(swatchColors.every((color) => color !== "rgba(0, 0, 0, 0)")).toBe(true);
    const colorTokenList = await colorTokens.all();
    for (const [index, token] of colorTokenList.entries()) {
        await expect(token.locator("h4")).not.toBeEmpty();
        await expect(token.locator("code").first()).toHaveText(/^--/);
        const values = swatchColors[index].match(/[\d.]+/g)!.map(Number);
        const toHex = (value: number) => Math.round(value).toString(16).padStart(2, "0").toUpperCase();
        const expectedHex = `#${values.slice(0, 3).map(toHex).join("")}${values[3] === undefined || values[3] >= 1 ? "" : toHex(values[3] * 255)}`;
        await expect(token.locator("code").last()).toHaveText(expectedHex);
        await expect(token.locator("p")).not.toBeEmpty();
        await expect(token.locator(".color-token-example")).not.toBeEmpty();
        await expect(token).toHaveCSS("border-top-width", "0px");
    }
    const firstColorBox = await colorTokens.nth(0).boundingBox();
    const secondColorBox = await colorTokens.nth(1).boundingBox();
    expect(firstColorBox).not.toBeNull();
    expect(secondColorBox).not.toBeNull();
    expect(secondColorBox!.y).toBeGreaterThanOrEqual(firstColorBox!.y + firstColorBox!.height);
    await expect(design.locator('[data-token="--foreground"] .color-token-example')).toHaveClass(/is-text/);
    await expect(design.locator('[data-token="--background"] .color-token-example')).toHaveClass(/is-background/);
    await expect(design.locator('[data-token="--overlay"] code').last()).toHaveText("#0F172A61");
    const headerBoxes = await Promise.all([
        colorTokens.first().locator("h4").boundingBox(),
        colorTokens.first().locator("code").first().boundingBox(),
        colorTokens.first().locator("code").last().boundingBox(),
    ]);
    expect(headerBoxes.every((box) => box && Math.abs(box.y - headerBoxes[0]!.y) < 5)).toBe(true);
    for (const [category, count] of [["圆角", 6], ["边框", 6], ["尺寸", 12], ["间距", 6], ["字体", 12], ["阴影", 3]] as const) {
        const tokens = design.locator(`[id="token-${category}"] .layout-token`);
        await expect(tokens).toHaveCount(count);
        for (const token of await tokens.all()) {
            await expect(token.locator("p")).not.toBeEmpty();
            await expect(token.locator(".layout-token-example")).toBeVisible();
            await expect(token).toHaveCSS("border-top-width", "0px");
        }
        const first = await tokens.nth(0).boundingBox();
        const second = await tokens.nth(1).boundingBox();
        expect(second!.y).toBeGreaterThanOrEqual(first!.y + first!.height);
    }
    await expect(design.locator('[data-token="--radius-lg"] .layout-token-example')).toHaveCSS("border-radius", "10px");
    await expect(design.locator('[data-token="--border-style-dashed"] .layout-token-example')).toHaveCSS("border-top-style", "dashed");
    await expect(design.locator('[data-token="--button-height-lg"] .layout-token-example')).toHaveCSS("height", "40px");
    await expect(design.locator('[data-token="--space-8"] .layout-token-example')).toHaveCSS("column-gap", "32px");
    await expect(design.locator('[data-token="--font-size-xl"] .layout-token-example')).toHaveCSS("font-size", "18px");
    await expect(design.locator('[data-token="--font-weight-semibold"] .layout-token-example')).toHaveCSS("font-weight", "600");
    for (const [variable, height] of [["--line-height-tight", "15px"], ["--line-height-normal", "18px"], ["--line-height-relaxed", "19.2px"]] as const) {
        const example = design.locator(`[data-token="${variable}"] .layout-token-example`);
        await expect(example).toHaveCSS("line-height", height);
        await expect(example.locator("span")).toHaveCount(3);
    }
    for (const variable of ["--shadow-popover", "--shadow-dialog", "--shadow-menu"]) {
        const example = design.locator(`[data-token="${variable}"] .layout-token-example`);
        const [shadow, token] = await example.evaluate((element, name) => [
            getComputedStyle(element).boxShadow,
            getComputedStyle(document.documentElement).getPropertyValue(name).trim(),
        ], variable);
        expect(shadow).not.toBe("none");
        expect(token).not.toBe("");
    }
    for (const [variable, duration, slowDuration] of [["--duration-fast", "0.1s", "0.5s"], ["--duration-normal", "0.16s", "0.8s"], ["--ease-standard", "0.16s", "0.8s"]] as const) {
        const token = design.locator(`[data-token="${variable}"]`);
        const example = token.locator(".motion-token-example");
        const button = example.getByRole("button", { name: /使用示例/ });
        const thumb = example.locator(".motion-token-track:not(.is-slow) .motion-token-thumb");
        const slowThumb = example.locator(".motion-token-track.is-slow:not(.is-linear) .motion-token-thumb");
        await expect(thumb).toHaveCSS("transition-duration", duration);
        await expect(slowThumb).toHaveCSS("transition-duration", slowDuration);
        await expect(thumb).toHaveCSS("transition-timing-function", "cubic-bezier(0.2, 0, 0, 1)");
        await expect(example.getByText("慢放（时长×5）")).toBeVisible();
        if (variable === "--ease-standard") {
            await expect(example.locator(".is-linear .motion-token-thumb")).toHaveCSS("transition-timing-function", "linear");
        }
        await button.click();
        await expect(button).toHaveAttribute("aria-pressed", "true");
        await expect.poll(async () => {
            const [track, dot] = await Promise.all([slowThumb.locator("..").boundingBox(), slowThumb.boundingBox()]);
            return Math.abs(track!.x + track!.width - dot!.x - dot!.width - 2);
        }).toBeLessThan(1);
        await button.click();
        await expect(button).toHaveAttribute("aria-pressed", "false");
    }
    for (const [variable, zIndex] of [["--z-dropdown", "20"], ["--z-popover", "30"], ["--z-dialog", "40"], ["--z-toast", "50"]] as const) {
        const example = design.locator(`[data-token="${variable}"] .layer-token-example`);
        await example.scrollIntoViewIfNeeded();
        await expect(example.locator(".layer-token-item")).toHaveCount(4);
        await expect(example.locator(".is-current")).toHaveCSS("z-index", zIndex);
        const stacked = await example.locator(".layer-token-item").evaluateAll((items) =>
            items.map((item) => ({ z: Number(getComputedStyle(item).zIndex), box: item.getBoundingClientRect().toJSON() })),
        );
        expect(stacked.map((item) => item.z)).toEqual([50, 40, 30, 20]);
        expect(stacked[0].box.left).toBeLessThan(stacked[1].box.right);
        expect(stacked[0].box.top).toBeLessThan(stacked[1].box.bottom);
        const topLayer = await example.evaluate((element) => {
            const items = element.querySelectorAll(".layer-token-item");
            const top = items[0].getBoundingClientRect();
            const below = items[1].getBoundingClientRect();
            const x = (Math.max(top.left, below.left) + Math.min(top.right, below.right)) / 2;
            const y = (Math.max(top.top, below.top) + Math.min(top.bottom, below.bottom)) / 2;
            return document.elementFromPoint(x, y)?.textContent;
        });
        expect(topLayer).toBe("通知");
    }
    const nameField = design.getByRole("textbox", { name: "名称", exact: true });
    await expect(nameField).toHaveAccessibleDescription("提示：名称仅用于本地显示");
    const nameRow = design.locator(".ju-field").filter({ has: nameField });
    await nameRow.getByRole("button", { name: "查看提示信息" }).click();
    await expect(design.locator(".ju-validation-popover")).toContainText("名称仅用于本地显示");
    await design.keyboard.press("Escape");
    await expect(design.getByRole("textbox", { name: "警告示例" })).toHaveAccessibleDescription("警告：接近长度上限");
    await expect(design.getByRole("textbox", { name: "错误示例" })).toHaveAccessibleDescription("错误：请检查该字段");
    const dateField = design.getByRole("textbox", { name: "计划日期", exact: true });
    const dateInputId = await dateField.getAttribute("id");
    const datePicker = design.locator(`.air-datepicker.juju-air-picker-${dateInputId!.replace(/[^a-zA-Z0-9_-]/g, "")}`);
    const dateFieldBox = await dateField.boundingBox();
    expect(dateFieldBox).not.toBeNull();
    await dateField.click({ position: { x: dateFieldBox!.width - 8, y: dateFieldBox!.height / 2 } });
    let picker = datePicker;
    await expect(picker).toBeVisible();
    await expect(picker).toHaveCSS("width", "246px");
    const monthActions = picker.locator(".air-datepicker-nav--action");
    await expect(monthActions).toHaveCount(2);
    const monthTitle = picker.locator(".air-datepicker-nav--title");
    const monthBeforeNavigation = await monthTitle.innerText();
    await monthActions.last().click();
    await expect(monthTitle).not.toHaveText(monthBeforeNavigation);
    await monthActions.first().click();
    await expect(monthTitle).toHaveText(monthBeforeNavigation);
    await picker.locator(".air-datepicker-nav--title").click();
    await picker.locator(".air-datepicker-nav--title").click();
    await picker.locator(".air-datepicker-cell.-year-").filter({ hasText: /^2027$/ }).click();
    const afterYearView = await picker.locator(".air-datepicker-body--cells:visible").getAttribute("class");
    if (afterYearView?.includes("-years-")) await picker.locator(".air-datepicker-nav--title").click();
    await picker.getByText("二月", { exact: true }).click();
    await picker.locator(".air-datepicker-cell.-day-:not(.-other-month-)").filter({ hasText: /^4$/ }).click();
    await expect(dateField).toHaveValue("2027-02-04");
    await expect(picker).toBeVisible();
    await expect(picker.locator(".air-datepicker-buttons")).toHaveCount(0);

    const timeField = design.getByRole("textbox", { name: "计划时间", exact: true });
    const timeInputId = await timeField.getAttribute("id");
    const timePickerElement = design.locator(`.air-datepicker.juju-air-picker-${timeInputId!.replace(/[^a-zA-Z0-9_-]/g, "")}`);
    const timeFieldBox = await timeField.boundingBox();
    expect(timeFieldBox).not.toBeNull();
    await selectTime(timeField, "09:45");
    await expect(timeField).toHaveValue("09:45");
    await timeField.click();
    picker = timePickerElement;
    await expect(picker).toBeVisible();
    await expect(picker.locator(".air-datepicker-time--row")).toHaveCount(2);
    await expect(picker.locator(".air-datepicker-body--cells.-days-")).toBeHidden();
    await picker.locator(".air-datepicker-time--row input").last().focus();
    await picker.locator(".air-datepicker-time--row input").last().press("ArrowRight");
    await expect(picker).toBeVisible();
    await design.getByRole("textbox", { name: "备注", exact: true }).click();
    await expect(picker).not.toBeVisible();

    const dateTimeField = design.getByRole("textbox", { name: "日期和时间", exact: true });
    const dateTimeInputId = await dateTimeField.getAttribute("id");
    const dateTimePicker = design.locator(`.air-datepicker.juju-air-picker-${dateTimeInputId!.replace(/[^a-zA-Z0-9_-]/g, "")}`);
    await selectDateTime(dateTimeField, "2026-11-23 09:45");
    await expect(dateTimeField).toHaveValue("2026-11-23 09:45");
    await expect(design.getByText(/日期时间（UTC）：2026-11-23T01:45:00Z/)).toBeVisible();
    await dateTimeField.click();
    picker = dateTimePicker;
    await expect(picker).toHaveClass(/-juju-visible-/);
    await picker.locator(".air-datepicker-cell.-day-").filter({ hasText: /^24$/ }).click();
    await expect(picker).toHaveClass(/-juju-visible-/);
    await expect(dateTimeField).toHaveValue("2026-11-24 09:45");
    await expect(design.getByText(/日期时间（UTC）：2026-11-24T01:45:00Z/)).toBeVisible();
    await dateTimeField.press("Escape");
    await design.getByRole("combobox", { name: "预览时区" }).click();
    await design.getByRole("option", { name: "America/New_York" }).click();
    await expect(dateTimeField).toHaveValue("2026-11-23 20:45");
    await expect(design.getByText(/日期时间（UTC）：2026-11-24T01:45:00Z/)).toBeVisible();
    const temporalHeights = await design.locator(".ju-air-picker-input").evaluateAll((controls) =>
        controls.map((control) => Math.round(control.getBoundingClientRect().height)),
    );
    expect(new Set(temporalHeights).size).toBe(1);
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollbarGutter)).toBe("auto");
    await expect(design.getByText("Juju UI Foundation")).toHaveCount(0);

    await design.setViewportSize({ width: 1200, height: 420 });
    await design.evaluate(() => window.scrollTo(0, 0));
    const themePicker = design.getByRole("combobox", { name: "应用主题" });
    const triggerBox = await themePicker.boundingBox();
    const arrowBox = await themePicker.locator("svg").boundingBox();
    expect(triggerBox).not.toBeNull();
    expect(arrowBox).not.toBeNull();
    expect(Math.abs(triggerBox!.y + triggerBox!.height / 2 - (arrowBox!.y + arrowBox!.height / 2))).toBeLessThanOrEqual(1);
    const scrollBeforeOpen = await design.evaluate(() => window.scrollY);
    await themePicker.click();
    expect(await design.evaluate(() => window.scrollY)).toBe(scrollBeforeOpen);
    await expect(design.getByRole("option", { name: "深色" })).toBeVisible();
    expect(await design.evaluate(() => window.scrollY)).toBe(scrollBeforeOpen);
    await design.getByRole("option", { name: "深色" }).click();
    expect(await design.evaluate(() => window.scrollY)).toBe(scrollBeforeOpen);
    await expect(design.locator('[data-token="--primary"] code').last()).toHaveText("#8AA9FF");
    await expect(design.locator('[data-token="--overlay"] code').last()).toHaveText("#0000009E");
    const categoryPicker = design.getByRole("combobox", { name: "工具分类" });
    await categoryPicker.scrollIntoViewIfNeeded();
    const categoryScrollBefore = await design.evaluate(() => window.scrollY);
    await categoryPicker.click();
    await expect(design.getByRole("option", { name: "数据工具" })).toBeVisible();
    expect(await design.evaluate(() => window.scrollY)).toBe(categoryScrollBefore);
    await design.getByRole("option", { name: "数据工具" }).click();
    expect(await design.evaluate(() => window.scrollY)).toBe(categoryScrollBefore);
    await design.close();
});

test("date-time controls use explicit business zone and locale, not the browser zone", async ({ browser }) => {
    const context = await browser.newContext({ timezoneId: "Pacific/Honolulu" });
    try {
        const page = await context.newPage();
        await page.goto("/");
        const [design] = await Promise.all([
            page.waitForEvent("popup"),
            page.getByRole("button", { name: /设计系统工作台/ }).click(),
        ]);
        const dateField = design.getByRole("textbox", { name: "计划日期", exact: true });
        const timeField = design.getByRole("textbox", { name: "计划时间", exact: true });
        const dateTimeField = design.getByRole("textbox", { name: "日期和时间", exact: true });
        const environmentTime = design.getByRole("textbox", { name: "预览时间", exact: true });
        const environmentNow = design.locator(".token-environment-settings .sr-only").filter({ hasText: "传入组件的 now" });
        await expect(environmentTime).toHaveValue(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
        await expect(environmentNow).toContainText(/传入组件的 now（绝对时间，UTC）：\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/);
        const timeSettings = design.locator(".ju-field").filter({ has: environmentTime });
        await timeSettings.getByRole("button", { name: "查看提示信息" }).click();
        await expect(design.locator(".ju-validation-popover")).toContainText("传入组件的 now（绝对时间，UTC）");
        await design.keyboard.press("Escape");
        await environmentTime.fill("2026-11-23 09:30");
        await expect(environmentNow).toContainText("2026-11-23T01:30:00Z");
        await expect(dateField).toHaveValue("2026-11-21");
        await expect(timeField).toHaveValue("09:30");
        await expect(dateTimeField).toHaveValue("2026-11-21 09:30");

        await design.getByRole("combobox", { name: "预览时区" }).click();
        await design.getByRole("option", { name: "UTC" }).click();
        await expect(environmentNow).toContainText("2026-11-23T01:30:00Z");
        await expect(environmentTime).toHaveValue("2026-11-23 01:30");
        await expect(dateTimeField).toHaveValue("2026-11-21 01:30");
        await expect(design.getByText(/日期时间（UTC）：2026-11-21T01:30:00Z/)).toBeVisible();
        await expect(dateField).toHaveValue("2026-11-21");
        await expect(timeField).toHaveValue("09:30");

        await design.getByRole("combobox", { name: "语言地区" }).click();
        await design.getByRole("option", { name: "英语（美国） · en-US" }).click();
        await expect(environmentTime).toHaveValue("11/23/2026 01:30 AM");
        await expect(dateTimeField).toHaveValue("11/21/2026 01:30 AM");
        await expect(dateField).toHaveValue("11/21/2026");
        await expect(timeField).toHaveValue("09:30 AM");
        await design.getByRole("button", { name: "使用当前时间" }).click();
        await expect(environmentTime).toHaveValue(/^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2} (AM|PM)$/);
        await expect(environmentNow).not.toContainText("2026-11-23T01:30:00Z");
        await design.close();
    } finally {
        await context.close();
    }
});

test("external datetime example displays UTC without fractional seconds", async ({ page }) => {
    await page.goto("/");
    const [design] = await Promise.all([
        page.waitForEvent("popup"),
        page.getByRole("button", { name: /设计系统工作台/ }).click(),
    ]);
    const environment = await design.locator(".token-environment-settings .sr-only").filter({ hasText: "传入组件的 now" }).textContent();
    const instant = environment?.match(/(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d+)?Z/)?.[1];
    expect(instant).toBeTruthy();
    await design.getByRole("button", { name: "将日期时间设为预览环境时间" }).click();
    await expect(design.getByLabel("日期时间示例的内部值")).toContainText(`日期时间（UTC）：${instant}Z`);
    await design.close();
});

test("launcher settings persist as plain application preferences", async ({
    page,
}) => {
    await page.goto("/");
    await page.getByRole("button", { name: "设置" }).click();
    await page.getByRole("switch", { name: "启动时仅显示托盘图标" }).click();
    await expect(page.getByText("已保存", { exact: true })).toHaveCount(0);
    await page.reload();
    await page.getByRole("button", { name: "设置" }).click();
    await expect(
        page.getByRole("switch", { name: "启动时仅显示托盘图标" }),
    ).toHaveAttribute("aria-checked", "true");
    await page.getByRole("switch", { name: "启动时仅显示托盘图标" }).click();
    await page.getByRole("button", { name: "关闭设置" }).click();
    await expect(page.getByText("juju", { exact: true })).toBeVisible();
});

test("settings use labeled horizontal paths and working JSON window controls", async ({ page }) => {
    await page.goto("/?window=settings");
    await page.getByRole("button", { name: "快捷键" }).click();
    await expect(page.getByRole("heading", { name: "全局快捷键" })).toBeVisible();
    await expect(page.getByText("注册状态")).toHaveCount(0);

    await page.getByRole("button", { name: "存储设置" }).click();
    const rootRow = page.locator(".setting-row--path");
    await expect(rootRow.getByText("根目录", { exact: true })).toBeVisible();
    await expect(rootRow.locator("svg")).toHaveCount(2);
    const rootLabel = await rootRow.locator(".path-label").boundingBox();
    const rootValue = await rootRow.locator(".path-value").boundingBox();
    const rootName = await rootRow.locator(".path-name").boundingBox();
    const rootRowBox = await rootRow.boundingBox();
    expect(rootLabel).not.toBeNull();
    expect(rootValue).not.toBeNull();
    expect(rootName).not.toBeNull();
    expect(rootRowBox).not.toBeNull();
    expect(rootName!.x).toBeCloseTo(rootLabel!.x, 0);
    expect(rootName!.x).toBeCloseTo(rootRowBox!.x + 16, 0);
    expect(Math.abs(rootLabel!.y + rootLabel!.height / 2 - (rootValue!.y + rootValue!.height / 2))).toBeLessThanOrEqual(1);

    await page.getByRole("button", { name: "JSON 格式化" }).click();
    await expect(page.getByRole("heading", { name: "窗口与进程" })).toBeVisible();
    for (const label of ["关闭窗口后保留会话", "默认最大化打开"]) {
        await expect(page.getByRole("switch", { name: label })).toBeVisible();
        await expect(page.locator(".settings-content-main .setting-row--toggle").filter({ has: page.getByRole("switch", { name: label }) })).toContainText(label);
    }
    await expect(page.getByRole("switch", { name: "记住窗口大小与位置" })).toHaveCount(0);
    const jsonStorage = page.locator(".settings-section").filter({ has: page.getByRole("heading", { name: "存储目录" }) });
    await expect(jsonStorage.locator(".path-label svg")).toHaveCount(0);
    await expect(jsonStorage.getByRole("button", { name: "复制路径" })).toBeVisible();
    await expect(jsonStorage.getByRole("button", { name: "修改路径" })).toHaveCount(0);
    await page.getByRole("switch", { name: "默认最大化打开" }).click();
    await expect(page.getByText("已保存", { exact: true })).toHaveCount(0);

    await page.getByRole("button", { name: "ToTo 日程" }).click();
    await expect(page.getByRole("heading", { name: "节假日" })).toHaveCount(0);
    await expect(page.getByRole("switch", { name: "仅工作日提醒" })).toBeVisible();
    const reviewStart = page.getByRole("textbox", { name: "开始盘点", exact: true });
    await reviewStart.click();
    const timePicker = page.locator(".air-datepicker.juju-air-date-picker.-juju-visible-");
    await expect(timePicker.locator(".air-datepicker-time")).toBeVisible();
    await selectTime(reviewStart, "09:45");
    await expect(reviewStart).toHaveValue("09:45");
    await page.getByRole("heading", { name: "每日事项盘点" }).click();
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("juju-toto-settings") ?? "{}").daily_review_start_time)).toBe("09:45");
    await page.getByRole("button", { name: "清空开始盘点" }).click();
    await expect(reviewStart).toHaveValue("");
    await page.getByRole("heading", { name: "每日事项盘点" }).click();
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("juju-toto-settings") ?? "{}").daily_review_start_time)).toBe("");
    const totoStorage = page.locator(".settings-section").filter({ has: page.getByRole("heading", { name: "存储目录" }) });
    await expect(totoStorage.locator(".path-label svg")).toHaveCount(0);
    await expect(totoStorage.getByRole("button", { name: "修改路径" })).toHaveCount(0);
    const totoPathRow = totoStorage.locator(".setting-row--path");
    const totoName = await totoPathRow.locator(".path-name").boundingBox();
    const totoLabel = await totoPathRow.locator(".path-label").boundingBox();
    const totoRowBox = await totoPathRow.boundingBox();
    expect(totoName).not.toBeNull();
    expect(totoLabel).not.toBeNull();
    expect(totoRowBox).not.toBeNull();
    expect(totoName!.x).toBeCloseTo(totoLabel!.x, 0);
    expect(totoName!.x).toBeCloseTo(totoRowBox!.x + 16, 0);

    for (const tool of ["EchoHttp", "Kairos"]) {
        await page.getByRole("button", { name: tool }).click();
        await expect(page.getByRole("heading", { name: "存储目录" })).toHaveCount(0);
    }
});

test("duplicate JSON shortcuts are reported inside the shortcut dialog", async ({ page }) => {
    await page.goto("/?window=settings");
    await page.getByRole("button", { name: "JSON 格式化" }).click();
    await page.getByRole("button", { name: "修改格式化" }).click();
    const shortcutInput = page.getByRole("textbox", { name: "新的快捷键" });
    await shortcutInput.press("Alt+s");
    await expect(shortcutInput).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByText("快捷键已存在，请更换其他组合。")).toBeVisible();
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "设置快捷键" })).toBeVisible();
    await expect(page.locator(".settings-content-main > .settings-error")).toHaveCount(0);
});

test("launcher matches the tool-list entries and single-key hints", async ({
    page,
}) => {
    await page.goto("/");
    await expect(page.getByText("juju", { exact: true })).toBeVisible();
    await expect(
        page.getByRole("button", { name: /JSON 格式化/ }),
    ).toContainText("J");
    await expect(
        page.getByRole("button", { name: /ToTo 日程/ }),
    ).toContainText("T");
    await expect(page.getByRole("button", { name: /EchoHttp/ })).toContainText(
        "E",
    );
    await expect(page.getByRole("button", { name: /Kairos/ })).toContainText(
        "K",
    );
    await expect(
        page.getByRole("button", { name: /MySQL Schema/ }),
    ).toContainText("M");
    await expect(
        page.getByRole("button", { name: /设计系统工作台/ }),
    ).toContainText("D");
});

test("settings stay inside their window and navigation keeps a fixed layout", async ({
    page,
}) => {
    await page.goto("/?window=settings");
    await expect(page.getByRole("heading", { name: "启动与关闭" })).toBeVisible();
    const outerHeight = await page.evaluate(
        () => document.documentElement.scrollHeight - window.innerHeight,
    );
    expect(outerHeight).toBeLessThanOrEqual(1);

    const general = page.getByRole("button", { name: "常用设置" });
    const before = await general.boundingBox();
    await page.getByRole("button", { name: "JSON 格式化" }).click();
    await expect(page.getByRole("heading", { name: "工具入口" })).toBeVisible();
    const after = await general.boundingBox();
    expect(after).not.toBeNull();
    expect(after?.x).toBe(before?.x);
    expect(after?.y).toBe(before?.y);
    expect(after?.width).toBe(before?.width);
    expect(after?.height).toBe(before?.height);
    const generalIcon = await general.locator("svg").boundingBox();
    const jsonNavigation = page.getByRole("button", { name: "JSON 格式化" });
    const jsonIcon = await jsonNavigation.locator("svg").boundingBox();
    expect(jsonIcon?.x).toBe(generalIcon?.x);
    expect(jsonIcon?.width).toBe(17);
    expect(jsonIcon?.height).toBe(17);
    await expect(page.locator(".settings-sidebar .nav-dot")).toHaveCount(0);
});

test("settings controls of the same type share row height and vertical alignment", async ({ page }) => {
    await page.setViewportSize({ width: 860, height: 590 });
    await page.goto("/?window=settings");
    const rows = page.locator(".settings-content-main .settings-section:first-child .setting-row");
    await expect(rows).toHaveCount(4);
    const boxes = await rows.evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().height));
    expect(new Set(boxes).size).toBe(1);
    expect(boxes[0]).toBe(65);
    const firstGroup = await page.locator(".settings-content-main .settings-section:first-child .settings-group").boundingBox();
    expect(firstGroup?.x).toBe(255);
    expect(firstGroup?.y).toBeCloseTo(112, 0);
    const allRows = page.locator(".settings-content-main .setting-row");
    await expect(allRows).toHaveCount(6);
    const allHeights = await allRows.evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().height));
    expect(new Set(allHeights)).toEqual(new Set([65]));
    const secondGroup = await page.locator(".settings-content-main .settings-section:nth-child(2) .settings-group").boundingBox();
    expect(secondGroup?.y).toBeCloseTo(426, 0);
    const firstRow = rows.first();
    const rowBox = await firstRow.boundingBox();
    const switchBox = await firstRow.getByRole("switch").boundingBox();
    expect(rowBox).not.toBeNull();
    expect(switchBox).not.toBeNull();
    expect(Math.abs((rowBox!.y + rowBox!.height / 2) - (switchBox!.y + switchBox!.height / 2))).toBeLessThanOrEqual(1);
    const timeoutRow = allRows.last();
    const timeoutBox = await timeoutRow.boundingBox();
    const timeoutInput = await timeoutRow.getByRole("spinbutton").boundingBox();
    expect(Math.abs((timeoutBox!.y + timeoutBox!.height / 2) - (timeoutInput!.y + timeoutInput!.height / 2))).toBeLessThanOrEqual(1);
});

test("Toto quick entry explains syntax and handles @ inside bracketed content", async ({ page }) => {
    await page.goto("/");
    await page.evaluate(() => localStorage.setItem("juju-toto-config", JSON.stringify({ defaultRemindMinutes: 30 })));
    const [toto] = await Promise.all([page.waitForEvent("popup"), page.getByRole("button", { name: /ToTo 日程/ }).click()]);
    await toto.getByRole("button", { name: /新增/ }).click();
    const dialog = toto.getByRole("dialog", { name: "新增", exact: true });
    const input = dialog.getByRole("textbox", { name: "事项内容", exact: true });
    await expect(dialog.locator(".toto-syntax-help")).toHaveCount(0);
    await dialog.getByRole("button", { name: "查看提示信息" }).click();
    const help = toto.locator(".ju-validation-popover");
    await expect(help).toContainText("绝对时间");
    await expect(help).toContainText("每个 +：一天");
    await expect(help).toContainText("每个 W：一周");
    await expect(help).toContainText("相对时间");
    await expect(help).toContainText("H、M 不区分大小写");
    await expect(help).toContainText("可省略或留空");
    await toto.keyboard.press("Escape");
    await input.fill("[这是事项内容 @1700");
    await expect(dialog.locator(".toto-quick-preview")).toContainText("必须以 ] 结束");
    await dialog.getByRole("button", { name: "新增", exact: true }).click();
    await expect(dialog).toBeVisible();
    await input.fill("[确认邮箱test@gamil.com] @1600@");
    await expect(dialog.locator(".toto-quick-preview")).toContainText("确认邮箱test@gamil.com");
    await expect(dialog.locator(".toto-quick-preview")).toContainText("15:30:00");
    await dialog.getByRole("button", { name: "新增", exact: true }).click();
    await expect(dialog).toBeHidden();
    const row = toto.getByRole("row", { name: /确认邮箱test@gamil.com/ });
    await expect(row.locator("td").nth(0)).toHaveText("确认邮箱test@gamil.com");
    await expect(row.locator("td").nth(1)).toContainText("16:00:00");
    await expect(row.locator("td").nth(2)).toContainText("15:30:00");
    await toto.close();
});

test("Toto edit synchronizes reminders only from changes to the planned time", async ({ page }) => {
    await page.goto("/");
    await page.evaluate(() => localStorage.setItem("juju-toto-settings", JSON.stringify({ default_remind_minutes: "30" })));
    const [toto] = await Promise.all([page.waitForEvent("popup"), page.getByRole("button", { name: /ToTo 日程/ }).click()]);
    await toto.getByRole("button", { name: /新增/ }).click();
    const add = toto.getByRole("dialog", { name: "新增", exact: true });
    await add.getByRole("textbox", { name: "事项内容", exact: true }).fill("提醒联动测试");
    await add.getByRole("button", { name: "新增", exact: true }).click();
    const row = toto.getByRole("row", { name: /提醒联动测试/ });
    await row.click();
    await toto.keyboard.press("Alt+E");
    let edit = toto.getByRole("dialog", { name: "编辑", exact: true });
    const planCheck = edit.getByRole("checkbox", { name: "计划时间", exact: true });
    const reminderCheck = edit.getByRole("checkbox", { name: "提醒时间", exact: true });
    const plan = edit.getByRole("textbox", { name: "计划时间", exact: true });
    const reminder = edit.getByRole("textbox", { name: "提醒时间", exact: true });
    const notes = edit.getByRole("textbox", { name: "备注", exact: true });
    await expect(planCheck).not.toBeChecked();
    await expect(reminderCheck).not.toBeChecked();
    await reminderCheck.check();
    await expect(planCheck).not.toBeChecked();
    await expect(reminder).not.toHaveValue("");
    await expect(reminder).toHaveAttribute("required", "");
    const initialReminder = await reminder.inputValue();
    await reminder.press("Delete");
    await notes.focus();
    await expect(reminder).toHaveValue(initialReminder);
    await reminderCheck.uncheck();
    await planCheck.check();
    await expect(reminderCheck).toBeChecked();
    await expect(plan).not.toHaveValue("");
    await expect(reminder).not.toHaveValue("");
    await expect(plan).toHaveAttribute("required", "");
    const initialPlan = await plan.inputValue();
    await plan.press("Delete");
    await expect(plan).toHaveValue(initialPlan);
    await plan.press("Backspace");
    await notes.focus();
    await expect(plan).toHaveValue(initialPlan);
    await selectDateTime(plan, "2026-01-01 00:10");
    await notes.focus();
    await expect(reminder).toHaveValue("2025-12-31 23:40");
    await selectDateTime(reminder, "2025-12-31 22:15");
    await notes.focus();
    await expect(plan).toHaveValue("2026-01-01 00:10");
    await reminderCheck.uncheck();
    await expect(planCheck).toBeChecked();
    await expect(plan).toHaveValue("2026-01-01 00:10");
    await reminderCheck.check();
    await expect(reminder).toHaveValue("2025-12-31 22:15");
    await planCheck.uncheck();
    await expect(reminderCheck).not.toBeChecked();
    const reminderElement = await reminder.elementHandle();
    await planCheck.check();
    await expect(reminderCheck).toBeChecked();
    await expect(reminder).toHaveValue("2025-12-31 23:40");
    for (let index = 0; index < 3; index++) {
        await planCheck.uncheck();
        await planCheck.check();
        expect(await reminderElement!.evaluate((element) => element.isConnected)).toBe(true);
        await expect(reminder).toHaveValue("2025-12-31 23:40");
    }
    await reminderCheck.uncheck();
    await selectDateTime(plan, "2026-01-01 01:10");
    await notes.focus();
    await expect(reminderCheck).toBeChecked();
    await expect(reminder).toHaveValue("2026-01-01 00:40");
    await reminderCheck.uncheck();
    await edit.getByRole("button", { name: "保存", exact: true }).click();
    await expect(edit).toBeHidden();
    await expect(row.locator("td").nth(1)).toHaveText("2026-01-01 01:10:00");
    await expect(row.locator("td").nth(2)).toHaveText("—");
    await row.click();
    await toto.keyboard.press("Alt+E");
    edit = toto.getByRole("dialog", { name: "编辑", exact: true });
    await expect(edit.getByRole("checkbox", { name: "提醒时间", exact: true })).not.toBeChecked();
    await edit.getByRole("checkbox", { name: "提醒时间", exact: true }).check();
    await selectDateTime(edit.getByRole("textbox", { name: "提醒时间", exact: true }), "2025-12-31 20:00");
    await edit.getByRole("textbox", { name: "备注", exact: true }).focus();
    await expect(edit.getByRole("textbox", { name: "计划时间", exact: true })).toHaveValue("2026-01-01 01:10");
    await edit.getByRole("button", { name: "保存", exact: true }).click();
    await expect(edit).toBeHidden();
    await expect(row.locator("td").nth(2)).toHaveText("2025-12-31 20:00:00");
    await row.click();
    await toto.keyboard.press("Alt+E");
    edit = toto.getByRole("dialog", { name: "编辑", exact: true });
    await expect(edit.getByRole("textbox", { name: "计划时间", exact: true })).toHaveValue("2026-01-01 01:10");
    await expect(edit.getByRole("textbox", { name: "提醒时间", exact: true })).toHaveValue("2025-12-31 20:00");
    await selectDateTime(edit.getByRole("textbox", { name: "计划时间", exact: true }), "2026-01-01 02:00");
    await edit.getByRole("textbox", { name: "备注", exact: true }).focus();
    await expect(edit.getByRole("textbox", { name: "提醒时间", exact: true })).toHaveValue("2026-01-01 01:30");
    await selectDateTime(edit.getByRole("textbox", { name: "提醒时间", exact: true }), "2025-12-31 20:00");
    await edit.getByRole("textbox", { name: "备注", exact: true }).focus();
    await edit.getByRole("button", { name: "保存", exact: true }).click();
    await expect(edit).toBeHidden();
    await expect(row.locator("td").nth(1)).toHaveText("2026-01-01 02:00:00");
    await expect(row.locator("td").nth(2)).toHaveText("2025-12-31 20:00:00");
    await row.click();
    await toto.keyboard.press("Alt+E");
    edit = toto.getByRole("dialog", { name: "编辑", exact: true });
    await edit.getByRole("checkbox", { name: "计划时间", exact: true }).uncheck();
    await expect(edit.getByRole("checkbox", { name: "提醒时间", exact: true })).not.toBeChecked();
    await edit.getByRole("checkbox", { name: "提醒时间", exact: true }).check();
    await expect(edit.getByRole("checkbox", { name: "计划时间", exact: true })).not.toBeChecked();
    await edit.getByRole("button", { name: "保存", exact: true }).click();
    await expect(edit).toBeHidden();
    await expect(row.locator("td").nth(1)).toHaveText("—");
    await expect(row.locator("td").nth(2)).toHaveText("2025-12-31 20:00:00");
    await toto.close();
});

test("Toto edit dialog uses compact headings and usable date-time controls", async ({ page }) => {
    await page.goto("/");
    const [toto] = await Promise.all([page.waitForEvent("popup"), page.getByRole("button", { name: /ToTo 日程/ }).click()]);
    await toto.setViewportSize({ width: 1200, height: 742 });
    await toto.getByRole("button", { name: /新增/ }).click();
    let dialog = toto.getByRole("dialog", { name: "新增", exact: true });
    await expect(dialog.locator(".ju-dialog-description")).toHaveCount(0);
    await dialog.getByRole("textbox", { name: "事项内容", exact: true }).fill("统一时间弹窗测试@202612011600");
    await dialog.getByRole("button", { name: "新增", exact: true }).click();
    const row = toto.getByRole("row", { name: /统一时间弹窗测试/ });
    await row.click();
    await toto.keyboard.press("Alt+E");
    dialog = toto.getByRole("dialog", { name: "编辑", exact: true });
    await expect(dialog.locator(".ju-dialog-description")).toHaveCount(0);
    const plan = dialog.getByRole("textbox", { name: "计划时间", exact: true });
    const reminder = dialog.getByRole("textbox", { name: "提醒时间", exact: true });
    expect((await dialog.boundingBox())!.width).toBeGreaterThan(600);
    const planBox = (await plan.boundingBox())!;
    const reminderBox = (await reminder.boundingBox())!;
    expect(planBox.width).toBeGreaterThan(200);
    expect(reminderBox.width).toBeGreaterThan(200);
    expect(Math.abs(planBox.y - reminderBox.y)).toBeLessThanOrEqual(1);
    await plan.click();
    const dateId = (await plan.getAttribute("id"))!.replace(/[^a-zA-Z0-9_-]/g, "");
    const calendar = dialog.locator(`.juju-air-picker-${dateId}`);
    await expect(calendar).toBeVisible();
    await calendar.evaluate(async (element) => { await Promise.allSettled(element.getAnimations().map((animation) => animation.finished)); });
    const popupBounds = (await calendar.boundingBox())!;
    expect(popupBounds.y).toBeGreaterThanOrEqual(0);
    expect(popupBounds.y + popupBounds.height).toBeLessThanOrEqual(742);
    expect(await calendar.evaluate((element) => element.style.overflowY)).not.toBe("auto");
    await calendar.locator(".air-datepicker-cell.-day-:not(.-other-month-)").nth(4).click();
    await expect(plan).toHaveValue(/-05 /);
    const slider = calendar.locator('input[name="hours"]');
    await expect(slider).toBeVisible();
    const before = await plan.inputValue();
    await slider.click();
    await slider.press("ArrowRight");
    await expect(plan).not.toHaveValue(before);
    await reminder.click();
    const reminderId = (await reminder.getAttribute("id"))!.replace(/[^a-zA-Z0-9_-]/g, "");
    const reminderPopup = dialog.locator(`.juju-air-picker-${reminderId}`);
    await expect(reminderPopup).toBeVisible();
    await reminderPopup.evaluate(async (element) => { await Promise.allSettled(element.getAnimations().map((animation) => animation.finished)); });
    const reminderBounds = (await reminderPopup.boundingBox())!;
    expect(reminderBounds.y).toBeGreaterThanOrEqual(0);
    expect(reminderBounds.y + reminderBounds.height).toBeLessThanOrEqual(742);
    expect(await reminderPopup.evaluate((element) => element.style.overflowY)).not.toBe("auto");
    const reminderEnabled = dialog.getByRole("checkbox", { name: "提醒时间", exact: true });
    await reminderEnabled.click();
    await expect(reminder).toBeDisabled();
    await reminderEnabled.click();
    await expect(reminder).toBeEnabled();
    await expect(plan).toHaveAttribute("readonly", "");
    await selectDateTime(plan, "2026-12-05 16:07");
    await dialog.getByRole("textbox", { name: "备注", exact: true }).fill("需要完整查看的备注".repeat(30));
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(row).toContainText("2026-12-05 16:07:00");
    await row.click();
    await toto.keyboard.press("Alt+D");
    const detail = toto.getByRole("dialog", { name: "详情", exact: true });
    await expect(detail).toBeVisible();
    await expect(detail.locator(".ju-dialog-description")).toHaveCount(0);
    expect((await detail.boundingBox())!.width).toBeGreaterThan(600);
    await expect(detail.getByText("需要完整查看的备注".repeat(30))).toBeVisible();
    await toto.keyboard.press("Escape");
    await row.click();
    for (const [shortcut, title] of [["Alt+C", "取消"], ["Alt+F", "完成"]] as const) {
        await toto.keyboard.press(shortcut);
        const end = toto.getByRole("dialog", { name: title, exact: true });
        expect((await end.boundingBox())!.width).toBeGreaterThan(600);
        expect((await end.getByRole("textbox").boundingBox())!.height).toBeGreaterThanOrEqual(120);
        await toto.keyboard.press("Escape");
    }
    await toto.close();
});

test("Toto rows use shared overflow text without extra tab stops", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto("/");
    const [toto] = await Promise.all([page.waitForEvent("popup"), page.getByRole("button", { name: /ToTo 日程/ }).click()]);
    const text = "很长的事项内容用于验证Toto列表中截断文本能够展开显示并复制完整内容";
    await toto.getByRole("button", { name: /新增/ }).click();
    await toto.getByRole("textbox", { name: "事项内容", exact: true }).fill(text);
    await toto.getByRole("button", { name: "新增", exact: true }).last().click();
    const grid = toto.getByRole("grid", { name: "Toto 进行中事项" });
    const row = grid.getByRole("row", { name: new RegExp(text) });
    const trigger = row.getByRole("button", { name: `查看完整内容：${text}` });
    await expect(trigger).toHaveAttribute("tabindex", "-1");
    await trigger.click();
    await expect(row).toHaveAttribute("aria-selected", "true");
    await expect(toto.locator(".ju-overflow-full-text")).toHaveText(text);
    await toto.getByRole("button", { name: "复制", exact: true }).click();
    await expect(toto.locator(".ju-overflow-actions [role=status]")).toHaveText("已复制");
    expect(await toto.evaluate(() => navigator.clipboard.readText())).toBe(text);
    await toto.keyboard.press("Escape");
    await row.focus();
    await row.press("F2");
    await expect(row).toBeFocused();
    await row.press("Enter");
    await expect(toto.getByRole("dialog")).toContainText(text);
    await toto.close();
});

test("ToTo history skips table tab stop and closes detail before window", async ({ page }) => {
    await page.goto("/");
    await page.evaluate(() => {
        const now = new Date().toISOString().slice(0, 19).replace("T", " ");
        localStorage.setItem("juju-toto-history", JSON.stringify([{
            id: "history-escape-test", content: "历史详情测试", planned_at: null,
            reminder_at: null, created_at: now, created_order: 1,
            end_status: "已完成", ended_at: now, notes: "",
        }]));
    });
    const [toto] = await Promise.all([page.waitForEvent("popup"), page.getByRole("button", { name: /ToTo 日程/ }).click()]);
    const [history] = await Promise.all([toto.waitForEvent("popup"), toto.getByRole("button", { name: /历史/ }).click()]);
    await expect(history.locator(".toto-tool-brand").getByText("ToTo 历史事项", { exact: true })).toBeVisible();
    const table = history.getByRole("region", { name: "ToTo 历史事项" });
    await expect(table).toHaveAttribute("tabindex", "-1");
    await table.focus();
    await expect(table).toHaveCSS("outline-style", "none");
    const row = table.getByRole("row", { name: /历史详情测试/ });
    await row.dblclick();
    await expect(history.getByRole("dialog")).toBeVisible();
    await history.keyboard.press("Escape");
    await expect(history.getByRole("dialog")).toBeHidden();
    expect(history.isClosed()).toBe(false);
    await Promise.all([history.waitForEvent("close"), history.keyboard.press("Escape").catch((error: unknown) => {
        if (!history.isClosed()) throw error;
    })]);
    await toto.close();
});

test("Toto table layout and dialog Escape behavior", async ({ page }) => {
    await page.goto("/");
    const [toto] = await Promise.all([page.waitForEvent("popup"), page.getByRole("button", { name: /ToTo 日程/ }).click()]);
    await toto.getByRole("button", { name: /新增/ }).click();
    await expect(toto.getByRole("heading", { name: "新增", exact: true })).toBeVisible();
    await toto.keyboard.press("Escape");
    await expect(toto.getByRole("heading", { name: "新增", exact: true })).toBeHidden();
    expect(toto.isClosed()).toBe(false);
    await toto.getByRole("button", { name: /新增/ }).click();
    await toto.getByRole("textbox", { name: "事项内容", exact: true }).fill("测试事项内容用于检查表格列宽与文本溢出显示效果");
    await toto.getByRole("button", { name: "新增", exact: true }).last().click();
    const row = toto.getByRole("row", { name: /测试事项内容用于检查/ });
    await expect(row).toBeVisible();
    await expect(row.locator(".ju-overflow-text")).toHaveCount(2);
    const table = toto.locator(".toto-tool-window .toto-task-list");
    const dimensions = await table.evaluate((element) => ({ scroll: element.scrollWidth, client: element.clientWidth }));
    expect(dimensions.scroll).toBeLessThanOrEqual(dimensions.client);
    const heights = await toto.locator(".toto-tool-actions button").evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().height));
    expect(new Set(heights).size).toBe(1);
    await row.click();
    await toto.keyboard.press("Alt+E");
    await expect(toto.getByRole("heading", { name: "编辑", exact: true })).toBeVisible();
    await toto.keyboard.press("Escape");
    await expect(toto.getByRole("heading", { name: "编辑", exact: true })).toBeHidden();
    expect(toto.isClosed()).toBe(false);
    for (const [shortcut, title] of [["Alt+D", "详情"], ["Alt+F", "完成"], ["Alt+C", "取消"]] as const) {
        await toto.keyboard.press(shortcut);
        await expect(toto.getByRole("heading", { name: title })).toBeVisible();
        await toto.keyboard.press("Escape");
        await expect(toto.getByRole("heading", { name: title })).toBeHidden();
        expect(toto.isClosed()).toBe(false);
    }
    await toto.close();
});

test("Toto follows the quick-add, edit, finish and separate history workflows", async ({ page }) => {
    await page.goto("/");
    const [toto] = await Promise.all([
        page.waitForEvent("popup"),
        page.getByRole("button", { name: /ToTo 日程/ }).click(),
    ]);
    await expect(toto.getByText("ToTo 日程", { exact: true })).toBeVisible();
    const grid = toto.locator(".toto-main-grid");
    await expect(grid).not.toHaveAttribute("tabindex");
    const tableRegion = toto.getByRole("grid", { name: "Toto 进行中事项" });
    await expect(tableRegion).not.toHaveAttribute("tabindex");
    await expect(tableRegion.locator("thead [tabindex]")).toHaveCount(0);
    await expect(toto.locator(".toto-tool-brand svg")).toBeVisible();
    await expect(toto.locator(".toto-selected-actions")).toHaveCount(0);
    await toto.getByRole("button", { name: /新增/ }).click();
    await toto.getByRole("heading", { name: "新增", exact: true }).waitFor();
    const quickInput = toto.getByRole("textbox", { name: "事项内容", exact: true });
    await quickInput.fill("阶段三验收事项@202612011600");
    await expect(toto.locator(".toto-quick-preview")).toContainText("阶段三验收事项");
    await quickInput.press("Enter");

    await expect(
        toto.getByRole("row", { name: /阶段三验收事项/ }),
    ).toBeVisible();
    await expect(toto.locator(".toto-tool-footer [role=status]")).toHaveText("事项已新增。");
    await toto.getByRole("row", { name: /阶段三验收事项/ }).click();
    await toto.keyboard.press("Alt+E");
    await toto
        .getByRole("textbox", { name: "事项内容" })
        .fill("阶段三验收事项已编辑");
    await toto.getByRole("button", { name: "保存", exact: true }).last().click();
    await toto.keyboard.press("Alt+F");
    await toto.getByRole("textbox", { name: "完成备注" }).fill("验收完成");
    await toto.getByRole("button", { name: "确认", exact: true }).click();
    await expect(toto.locator(".toto-tool-footer [role=status]")).toHaveText("事项已完成。");
    await toto.getByRole("button", { name: /新增/ }).click();
    const cancelInput = toto.getByRole("textbox", { name: "事项内容", exact: true });
    await cancelInput.fill("阶段三取消验收事项");
    await cancelInput.press("Enter");
    await toto.getByRole("row", { name: /阶段三取消验收事项/ }).click();
    await toto.keyboard.press("Alt+C");
    await toto.getByRole("textbox", { name: "取消备注" }).fill("已取消验收");
    await toto.getByRole("button", { name: "确认", exact: true }).click();
    await expect(toto.locator(".toto-tool-footer [role=status]")).toHaveText("事项已取消。");
    const [history] = await Promise.all([
        toto.waitForEvent("popup"),
        toto.getByRole("button", { name: "历史" }).click(),
    ]);
    await expect(
        history.getByRole("row", { name: /阶段三验收事项已编辑.*已完成/ }),
    ).toBeVisible();
    await expect(history.getByRole("row", { name: /阶段三取消验收事项.*已取消/ })).toBeVisible();
    await expect(history.locator(".toto-tool-brand svg")).toBeVisible();
    const filterControls = await history.locator(".toto-history-filterbar").evaluate((element) =>
        Array.from(element.querySelectorAll(".ju-select-trigger, .ju-air-picker-input, .toto-history-filterbar > .ju-button"))
            .map((control) => {
                const rect = control.getBoundingClientRect();
                return { top: rect.top, bottom: rect.bottom };
            }),
    );
    expect(filterControls.length).toBeGreaterThanOrEqual(4);
    const controlCenters = filterControls.map((rect) => (rect.top + rect.bottom) / 2);
    expect(Math.max(...controlCenters) - Math.min(...controlCenters)).toBeLessThanOrEqual(1);
    const paginationButtons = await history.locator(".toto-history-pagination .ju-button").evaluateAll((buttons) =>
        buttons.map((button) => button.getBoundingClientRect().width),
    );
    expect(paginationButtons.every((width) => width >= 58)).toBe(true);
    await history.getByRole("textbox", { name: "搜索事项内容或备注" }).fill("验收");
    await history.getByRole("button", { name: "查询" }).click();
    await expect(history.getByRole("row", { name: /验收完成/ })).toBeVisible();
    await history.close();
    await toto.close();
    await expect(page.getByText("juju", { exact: true })).toBeVisible();
    const [json] = await Promise.all([
        page.waitForEvent("popup"),
        page.getByRole("button", { name: /JSON 格式化/ }).click(),
    ]);
    await expect(json.getByText("JSON 格式化", { exact: true })).toBeVisible();
    await json.close();
    await expect(page.getByText("juju", { exact: true })).toBeVisible();
});

test("JSON tool edits, formats, renames, and deletes persisted documents", async ({ page }) => {
    page.on("dialog", (dialog) => dialog.accept());
    await page.goto("/?tool=json");
    const json = page;
    await expect(json.getByText("JSON 格式化", { exact: true })).toBeVisible();
    const editor = json.locator(".monaco-editor");
    await expect(editor).toBeVisible();
    await editor.click({ position: { x: 70, y: 30 } });
    await json.keyboard.type('{"hello":"world"}');
    await json.getByRole("button", { name: /格式化/ }).click();
    await json.getByRole("button", { name: /保存/ }).click();
    await expect(json.getByText("已保存", { exact: true })).toBeVisible();
    await json.getByRole("button", { name: /新建/ }).click();
    await expect(json.locator(".json-document-row")).toHaveCount(2);
    await json.getByRole("button", { name: "重命名文档" }).click();
    const rename = json.getByRole("textbox", { name: "重命名文档" });
    await rename.fill("renamed-document");
    await rename.press("Enter");
    await expect(json.getByText("renamed-document", { exact: true })).toBeVisible();
    await json.getByRole("button", { name: "删除文档" }).click();
    await expect(json.locator(".json-document-row")).toHaveCount(1);
    await json.close();
});
