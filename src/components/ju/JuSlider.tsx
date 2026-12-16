import { useId, type CSSProperties } from "react";
import "./JuSlider.css";
import { InputPrimitive } from "../ui/input";

type JuSliderProps = {
    label: string;
    value: number;
    min?: number;
    max?: number;
    step?: number;
    formatValue?: (value: number) => string;
} & (
    | { readOnly: true; onValueChange?: never }
    | { readOnly?: false; onValueChange: (value: number) => void }
);

export function JuSlider({
    label, value, min = 0, max = 100, step = 1, formatValue, readOnly = false, onValueChange,
}: JuSliderProps) {
    const inputId = useId();
    const upperBound = Math.max(min, max);
    const current = Math.min(upperBound, Math.max(min, value));
    const percent = upperBound === min ? 0 : (current - min) / (upperBound - min) * 100;
    const formatted = formatValue?.(current);

    return <div className="ju-field ju-slider" data-readonly={readOnly || undefined}>
        <div className="ju-field-heading ju-slider-heading">
            {readOnly
                ? <span className="ju-field-label">{label}</span>
                : <label className="ju-field-label" htmlFor={inputId}>{label}</label>}
            {readOnly && <span className="ju-field-readonly-label">只读</span>}
            <span className="ju-slider-value" aria-hidden={readOnly ? undefined : true}>{formatted ?? current}</span>
        </div>
        <div className="ju-slider-control" style={{ "--ju-slider-position": `${percent}%` } as CSSProperties}>
            {!readOnly && <InputPrimitive id={inputId} className="ju-slider-input" type="range"
                min={min} max={upperBound} step={step} value={current} aria-valuetext={formatted}
                onChange={event => onValueChange?.(event.currentTarget.valueAsNumber)} />}
            <div className="ju-slider-track" aria-hidden="true">
                <span className="ju-slider-fill" />
                <span className="ju-slider-thumb" />
            </div>
        </div>
    </div>;
}
