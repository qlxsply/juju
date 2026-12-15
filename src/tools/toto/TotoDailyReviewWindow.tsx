import { useEffect, useState } from "react";
import { JuOverflowText, JuScrollArea } from "../../components/ju";
import { windowReadiness } from "../../services/window-readiness";
import { loadTotoDailyReview } from "./client";
import type { TotoDailyReview } from "./model";

export function TotoDailyReviewWindow() {
    const [review, setReview] = useState<TotoDailyReview | null>(null);
    const [error, setError] = useState("");
    useEffect(() => {
        const key = new URLSearchParams(window.location.search).get("key") ?? "";
        const date = key.slice(-10);
        const kind = key.slice(0, -11);
        let active = true;
        void loadTotoDailyReview(date, kind)
            .then((value) => { if (active) setReview(value); })
            .catch((reason: unknown) => { if (active) setError(String(reason)); });
        return () => { active = false; };
    }, []);
    useEffect(() => {
        if (review) return windowReadiness.mark("daily-review-data");
    }, [review]);
    return <JuScrollArea as="main" className="toto-review-window" tabIndex={0} label="每日盘点事项">
        {error ? <p role="alert">{error}</p> : !review ? <p role="status">正在读取盘点事项…</p> : <>
            <TotoReviewList title={review.kind === "work_end" ? "未完成事项" : "进行中事项"} tone={review.kind === "work_end" ? "destructive" : "success"} timeLabel="计划时间"
                items={review.activeItems.map((item) => ({ id: item.id, content: item.content, time: item.planned_at }))} />
            {review.kind === "work_end" && <TotoReviewList title="已完成事项" tone="success" timeLabel="完成时间"
                items={review.finishedItems.map((item) => ({ id: item.id, content: item.content, time: item.ended_at }))} />}
        </>}
    </JuScrollArea>;
}

function TotoReviewList({ title, tone, timeLabel, items }: {
    title: string;
    tone: "success" | "destructive";
    timeLabel: string;
    items: { id: string; content: string; time: string | null }[];
}) {
    return <section className="toto-review-section" aria-label={title}>
        <h3 className={`toto-review-title-${tone}`}>{title}</h3>
        <table className="ju-table toto-review-table">
            <thead><tr><th scope="col">事项内容</th><th scope="col">{timeLabel}</th></tr></thead>
            <tbody>{items.length ? items.map((item) => <tr key={item.id}>
                <td><JuOverflowText text={item.content} /></td><td>{item.time || "—"}</td>
            </tr>) : <tr><td className="ju-table-empty" colSpan={2}>暂无{title}。</td></tr>}</tbody>
        </table>
    </section>;
}
