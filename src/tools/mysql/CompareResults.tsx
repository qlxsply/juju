import { clsx } from "clsx";
import mysql from "./mysql.module.css";
import compareStyles from "./compare.module.css";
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
import { compareOnly, type Change, type ChangeSet } from "./changes";
import { MysqlNotice } from "./MysqlNotice";

const kinds = { database: "数据库属性", table: "表", view: "视图" };
const icons = { database: Database, table: Table2, view: Eye };
const groups = Object.keys(sections) as Section[];
const changes = (row: Difference) => row.properties?.filter(item => item.before !== item.after).length ?? 0;

interface Selection {
    changes: ChangeSet;
    selected: Set<string>;
    issues: Map<string, string>;
    update: (keys: Set<string>) => void;
}

function picker(selection: Selection | undefined, items: Change[], label: string) {
    if (!selection) return null;
    if (!items.length) return <span className={compareStyles.changePicker}>
        <JuCheckbox ariaLabel={`选择${label}`} checked={false} disabled />
    </span>;
    const count = items.filter(item => selection.selected.has(item.id)).length;
    const issue = items.find(item => selection.issues.has(item.id));
    return <span className={compareStyles.changePicker}>
        <JuCheckbox ariaLabel={`选择${label}`} checked={count === items.length ? true : count ? "indeterminate" : false}
            onCheckedChange={checked => {
                const next = new Set(selection.selected);
                for (const item of items) {
                    if (checked) next.add(item.id);
                    else next.delete(item.id);
                }
                selection.update(next);
            }} />
        {issue && <MysqlNotice level="error" text={selection.issues.get(issue.id)!} />}
    </span>;
}

interface ListSelection { selection?: Selection; items: Change[]; title: string }

function PropertyList({ rows, title, row, selection, items }: ListSelection & { rows: Property[]; row: Difference }) {
    const value = (side: "before" | "after", item: Property) => <span
        data-diff={item.before !== item.after && item[side] !== undefined ? side : undefined}>
        <JuOverflowText text={item[side] ?? "不存在"} />
    </span>;
    return <JuList label={title} rowHeight={36} headerHeight={32} appearance="status"
        rows={rows} rowKey="name"
        columns={[
            { key: "name", title: "属性", width: 200, render: item => <span className={compareStyles.changeName}>
                {picker(selection, items.filter(change => change.member === undefined && change.name === item.name), item.name)}
                <JuOverflowText text={item.name} />
                {compareOnly(row, item) && <JuBadge>仅对比</JuBadge>}
            </span> },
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

function MemberList({ rows, title, selection, items }: ListSelection & { rows: MemberRow[] }) {
    const attributes = [...rows[0].cells.keys()];
    const byName = new Map(items.map(change => [change.member, change]));
    return <div className={compareStyles.members}>
        <JuList label={title} rowHeight={32} headerHeight={32} appearance="status" rows={rows} rowKey="name"
            columns={[
                { key: "member", title: "名称", width: 164, render: row => {
                    const item = byName.get(row.name);
                    return <span className={compareStyles.changeName}>
                        {item && picker(selection, [item], `${title} ${row.name}`)}
                        <JuOverflowText text={row.name} />
                    </span>;
                } },
                { key: "side", title: "来源", width: 56, align: "center", render: row =>
                    sourceLines[row.status].map(({ side, mark, title }) =>
                        <span key={side} className={compareStyles.memberLine} data-status={row.status} title={title}>{mark}</span>) },
                ...attributes.map(name => ({
                    key: name, title: name, width: widths[name], minWidth: widths[name] ?? minimums[name] ?? 110,
                    render: (row: MemberRow) => {
                        const cell = row.cells.get(name);
                        return sourceLines[row.status].map(({ side }) => <span key={side} className={compareStyles.memberLine}
                            data-diff={cell?.before !== cell?.after ? side : undefined}>
                            <JuOverflowText text={cell?.[side] ?? "未采集"} />
                        </span>);
                    },
                })),
            ]} />
    </div>;
}

function Detail({ row, result, selection }: { row: Difference; result: Result; selection?: Selection }) {
    const [changesOnly, setChangesOnly] = useState(row.status !== "same");
    const onlyChanges = !!selection || changesOnly;
    const [closed, setClosed] = useState<Section[]>([]);
    const Icon = icons[row.kind ?? "database"];
    const find = (item: Result["a"]["objects"][number]) => item.name === row.objectName && item.kind === row.kind;
    const left = result.a.objects.find(find);
    const right = result.b.objects.find(find);
    const single = !left ? right : !right ? left : undefined;
    const fields = useMemo(() => {
        if (!left || !right || (row.incomplete && row.kind === "view")) return row.properties ?? [];
        return objectProperties(left, right, row.incomplete);
    }, [left, right, row]);
    const items = selection?.changes.get(row.id)?.items ?? [];
    const count = changes(row);
    return <section className={compareStyles.detail}>
        <header>{picker(selection, items, `当前${row.label}`)}<Icon size={21} /><h2 title={row.label}>{row.objectName ?? row.label}</h2>
            <span data-status={row.status}>{row.incomplete ? "需检查" : statuses[row.status]}{count ? ` · ${count} 处` : ""}</span>
            {!single && <div className={compareStyles.detailTools}>
                {!selection && <JuCheckbox label="仅显示差异" checked={changesOnly} onCheckedChange={setChangesOnly} />}
                <JuButton variant="ghost" size="compact" onClick={() => setClosed([])}>全部展开</JuButton>
                <JuButton variant="ghost" size="compact" onClick={() => setClosed(groups)}>全部折叠</JuButton>
            </div>}
        </header>
        <JuScrollArea label="结构属性差异">
            {row.notes.map(note => <p key={note} className={compareStyles.diffNote}>{note}</p>)}
            {single ? <><p>{left ? "仅 A 选区存在，纳入 SQL 后将删除此对象。" : "仅 B 选区存在，纳入 SQL 后将创建此对象。"}</p>
                <ObjectDetail object={single} stacked /></> : groups.map(group => {
                const { rows, summary, total } = sectionDisplay(fields.filter(field => field.group === group), onlyChanges);
                if (!rows.length && !summary.length) return null;
                const title = group === "column" && row.kind === "view" ? "输出字段" : sections[group];
                const choices = items.filter(item => item.group === group);
                return <JuAccordion key={group} heading={<>{title}{total > 0 && <JuBadge variant="warning">{total} 处</JuBadge>}</>}
                    action={row.kind !== "view" && picker(selection, choices, `全部${title}`)}
                    open={!closed.includes(group)} onOpenChange={open => setClosed(open ? closed.filter(id => id !== group) : [...closed, group])}>
                    {group === "query" ? <div className={compareStyles.query}>
                        <div>A · 当前结构<pre>{summary[0].before}</pre></div><div>B · 目标结构<pre>{summary[0].after}</pre></div>
                    </div> : <>
                        {summary.length > 0 && <PropertyList rows={summary} title={title} row={row} selection={row.kind === "view" ? undefined : selection} items={choices} />}
                        {rows.length > 0 && <MemberList rows={rows} title={title} selection={selection} items={choices} />}
                    </>}
                </JuAccordion>;
            })}
            {!single && !(onlyChanges ? count : fields.length) && !row.notes.length && <JuEmptyState title="结构相同" />}
        </JuScrollArea>
    </section>;
}

export function CompareResults({ result, filter, setFilter, selection }: {
    result: Result; filter: string; setFilter: (filter: string) => void; selection?: Selection;
}) {
    const [selected, setSelected] = useState<string>();
    const [search, setSearch] = useState("");
    const [kindFilter, setKind] = useState("all");
    const kind = selection ? "all" : kindFilter;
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
        const choices = (row: Difference) => selection?.changes.get(row.id)?.items ?? [];
        nodes.push({ id: `group:${key}`, label: kinds[key], icon: picker(selection, items.flatMap(choices), `当前列表全部${kinds[key]}`), suffix: <small>{items.length}</small>,
            onSelect: () => setSelected(items[0].id),
            children: items.map(row => ({
                id: row.id, label: row.objectName ?? "默认属性", icon: <>{picker(selection, choices(row), row.label)}<Icon /></>,
                suffix: <small data-status={row.status} title={statuses[row.status]}>
                    {row.incomplete ? "需检查" : row.status === "changed" ? changes(row) || "需检查" : statuses[row.status]}
                </small>,
                onSelect: () => setSelected(row.id),
            })) });
    }
    const current = ordered.find(row => row.id === selected) ?? ordered[0];
    const sidebar = <aside className={clsx(mysql.tree, compareStyles.diffTree)}>
        <div className={compareStyles.filters}>
            <JuInput label="搜索对象" labelHidden type="search" placeholder="搜索表或视图" value={search}
                onChange={event => setSearch(event.currentTarget.value)} />
            <JuSelect ariaLabel="状态" disabled={!!selection} value={filter} options={[
                { value: "different", label: "仅差异" }, { value: "all", label: "全部状态" },
                ...Object.entries(statuses).map(([value, label]) => ({ value, label })),
            ]} onValueChange={setFilter} />
            <JuSelect ariaLabel="对象类型" disabled={!!selection} value={kind} options={[
                { value: "all", label: "全部类型" }, ...Object.entries(kinds).map(([value, label]) => ({ value, label })),
            ]} onValueChange={setKind} />
        </div>
        <JuScrollArea label="对比对象">
            <JuTree label="对比对象" nodes={nodes} selected={current?.id} selectOnNavigate />
        </JuScrollArea>
    </aside>;
    return <JuSplitter label="对比对象宽度" initial={260} min={210} minSecond={455} first={sidebar}
        second={current ? <Detail key={`${current.id}:${Boolean(selection)}`} row={current} result={result} selection={selection} />
            : <JuEmptyState title={rows.every(row => row.status === "same") ? "所选范围内结构一致" : "当前筛选范围没有匹配对象"}
                action={selection
                    ? <JuButton variant="outline" onClick={() => setSearch("")}>清空搜索</JuButton>
                    : <JuButton variant="outline" onClick={() => { setSearch(""); setFilter("all"); setKind("all"); }}>查看全部对象</JuButton>} />} />;
}
