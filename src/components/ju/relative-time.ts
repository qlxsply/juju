export type JuTimeLevel = "normal" | "reminder" | "warning" | "danger";

export function formatRelativeDuration(difference: number, targetLabel = "目标时间"): string {
    if (difference === 0) return `已到${targetLabel}`;
    const minutes = Math.floor(Math.abs(difference) / 60_000);
    const prefix = difference > 0 ? "剩余" : "超过";
    if (!minutes) return `${prefix}不足 1 分钟`;
    const days = Math.floor(minutes / 1440);
    const hours = Math.floor(minutes % 1440 / 60);
    const rest = minutes % 60;
    return `${prefix} ${[days && `${days} 天`, hours && `${hours} 小时`, rest && `${rest} 分钟`].filter(Boolean).slice(0, 2).join(" ")}`;
}
