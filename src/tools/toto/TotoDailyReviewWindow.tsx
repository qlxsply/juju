import reviewStyles from "./daily-review.module.css";
import { useEffect, useState } from "react";
import { windowKey } from "../../sdk/windows/host";
import { JuList, JuOverflowText, JuScrollArea } from "../../components/ju";
import { windowReadiness } from "../../sdk/windows/window-readiness";
import { loadTotoDailyReview } from "./client";
import type { TotoDailyReview } from "./model";

export function TotoDailyReviewWindow() {
    const [review, setReview] = useState<TotoDailyReview | null>(null);
    const [error, setError] = useState("");
    useEffect(() => {
        const key = windowKey();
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
    return <JuScrollArea as="main" className={reviewStyles.reviewWindow} tabIndex={-1} label="每日盘点事项">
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
    return <section className={reviewStyles.reviewSection} aria-label={title}>
        <h3 className={tone === "success" ? reviewStyles.reviewTitleSuccess : reviewStyles.reviewTitleDestructive}>{title}（{items.length}）</h3>
        <JuList label={title} rows={items} rowKey="id" emptyMessage={`暂无${title}。`}
            columns={[
                { key: "content", title: "事项内容", minWidth: 128,
                    render: item => <JuOverflowText text={item.content} tabIndex={-1} /> },
                { key: "time", title: timeLabel, width: 170, render: item => item.time || "—" },
            ]} />
    </section>;
}
