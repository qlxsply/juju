import type { JuTimeLevel } from "../../components/ju";

export function totoPlanLevel(difference: number): JuTimeLevel {
    if (difference <= 0) return "danger";
    if (difference <= 2 * 60 * 60_000) return "warning";
    if (difference <= 24 * 60 * 60_000) return "reminder";
    return "normal";
}
