import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JuRelativeTime } from "./JuRelativeTime";
import { formatRelativeDuration } from "./relative-time";
import { totoPlanLevel } from "../tools/toto-plan-time";

describe("relative time", () => {
    afterEach(() => vi.useRealTimers());
    it("formats nonzero units and the immediate boundary", () => {
        expect(formatRelativeDuration(0, "计划时间")).toBe("已到计划时间");
        expect(formatRelativeDuration(30_000)).toBe("剩余不足 1 分钟");
        expect(formatRelativeDuration(-30_000)).toBe("超过不足 1 分钟");
        expect(formatRelativeDuration((24 * 60 + 125) * 60_000)).toBe("剩余 1 天 2 小时");
        expect(formatRelativeDuration((24 * 60 + 5) * 60_000)).toBe("剩余 1 天 5 分钟");
        expect(formatRelativeDuration(-(17 * 60 + 20) * 60_000)).toBe("超过 17 小时 20 分钟");
        expect(formatRelativeDuration(-120_000)).toBe("超过 2 分钟");
    });

    it("uses caller-defined levels and a configurable relative threshold", () => {
        const { rerender } = render(<JuRelativeTime now={0} target={60_000} original="原始时间" getLevel={() => "warning"} />);
        expect(screen.getByRole("button")).toHaveTextContent("剩余 1 分钟");
        rerender(<JuRelativeTime now={0} target={60_000} original="原始时间" getLevel={() => "warning"} relativeFrom="danger" />);
        expect(screen.getByRole("button")).toHaveTextContent("原始时间");
        rerender(<JuRelativeTime target={null} original={null} getLevel={() => "normal"} />);
        expect(screen.getByText("—")).toBeInTheDocument();
    });

    it("uses Toto's exact boundaries", () => {
        const hour = 3_600_000;
        expect(totoPlanLevel(24 * hour + 1)).toBe("normal");
        expect(totoPlanLevel(24 * hour)).toBe("reminder");
        expect(totoPlanLevel(2 * hour + 1)).toBe("reminder");
        expect(totoPlanLevel(2 * hour)).toBe("warning");
        expect(totoPlanLevel(1)).toBe("warning");
        expect(totoPlanLevel(0)).toBe("danger");
        expect(totoPlanLevel(-1)).toBe("danger");
    });

    it("updates levels as the shared clock advances", () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
        const target = Date.now() + 2 * 3_600_000 + 1000;
        render(<JuRelativeTime target={target} original="原始时间" getLevel={totoPlanLevel} />);
        expect(screen.getByRole("button")).toHaveClass("ju-relative-time-reminder");
        act(() => { vi.advanceTimersByTime(1000); });
        expect(screen.getByRole("button")).toHaveClass("ju-relative-time-warning");
    });

    it("preserves manual selection on clock ticks and resets on level, target and reload changes", () => {
        const key = {};
        const { rerender } = render(<JuRelativeTime now={0} target={60_000} original="原时间" getLevel={totoPlanLevel} resetKey={key} />);
        const button = screen.getByRole("button");
        fireEvent.click(button);
        expect(button).toHaveTextContent("原时间");
        rerender(<JuRelativeTime now={1000} target={60_000} original="原时间" getLevel={totoPlanLevel} resetKey={key} />);
        expect(button).toHaveTextContent("原时间");
        rerender(<JuRelativeTime now={60_000} target={60_000} original="原时间" getLevel={totoPlanLevel} resetKey={key} />);
        expect(button).toHaveTextContent("已到目标时间");
        fireEvent.click(button);
        rerender(<JuRelativeTime now={60_000} target={120_000} original="新时间" getLevel={totoPlanLevel} resetKey={key} />);
        expect(button).toHaveTextContent("剩余 1 分钟");
        fireEvent.click(button);
        rerender(<JuRelativeTime now={60_000} target={120_000} original="新时间" getLevel={totoPlanLevel} resetKey={{}} />);
        expect(button).toHaveTextContent("剩余 1 分钟");
    });
});
