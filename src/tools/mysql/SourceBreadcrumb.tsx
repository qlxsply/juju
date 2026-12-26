import { clsx } from "clsx";
import compareStyles from "./compare.module.css";
import { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronDown, LoaderCircle } from "lucide-react";
import { JuBadge, JuInput, JuScrollArea } from "../../components/ju";
import { PopoverContent, PopoverPortal, PopoverRoot, PopoverTrigger } from "../../components/ui/popover";
import { MysqlNotice } from "./MysqlNotice";
import type { CompareSource, Level, Step } from "./useCompareSource";

const title = (step: Step) => step.options.find(item => item.value === step.value)?.label ?? `请选择${step.label}`;

function Menu({ step, choose }: { step: Step; choose: (value: string) => void }) {
    const id = useId();
    const [search, setSearch] = useState("");
    const [highlight, setHighlight] = useState(step.value);
    const options = step.options.filter(item => item.label.toLowerCase().includes(search.trim().toLowerCase()));
    const active = Math.max(0, options.findIndex(item => item.value === highlight));
    const activeId = options.length ? `${id}-${active}` : undefined;
    useEffect(() => {
        if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
    }, [activeId]);
    return <PopoverContent className={clsx("ju-select-content", compareStyles.pathMenu)} aria-label={step.label} align="start" sideOffset={5}
        tabIndex={-1} onOpenAutoFocus={event => {
            event.preventDefault();
            const menu = event.currentTarget as HTMLElement;
            (menu.querySelector("input") ?? menu).focus({ preventScroll: true });
        }} onCloseAutoFocus={event => event.preventDefault()}
        onKeyDown={event => {
            if (!options.length) return;
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                choose(options[active].value);
            } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                setHighlight(options[(active + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length].value);
            }
        }}>
        {step.level !== "kind" && <JuInput label={`搜索${step.label}`} labelHidden placeholder={`搜索${step.label}`}
            role="combobox" aria-expanded aria-controls={id} aria-activedescendant={activeId} value={search}
            onChange={event => { setSearch(event.currentTarget.value); setHighlight(undefined); }} />}
        <JuScrollArea tabIndex={-1}>
            <div role="listbox" id={id} aria-label={step.label}>
                {options.map((item, index) => <div key={item.value} id={`${id}-${index}`} className="ju-select-item"
                    role="option" aria-selected={step.value === item.value} data-highlighted={index === active ? "" : undefined}
                    onPointerMove={() => setHighlight(item.value)} onClick={() => choose(item.value)}>
                    {item.label}{step.value === item.value && <Check className="ju-icon-sm" />}
                </div>)}
                {!options.length && <div className="ju-select-item" data-disabled="">{search ? "没有匹配项" : `暂无可选${step.label}`}</div>}
            </div>
        </JuScrollArea>
    </PopoverContent>;
}

export type MenuLevel = Level | "more";

export function SourceBreadcrumb({ model, menu, disabled, show, choose }: {
    model: CompareSource; menu?: MenuLevel; disabled: boolean;
    show: (level?: MenuLevel) => void; choose: (step: Step, value: string) => void;
}) {
    const { trail, source, side, pending, match, error } = model;
    const { path, objects, search, schema } = source;
    const root = useRef<HTMLDivElement>(null);
    const [compact, setCompact] = useState(false);
    useEffect(() => {
        const observer = new ResizeObserver(([entry]) => setCompact(entry.contentRect.width < 380));
        observer.observe(root.current!);
        return () => observer.disconnect();
    }, []);
    const tables = match.objects.filter(item => item.kind === "table").length;
    const middle = trail.slice(1, -1);
    const folded = compact && middle.length > 0 && !middle.some(item => item.level === menu);
    const entries = folded ? [trail[0], undefined, trail.at(-1)!] : trail;
    return <div className={compareStyles.summary} ref={root}>
        <strong>{side}</strong>
        <div className={compareStyles.summaryText}>
            <div className={compareStyles.path}>
                {entries.map((entry, index) => {
                    const level = entry?.level ?? "more";
                    const text = entry ? title(entry) : "…";
                    return <PopoverRoot key={level} open={menu === level}
                        onOpenChange={open => { if (open || menu === level) show(open ? level : undefined); }}>
                        {index > 0 && <span aria-hidden>/</span>}
                        <PopoverTrigger asChild>
                            <button type="button" disabled={disabled} title={entry ? text : middle.map(title).join(" / ")}
                                aria-label={`${side} ${entry?.label ?? "中间层级"}：${text}`} data-prompt={entry && !entry.value || undefined}>
                                <span>{text}</span>{entry && !entry.value && <ChevronDown className="ju-icon-sm" />}
                            </button>
                        </PopoverTrigger>
                        <PopoverPortal>
                            <Menu step={entry ?? { level: "kind", label: "中间层级", options: middle.map(item => ({
                                value: item.level, label: `${item.label}：${title(item)}`,
                            })) }} choose={value => entry ? choose(entry, value) : show(value as Level)} />
                        </PopoverPortal>
                    </PopoverRoot>;
                })}
                {pending && <LoaderCircle className={`ju-icon ${compareStyles.sourceLoading}`} aria-label="正在读取来源" />}
                {error && <MysqlNotice text={error} level="error" />}
            </div>
            <small>
                <span>{schema ? `已选 ${match.objects.length} / ${objects.length} · ${tables} 张表 · ${match.objects.length - tables} 张视图`
                    : "尚未选择对比范围"}</span>
                {search && <span>匹配 {model.visible.length}</span>}
                {path.kind === "backup" && path.database && <JuBadge>{path.database.complete ? "完整可见范围" : "部分备份"}</JuBadge>}
            </small>
        </div>
    </div>;
}
