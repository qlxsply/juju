import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DateRangePicker } from "./DateRangePicker";
import { JuPresetDateRangePicker } from "../ju/JuPresetDateRangePicker";

vi.mock("./popup-animation", () => ({
    createPopupPositionController: () => ({ position: () => {}, dispose: () => {} }),
}));

describe("DateRangePicker", () => {
    it("commits complete half-open ranges and clears them as a whole", async () => {
        const onChange = vi.fn();
        render(<DateRangePicker label="日期范围" now="2024-02-15T12:00:00Z" timeZone="UTC" locale="zh-CN" onChange={onChange} />);
        fireEvent.focus(screen.getByRole("textbox", { name: "日期范围" }));
        const cell = (date: string) => document.querySelector<HTMLElement>(`.air-datepicker-cell[data-juju-date="${date}"]`)!;
        await waitFor(() => expect(cell("2024-02-28")).toBeTruthy());
        fireEvent.click(cell("2024-02-28"));
        expect(onChange).not.toHaveBeenCalled();
        expect(screen.getByRole("textbox", { name: "日期范围" })).toHaveValue("2024-02-28");
        fireEvent.click(cell("2024-02-29"));
        expect(onChange).toHaveBeenLastCalledWith({ start: "2024-02-28", endExclusive: "2024-03-01" });
        expect(screen.getByRole("textbox", { name: "日期范围" })).toHaveValue("2024-02-28 → 2024-02-29");
        expect(document.querySelector(".ju-date-range-display svg")).toBeTruthy();
        fireEvent.click(cell("2024-02-28"));
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(screen.getByRole("textbox", { name: "日期范围" })).toHaveValue("2024-02-28");
        fireEvent.click(cell("2024-02-28"));
        expect(onChange).toHaveBeenLastCalledWith({ start: "2024-02-28", endExclusive: "2024-02-29" });
        fireEvent.click(screen.getByRole("button", { name: "清空日期范围" }));
        expect(onChange).toHaveBeenLastCalledWith({ start: null, endExclusive: null });
        expect(document.querySelector(".ju-date-range-display")).toBeNull();
    });

    it("previews the first date and commits a reverse-order range only on the second click", async () => {
        const onChange = vi.fn();
        render(<DateRangePicker label="日期范围" now="2024-02-15T12:00:00Z" timeZone="UTC" locale="zh-CN"
            value={{ start: "2024-02-16", endExclusive: "2024-02-23" }} onChange={onChange} />);
        const input = screen.getByRole("textbox", { name: "日期范围" });
        fireEvent.focus(input);
        const cell = (date: string) => document.querySelector<HTMLElement>(`.air-datepicker-cell[data-juju-date="${date}"]`)!;
        await waitFor(() => expect(cell("2024-02-09")).toBeTruthy());
        fireEvent.click(cell("2024-02-09"));
        expect(input).toHaveValue("2024-02-09");
        expect(onChange).not.toHaveBeenCalled();
        expect(screen.getByText("已选择开始日期，请选择结束日期。")).toBeInTheDocument();
        fireEvent.click(cell("2024-02-05"));
        expect(onChange).toHaveBeenCalledOnce();
        expect(onChange).toHaveBeenLastCalledWith({ start: "2024-02-05", endExclusive: "2024-02-10" });
        expect(input).toHaveValue("2024-02-05 → 2024-02-09");
    });

    it("does not commit a range crossing a disabled date", async () => {
        const onChange = vi.fn();
        render(<DateRangePicker label="日期范围" now="2024-02-15T12:00:00Z" timeZone="UTC" locale="zh-CN"
            disabledDates={["2024-02-13"]} onChange={onChange} />);
        const input = screen.getByRole("textbox", { name: "日期范围" });
        fireEvent.focus(input);
        const cell = (date: string) => document.querySelector<HTMLElement>(`.air-datepicker-cell[data-juju-date="${date}"]`)!;
        await waitFor(() => expect(cell("2024-02-10")).toBeTruthy());
        fireEvent.click(cell("2024-02-10"));
        fireEvent.click(cell("2024-02-15"));
        expect(onChange).not.toHaveBeenCalled();
        expect(input).toHaveValue("2024-02-10");
        expect(input).toHaveAttribute("aria-invalid", "true");
    });

    it("renders the SVG separator for preset ranges and updates it when a preset is selected", async () => {
        render(<JuPresetDateRangePicker label="预设日期范围" now="2024-02-15T12:00:00Z" timeZone="UTC" locale="zh-CN"
            value={{ start: "2024-02-01", endExclusive: "2024-02-03" }} onChange={vi.fn()} />);
        const input = screen.getByRole("textbox", { name: "预设日期范围" });
        expect(input).toHaveValue("2024-02-01 → 2024-02-02");
        expect(document.querySelector(".ju-date-range-display svg")).toBeTruthy();
        fireEvent.focus(input);
        fireEvent.click(await screen.findByRole("button", { name: "本月" }));
        expect(input).toHaveValue("2024-02-01 → 2024-02-29");
        expect(document.querySelector(".ju-date-range-display")).toHaveTextContent("2024-02-012024-02-29");
    });
});
