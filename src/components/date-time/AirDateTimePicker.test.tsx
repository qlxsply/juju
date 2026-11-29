import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DateTimePicker } from "./AirDateTimePicker";

vi.mock("./popup-animation", () => ({
    createPopupPositionController: () => ({ position: () => {}, dispose: () => {} }),
}));

describe("DateTimePicker", () => {
    it("keeps the committed value when the selected day creates a nonexistent local time", async () => {
        const onChange = vi.fn();
        render(<DateTimePicker label="日期时间" now="2024-03-09T12:00:00Z" timeZone="America/New_York" locale="zh-CN"
            value="2024-03-09T07:30:00Z" onChange={onChange} />);
        const input = screen.getByRole("textbox", { name: "日期时间" });
        await waitFor(() => expect(input).toHaveValue("2024-03-09 02:30"));
        fireEvent.focus(input);
        const day = () => [...document.querySelectorAll<HTMLElement>(".air-datepicker-cell.-day-:not(.-other-month-)")]
            .find((element) => element.textContent === "10")!;
        await waitFor(() => expect(day()).toBeTruthy());
        fireEvent.click(day());
        await waitFor(() => expect(input).toHaveAttribute("aria-invalid", "true"));
        expect(onChange).not.toHaveBeenCalled();
        expect(input).toHaveValue("2024-03-09 02:30");
    });
});
