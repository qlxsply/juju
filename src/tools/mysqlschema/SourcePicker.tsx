import { useState, type ReactNode } from "react";
import { Eye, RefreshCw, Table2 } from "lucide-react";
import { filterListRows, JuIconButton, JuInput, JuList, JuListPanel, JuListToolbar, JuPagination, JuSelect } from "../../components/ju";
import type { MysqlProfile } from "../../sdk/mysql";
import { emptyLive, listObjects, listSchemas, type LiveChoice, type Selection } from "./capture";
import { labelKind, objectKey, type Identity } from "./model";
import type { SchemaWork } from "./work";

export function ObjectsPicker({ objects, selected, onChange, disabled, accessory, placeholder }: {
    objects: Identity[]; selected: Selection; onChange: (selection: Selection) => void; disabled: boolean;
    accessory?: ReactNode; placeholder?: string;
}) {
    const [search, setSearch] = useState("");
    const [page, setPage] = useState(1);
    const checked = new Set(selected === "all" ? objects.map(objectKey) : selected);
    const visible = filterListRows(objects, search, ["name"]);
    const pageSize = 60;
    const pageCount = Math.max(1, Math.ceil(visible.length / pageSize));
    const current = Math.min(page, pageCount);
    return <div className="mysql-object-picker">
        <div className="mysql-selection-count"><span aria-live="polite">已选 {checked.size} / {objects.length}
            {search && ` · 匹配 ${visible.length}`}</span>{accessory}</div>
        <JuListPanel>
            <JuListToolbar actions={[
                { key: "all", label: "全选此库", disabled: disabled || !objects.length, onClick: () => onChange(objects.map(objectKey)) },
                { key: "filtered", label: "选中筛选结果", disabled: disabled || !visible.length,
                    onClick: () => onChange([...new Set([...checked, ...visible.map(objectKey)])]) },
                { key: "clear", label: "清空", variant: "ghost", disabled: disabled || !checked.size, onClick: () => onChange([]) },
            ]} filters={<JuInput label="搜索表或视图" labelHidden type="search" placeholder="搜索表或视图"
                value={search} onChange={event => { setSearch(event.currentTarget.value); setPage(1); }} />} />
            <JuList label="表与视图" rows={visible.slice((current - 1) * pageSize, current * pageSize)}
                rowKey={objectKey} rowHeight={34} selection={{ keys: checked, scope: visible, disabled,
                    label: item => `${labelKind(item.kind)} ${item.name}`, onChange: keys => onChange([...keys].map(String)) }}
                onRowClick={item => {
                    if (disabled) return;
                    const key = objectKey(item);
                    onChange(checked.has(key) ? [...checked].filter(id => id !== key) : [...checked, key]);
                }}
                emptyMessage={placeholder ?? (objects.length ? "没有匹配对象" : "此库没有可见表或视图")}
                columns={[{ key: "object", title: "对象名称", render: object =>
                    <span className="mysql-object-choice" title={`${labelKind(object.kind)} ${object.name}`}>
                        {object.kind === "table" ? <Table2 size={15} /> : <Eye size={15} />}{object.name}
                    </span> }]} />
        </JuListPanel>
        {pageCount > 1 && <JuPagination page={current} pageCount={pageCount} onPageChange={setPage} />}
    </div>;
}

export function LivePicker({ profiles, choice, onChange, work }: {
    profiles: MysqlProfile[]; choice: LiveChoice; onChange: (choice: LiveChoice) => void; work: SchemaWork;
}) {
    const profile = profiles.find(row => row.config.id === choice.profile);
    function load(id: string, schema?: string, refresh = false) {
        const current = profiles.find(profile => profile.config.id === id);
        if (!current) return;
        const next = schema ? { ...choice, schema, objects: null, selected: [] } satisfies LiveChoice
            : { ...emptyLive(), profile: id };
        onChange(next);
        void work.run(schema ? "加载表与视图" : "读取可见数据库", async ({ signal }) => {
            if (schema) {
                const objects = await listObjects(current, schema, signal);
                signal.throwIfAborted();
                const previous = new Set(choice.selected === "all" ? choice.objects?.map(objectKey) : choice.selected);
                onChange({ ...next, objects, selected: refresh ? objects.map(objectKey).filter(key => previous.has(key)) : [] });
            } else {
                const schemas = await listSchemas(current, signal);
                signal.throwIfAborted();
                onChange({ ...next, schemas });
            }
        });
    }
    return <div className="mysql-picker">
        <div className="mysql-fields">
            <JuSelect label="连接" value={choice.profile}
                options={profiles.map(row => ({ value: row.config.id, label: row.name }))}
                disabled={work.busy} onValueChange={id => load(id)} />
            <JuSelect label="数据库" value={choice.schema}
                options={choice.schemas.map(schema => ({ value: schema, label: schema }))}
                disabled={work.busy || !choice.schemas.length} onValueChange={schema => load(choice.profile, schema)} />
            <JuIconButton label="刷新数据库" title="刷新数据库" disabled={work.busy || !profile} onClick={() => load(choice.profile)}>
                <RefreshCw size={15} />
            </JuIconButton>
        </div>
        <ObjectsPicker key={`${choice.profile}/${choice.schema}`} objects={choice.objects ?? []} selected={choice.selected}
            disabled={work.busy || !choice.objects} onChange={selected => onChange({ ...choice, selected })}
            placeholder={choice.objects ? undefined : choice.schema ? "等待读取对象" : "请选择数据库"}
            accessory={<JuIconButton label="刷新对象" title="刷新对象" size="compact" disabled={!choice.schema || work.busy}
                onClick={() => load(choice.profile, choice.schema, true)}><RefreshCw size={14} /></JuIconButton>} />
    </div>;
}
