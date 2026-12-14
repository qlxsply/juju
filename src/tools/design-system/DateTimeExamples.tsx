import { useState } from "react";
import { Temporal } from "@js-temporal/polyfill";
import {
    JuDatePicker, JuDateRangePicker, JuDateTimePicker, JuPresetDateRangePicker,
    JuRelativeTime, JuSelect, JuTimePicker, type DateRange, type JuTimeLevel,
} from "../../components/ju";
import { useTimeContext } from "../../components/date-time/time-context";
import { ShowcaseExample } from "./ShowcaseExample";

const emptyRange: DateRange = { start: null, endExclusive: null };
const exampleInstant = "2026-11-21T01:30:00Z";

export function DatePickerExamples() {
    const time = useTimeContext();
    const [start, setStart] = useState<string | null>(null);
    const [end, setEnd] = useState<string | null>(null);
    return <>
        <ShowcaseExample title="日期选择与清空" description="未选择时，日历以预览日期为起点。选中的日期不含时间或时区。">
            <JuDatePicker {...time} label="计划日期" defaultValue={null} />
        </ShowcaseExample>
        <ShowcaseExample title="范围限制" code="min / max" description="限定在 2026 年 11 月，且两个边界当天均可选。">
            <JuDatePicker {...time} label="日期范围限制" defaultValue="2026-11-21" min="2026-11-01" max="2026-11-30" />
        </ShowcaseExample>
        <ShowcaseExample title="两端互相约束" description="结束日期不可早于开始日期，允许同一天。">
            <JuDatePicker {...time} label="开始日期" value={start} max={end ?? undefined} onChange={setStart} />
            <JuDatePicker {...time} label="结束日期" value={end} min={start ?? undefined} onChange={setEnd} />
        </ShowcaseExample>
        <ShowcaseExample title="只读日期" code="readOnly" description="显示已保存的日期，不能打开日历更改。">
            <JuDatePicker {...time} label="登记日期" value="2026-11-21" readOnly />
        </ShowcaseExample>
        <ShowcaseExample title="禁用日期" code="disabled" description="当前操作不可用，字段不进入 Tab 顺序。">
            <JuDatePicker {...time} label="禁用日期" value="2026-11-21" disabled />
        </ShowcaseExample>
    </>;
}

function rangeValueHint(range: DateRange) {
    if (range.start && range.endExclusive) {
        return `范围值：${range.start} 至 ${range.endExclusive}（不含结束边界）。`;
    }
}

export function DateRangePickerExamples() {
    const time = useTimeContext();
    const [range, setRange] = useState(emptyRange);
    const [restricted, setRestricted] = useState(emptyRange);
    return <>
        <ShowcaseExample title="日期范围" description="可选择多日或单日，内部值的结束边界不包含在范围内。">
            <JuDateRangePicker {...time} label="日期范围" value={range} onChange={setRange} hint={rangeValueHint(range)} />
        </ShowcaseExample>
        <ShowcaseExample title="禁止跨越禁用日期" code="disabledDates" description="可在 2026 年 11 月测试：不能选择或跨越 11 月 13 日。">
            <JuDateRangePicker {...time} label="禁止跨越的日期范围" value={restricted} onChange={setRestricted} disabledDates={["2026-11-13"]} />
        </ShowcaseExample>
    </>;
}

export function PresetDateRangePickerExamples() {
    const time = useTimeContext();
    const [range, setRange] = useState(emptyRange);
    const [custom, setCustom] = useState(emptyRange);
    return <>
        <ShowcaseExample title="按预览时间计算预设" description="切换顶部的预览日期或时区，再选择「本周」「本月」，观察范围变化。">
            <JuPresetDateRangePicker {...time} label="预设日期范围" value={range} onChange={setRange} hint={rangeValueHint(range)} />
        </ShowcaseExample>
        <ShowcaseExample title="手动选择" description="也可手动选取两个日期，不受快捷选项限制。">
            <JuPresetDateRangePicker {...time} label="自定义日期范围" value={custom} onChange={setCustom} />
        </ShowcaseExample>
    </>;
}

export function TimePickerExamples() {
    const time = useTimeContext();
    return <>
        <ShowcaseExample title="时间选择与清空" description="空值首次打开以预览时分为参考。选中的值是无时区的 HH:mm。">
            <JuTimePicker {...time} label="计划时间" defaultValue={null} />
        </ShowcaseExample>
        <ShowcaseExample title="12 小时制" code="hourCycle={12}" description="同一个 13:30 使用下午时段显示。">
            <JuTimePicker {...time} label="12 小时制" defaultValue="13:30" hourCycle={12} />
        </ShowcaseExample>
        <ShowcaseExample title="24 小时制" code="hourCycle={24}" description="下午的时间直接按 0 至 23 小时显示。">
            <JuTimePicker {...time} label="24 小时制" defaultValue="13:30" hourCycle={24} />
        </ShowcaseExample>
        <ShowcaseExample title="范围限制" code="min / max" description="允许选择 08:00 至 18:00，包含两端。">
            <JuTimePicker {...time} label="营业时间" defaultValue="09:30" min="08:00" max="18:00" />
        </ShowcaseExample>
        <ShowcaseExample title="分钟步长" code="minuteStep={5}" description="每次调整分钟以 5 分钟为步长。">
            <JuTimePicker {...time} label="预约时间" defaultValue="09:30" minuteStep={5} />
        </ShowcaseExample>
        <ShowcaseExample title="只读时间" code="readOnly" description="显示已确定的时分，不能打开选择器更改。">
            <JuTimePicker {...time} label="已保存时间" value="09:30" readOnly />
        </ShowcaseExample>
        <ShowcaseExample title="禁用时间" code="disabled" description="不可操作，也不进入 Tab 顺序。">
            <JuTimePicker {...time} label="禁用时间" value="09:30" disabled />
        </ShowcaseExample>
    </>;
}

function absoluteTimeHint(value: string | null) {
    if (value) return `日期时间（UTC）：${Temporal.Instant.from(value).toString({ smallestUnit: "minute" })}`;
}

export function DateTimePickerExamples() {
    const time = useTimeContext();
    const [value, setValue] = useState<string | null>(exampleInstant);
    const [newYorkValue, setNewYorkValue] = useState<string | null>("2026-11-01T04:30:00Z");
    const [disambiguation, setDisambiguation] = useState<"reject" | "earlier" | "later">("reject");
    return <>
        <ShowcaseExample title="绝对时间与本地显示" description="手动选择日期时间，或切换顶部时区，比较界面显示与内部绝对时间。">
            <JuDateTimePicker {...time} label="日期和时间" value={value} onChange={setValue} hint={absoluteTimeHint(value)} />
        </ShowcaseExample>
        <ShowcaseExample title="默认预览时刻" code="now" description="未传入选中值时，默认显示顶部设置的预览时刻。">
            <JuDateTimePicker {...time} label="默认预览时刻" readOnly />
        </ShowcaseExample>
        <ShowcaseExample title="范围限制" code="min / max" description="选择范围限定在指定的绝对时间内。">
            <JuDateTimePicker {...time} label="限制在 2026 年 11 月（UTC）" defaultValue={exampleInstant}
                min="2026-11-01T00:00:00Z" max="2026-11-30T23:59:00Z" />
        </ShowcaseExample>
        <ShowcaseExample title="夏令时歧义" code="disambiguation" description="在此纽约示例中，选择 2026 年 11 月 1 日 01:30，再比较重复时间处理策略。">
            <JuSelect label="重复时间处理" value={disambiguation}
                onValueChange={(next) => setDisambiguation(next as typeof disambiguation)}
                options={[
                    { value: "reject", label: "拒绝歧义时间" },
                    { value: "earlier", label: "选择较早时刻" },
                    { value: "later", label: "选择较晚时刻" },
                ]}
            />
            <JuDateTimePicker {...time} timeZone="America/New_York" label="纽约日期时间"
                value={newYorkValue} onChange={setNewYorkValue} disambiguation={disambiguation} hint={absoluteTimeHint(newYorkValue)} />
        </ShowcaseExample>
        <ShowcaseExample title="只读日期时间" code="readOnly" description="显示已有值，仍会按预览时区和语言地区格式化。">
            <JuDateTimePicker {...time} label="记录时间" value={exampleInstant} readOnly />
        </ShowcaseExample>
        <ShowcaseExample title="禁用日期时间" code="disabled" description="不可编辑，也不进入 Tab 顺序。">
            <JuDateTimePicker {...time} label="禁用日期时间" value={exampleInstant} disabled />
        </ShowcaseExample>
        <ShowcaseExample title="无效日期时间" description="无效值由字段的校验图标说明。">
            <JuDateTimePicker {...time} label="无效日期时间" value="invalid-date-time" />
        </ShowcaseExample>
    </>;
}

function demoTimeLevel(milliseconds: number): JuTimeLevel {
    if (milliseconds <= 0) return "danger";
    if (milliseconds <= 2 * 60 * 60_000) return "warning";
    if (milliseconds <= 24 * 60 * 60_000) return "reminder";
    return "normal";
}

const timeOffsets = [
    ["正常：超过 24 小时", 25 * 60, "目标固定为进入本页时的 25 小时后。修改顶部的预览时间即可观察变化。"],
    ["提醒：恰好 24 小时", 24 * 60, "恰好剩余 24 小时，显示为提醒级别。"],
    ["提醒：超过 2 小时", 121, "初始剩余 2 小时 1 分钟，仍属于提醒级别。"],
    ["警告：恰好 2 小时", 120, "恰好剩余 2 小时，达到警告边界。"],
    ["警告：不足 1 分钟", 0.5, "初始剩余 30 秒，观察不足一分钟时的相对时间显示。"],
    ["危险：恰好到时", 0, "目标与进入本页时的预览时刻一致。"],
    ["危险：已超时", -1500, "目标为进入本页时的 25 小时前。"],
] as const;

export function RelativeTimeExamples() {
    const time = useTimeContext();
    const now = Temporal.Instant.from(time.now).epochMilliseconds;
    const [comparisonBase] = useState(now);
    const formatter = new Intl.DateTimeFormat(time.locale, { timeZone: time.timeZone, dateStyle: "short", timeStyle: "medium" });
    return <>
        {timeOffsets.map(([title, minutes, description]) => {
            const target = comparisonBase + minutes * 60_000;
            return <ShowcaseExample key={title} title={title} description={description}>
                <JuRelativeTime now={now} target={target} original={formatter.format(target)} targetLabel="计划时间" getLevel={demoTimeLevel} />
            </ShowcaseExample>;
        })}
        <ShowcaseExample title="仅危险级别显示相对时间" code="relativeFrom" description="未达到指定级别时显示原时间。">
            <JuRelativeTime now={now} target={comparisonBase + 3600_000}
                original={formatter.format(comparisonBase + 3600_000)} getLevel={demoTimeLevel} relativeFrom="danger" />
        </ShowcaseExample>
        <ShowcaseExample title="未设置目标时间" description="没有目标时显示占位内容。">
            <JuRelativeTime target={null} original={null} getLevel={demoTimeLevel} />
        </ShowcaseExample>
    </>;
}
