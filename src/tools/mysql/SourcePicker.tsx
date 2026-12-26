import compareStyles from "./compare.module.css";
import { Eye, Table2 } from "lucide-react";
import { JuInput, JuList, JuListPanel, JuListToolbar, JuOverflowText } from "../../components/ju";
import { labelKind, objectKey } from "./model";
import { matchObjects } from "./matching";
import type { CompareSource } from "./useCompareSource";

export function ObjectsPicker({ model, other, busy }: { model: CompareSource; other: CompareSource; busy: boolean }) {
    const { source, select, visible } = model;
    const { objects, selected, search } = source;
    const disabled = busy || !source.schema;
    const checked = new Set(selected);
    return <section className={compareStyles.objectPicker} aria-label={`${model.side} 表与视图`} aria-busy={model.pending} inert={model.pending}>
        <JuListPanel>
            <JuListToolbar actions={[
                { key: "all", label: "全选此库", disabled: disabled || !objects.length, onClick: () => select(objects.map(objectKey)) },
                { key: "filtered", label: "选中筛选结果", disabled: disabled || !visible.length,
                    onClick: () => select([...new Set([...checked, ...visible.map(objectKey)])]) },
                { key: "clear", label: "清空", variant: "ghost", disabled: disabled || !checked.size, onClick: () => select([]) },
                { key: "match", label: "匹配另一侧", disabled: disabled || other.pending || !other.match.schema,
                    onClick: () => select(matchObjects(objects, other.match.objects)) },
            ]} filters={<JuInput label="搜索名称或注释" labelHidden type="search" placeholder="搜索名称或注释"
                disabled={disabled} value={search} onChange={event => model.search(event.currentTarget.value)} />} />
            <JuList label="表与视图" rows={visible} rowKey={objectKey} rowHeight={36} virtual
                selection={{ keys: checked, disabled, label: item => `${labelKind(item.kind)} ${item.name}`,
                    onChange: keys => select([...keys].map(String)) }}
                onRowClick={item => {
                    if (disabled) return;
                    const key = objectKey(item);
                    select(checked.has(key) ? selected.filter(id => id !== key) : [...selected, key]);
                }}
                emptyMessage={!source.schema ? `请选择${model.trail.at(-1)!.label}` : objects.length ? "没有匹配对象" : "此库没有可见表或视图"}
                columns={[
                    { key: "object", title: "对象名称", minWidth: 135, grow: 45, render: object =>
                        <span className={compareStyles.objectChoice}>
                            {object.kind === "table" ? <Table2 className="ju-icon" /> : <Eye className="ju-icon" />}
                            <JuOverflowText text={object.name} tabIndex={-1} />
                        </span> },
                    { key: "comment", title: "注释", minWidth: 165, grow: 55, render: object =>
                        <JuOverflowText text={object.comment || "—"} tabIndex={-1} /> },
                ]} />
        </JuListPanel>
    </section>;
}
