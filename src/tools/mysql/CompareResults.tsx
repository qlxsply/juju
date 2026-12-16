import { useMemo, useState } from "react";
import { Database, Eye, Table2 } from "lucide-react";
import {
    filterListRows, JuAccordion, JuBadge, JuButton, JuCheckbox, JuEmptyState, JuInput, JuList,
    JuOverflowText, JuScrollArea, JuSelect, JuSplitter, JuTree, type JuTreeNode,
} from "../../components/ju";
import { ObjectDetail } from "./BackupPane";
import type { Result } from "./ComparePane";
import { statuses, type Difference } from "./compare";
import { objectProperties, sections, type Property, type Section } from "./structure";
import { sectionDisplay, type MemberRow } from "./compare-display";

const kinds = { database: "数据库属性", table: "表", view: "视图" };
const icons = { database: Database, table: Table2, view: Eye };
const groups = Object.keys(sections) as Section[];
const changes = (row: Difference) => row.properties?.filter(item => item.before !== item.after).length ?? 0;

function PropertyList({ rows, title }: { rows: Property[]; title: string }) {
    const value = (side: "before" | "after", item: Property) => <span
        data-diff={item.before !== item.after && item[side] !== undefined ? side : undefined}>
        <JuOverflowText text={item[side] ?? "不存在"} />
    </span>;
    return <JuList label={title} rowHeight={34} headerHeight={32} appearance="status"
        rows={rows} rowKey="name"
        columns={[
            { key: "name", title: "属性", width: 110 },
            { key: "before", title: "A · 当前结构", minWidth: 135, render: item => value("before", item) },
            { key: "after", title: "B · 目标结构", minWidth: 135, render: item => value("after", item) },
        ]} />;
}

// The marker describes A → B; the displayed value comes from whichever side exists.
const sourceLines = {
    same: [{ side: "before", mark: "A/B", title: "A 与 B 结构相同" }],
    changed: [
        { side: "before", mark: "A", title: "A · 当前结构" },
        { side: "after", mark: "B", title: "B · 目标结构" },
    ],
    onlyA: [{ side: "before", mark: "B-", title: "仅 A 存在 · A → B 删除（B-），B → A 新增（A+）" }],
    onlyB: [{ side: "after", mark: "B+", title: "仅 B 存在 · A → B 新增（B+），B → A 删除（A-）" }],
} as const;
const widths: Record<string, number> = { 允许空值: 86, 可见: 64, 唯一: 64, 启用: 64, 字符集: 96 };
const minimums: Record<string, number> = { 排序规则: 160, 索引列: 180, 注释: 160, 生成表达式: 130 };

function MemberList({ rows, title }: { rows: MemberRow[]; title: string }) {
    const attributes = [...rows[0].cells.keys()];
    return <div className="mysql-members">
        <JuList label={title} rowHeight={32} headerHeight={32} appearance="status" rows={rows} rowKey="name"
            columns={[
                { key: "member", title: "名称", width: 164, render: row => <JuOverflowText text={row.name} /> },
                { key: "side", title: "来源", width: 56, align: "center", render: row =>
                    sourceLines[row.status].map(({ side, mark, title }) =>
                        <span key={side} className="mysql-member-line" data-status={row.status} title={title}>{mark}</span>) },
                ...attributes.map(name => ({
                    key: name, title: name, width: widths[name], minWidth: widths[name] ?? minimums[name] ?? 110,
                    render: (row: MemberRow) => {
                        const cell = row.cells.get(name);
                        return sourceLines[row.status].map(({ side }) => <span key={side} className="mysql-member-line"
                            data-diff={cell?.before !== cell?.after ? side : undefined}>
                            <JuOverflowText text={cell?.[side] ?? "未采集"} />
                        </span>);
                    },
                })),
            ]} />
    </div>;
}

function Detail({ row, result }: { row: Difference; result: Result }) {
    const [onlyChanges, setOnlyChanges] = useState(row.status !== "same");
    const [closed, setClosed] = useState<Section[]>([]);
    const Icon = icons[row.kind ?? "database"];
    const find = (item: Result["a"]["objects"][number]) => item.name === row.objectName && item.kind === row.kind;
    const left = result.a.objects.find(find);
    const right = result.b.objects.find(find);
    const single = !left ? right : !right ? left : undefined;
    const fields = useMemo(() => {
        if (!left || !right || (row.incomplete && row.kind === "view")) return row.properties ?? [];
        return objectProperties(left, right, result.a.schema, result.b.schema, row.incomplete ? null : undefined);
    }, [left, right, row, result]);
    const count = changes(row);
    return <section className="mysql-detail">
        <header><Icon size={21} /><h2 title={row.label}>{row.objectName ?? row.label}</h2>
            <span data-status={row.status}>{row.incomplete ? "需检查" : statuses[row.status]}{count ? ` · ${count} 处` : ""}</span>
            {!single && <div className="mysql-detail-tools">
                <JuCheckbox label="仅显示差异" checked={onlyChanges} onCheckedChange={setOnlyChanges} />
                <JuButton variant="ghost" size="compact" onClick={() => setClosed([])}>全部展开</JuButton>
                <JuButton variant="ghost" size="compact" onClick={() => setClosed(groups)}>全部折叠</JuButton>
            </div>}
        </header>
        <JuScrollArea label="结构属性差异">
            {row.notes.map(note => <p key={note} className="mysql-diff-note">{note}</p>)}
            {single ? <><p>{left ? "仅 A 选区存在，纳入 SQL 后将删除此对象。" : "仅 B 选区存在，纳入 SQL 后将创建此对象。"}</p>
                <ObjectDetail object={single} stacked /></> : groups.map(group => {
                const { rows, summary, total } = sectionDisplay(fields.filter(field => field.group === group), onlyChanges);
                if (!rows.length && !summary.length) return null;
                const title = group === "column" && row.kind === "view" ? "输出字段" : sections[group];
                return <JuAccordion key={group} heading={<>{title}{total > 0 && <JuBadge variant="warning">{total} 处</JuBadge>}</>}
                    open={!closed.includes(group)} onOpenChange={open => setClosed(open ? closed.filter(id => id !== group) : [...closed, group])}>
                    {group === "query" ? <div className="mysql-query">
                        <div>A · 当前结构<pre>{summary[0].before}</pre></div><div>B · 目标结构<pre>{summary[0].after}</pre></div>
                    </div> : <>
                        {summary.length > 0 && <PropertyList rows={summary} title={title} />}
                        {rows.length > 0 && <MemberList rows={rows} title={title} />}
                    </>}
                </JuAccordion>;
            })}
            {!single && !(onlyChanges ? count : fields.length) && !row.notes.length && <JuEmptyState title="结构相同" />}
        </JuScrollArea>
    </section>;
}

export function CompareResults({ result, filter, setFilter }: {
    result: Result; filter: string; setFilter: (filter: string) => void;
}) {
    const [selected, setSelected] = useState<string>();
    const [search, setSearch] = useState("");
    const [kind, setKind] = useState("all");
    const rows = result.comparison.differences;
    const visible = filterListRows(rows, search, ["label"]).filter(row =>
        filter === "all" || (filter === "different" ? row.status !== "same" : filter === row.status));
    const nodes: JuTreeNode[] = [];
    const ordered: Difference[] = [];
    for (const key of Object.keys(kinds) as (keyof typeof kinds)[]) {
        if (kind !== "all" && kind !== key) continue;
        const items = visible.filter(row => (row.kind ?? "database") === key);
        if (!items.length) continue;
        ordered.push(...items);
        const Icon = icons[key];
        nodes.push({ id: `group:${key}`, label: kinds[key], icon: null, suffix: <small>{items.length}</small>,
            onSelect: () => setSelected(items[0].id),
            children: items.map(row => ({
                id: row.id, label: row.objectName ?? "默认属性", icon: <Icon />,
                suffix: <small data-status={row.status} title={statuses[row.status]}>
                    {row.incomplete ? "需检查" : row.status === "changed" ? changes(row) || "需检查" : statuses[row.status]}
                </small>,
                onSelect: () => setSelected(row.id),
            })) });
    }
    const current = ordered.find(row => row.id === selected) ?? ordered[0];
    const sidebar = <aside className="mysql-tree mysql-diff-tree">
        <div className="mysql-filters">
            <JuInput label="搜索对象" labelHidden type="search" placeholder="搜索表或视图" value={search}
                onChange={event => setSearch(event.currentTarget.value)} />
            <JuSelect ariaLabel="状态" value={filter} options={[
                { value: "different", label: "仅差异" }, { value: "all", label: "全部状态" },
                ...Object.entries(statuses).map(([value, label]) => ({ value, label })),
            ]} onValueChange={setFilter} />
            <JuSelect ariaLabel="对象类型" value={kind} options={[
                { value: "all", label: "全部类型" }, ...Object.entries(kinds).map(([value, label]) => ({ value, label })),
            ]} onValueChange={setKind} />
        </div>
        <JuScrollArea label="对比对象">
            <JuTree label="对比对象" nodes={nodes} selected={current?.id} selectOnNavigate />
        </JuScrollArea>
    </aside>;
    return <JuSplitter label="对比对象宽度" initial={260} min={210} minSecond={455} first={sidebar}
        second={current ? <Detail key={current.id} row={current} result={result} />
            : <JuEmptyState title={rows.every(row => row.status === "same") ? "所选范围内结构一致" : "当前筛选范围没有匹配对象"}
                action={<JuButton variant="outline" onClick={() => { setSearch(""); setFilter("all"); setKind("all"); }}>查看全部对象</JuButton>} />} />;
}
