import { useState } from "react";
import { JuButton, JuCheckbox, JuEmptyState, JuPagination, JuSearchInput, JuSelect } from "../../components/ju";
import type { MysqlProfile } from "../../sdk/mysql";
import { emptyLive, listObjects, listSchemas, type LiveChoice, type Selection } from "./capture";
import { labelKind, objectKey, type Identity } from "./model";
import type { SchemaWork } from "./work";

export function ObjectsPicker({ objects, selected, onChange, disabled }: {
    objects: Identity[]; selected: Selection; onChange: (selection: Selection) => void; disabled: boolean;
}) {
    const [search, setSearch] = useState("");
    const [page, setPage] = useState(1);
    const checked = new Set(selected === "all" ? objects.map(objectKey) : selected);
    const visible = objects.filter(object => object.name.toLowerCase().includes(search.trim().toLowerCase()));
    const pageSize = 60;
    const pageCount = Math.max(1, Math.ceil(visible.length / pageSize));
    const current = Math.min(page, pageCount);
    return <div className="mysql-object-picker">
        <div className="mysql-actions">
            <JuSearchInput label="搜索表或视图" value={search} onValueChange={value => { setSearch(value); setPage(1); }} />
            <JuButton size="compact" variant="outline" disabled={disabled || !objects.length} onClick={() => onChange(objects.map(objectKey))}>全选此库</JuButton>
            <JuButton size="compact" variant="outline" disabled={disabled || !visible.length} onClick={() =>
                onChange([...new Set([...checked, ...visible.map(objectKey)])])}>选中筛选结果</JuButton>
            <JuButton size="compact" variant="ghost" disabled={disabled || !checked.size} onClick={() => onChange([])}>清空</JuButton>
        </div>
        <span aria-live="polite">已选择 {checked.size} / {objects.length}；当前显示 {visible.length}</span>
        <div className="mysql-object-list">
            {visible.slice((current - 1) * pageSize, current * pageSize).map(object => {
                const key = objectKey(object);
                return <div key={key}>
                    <JuCheckbox label={`${object.name} · ${labelKind(object.kind)}`} checked={checked.has(key)} disabled={disabled}
                        onCheckedChange={value => onChange(value ? [...checked, key] : [...checked].filter(item => item !== key))} />
                </div>;
            })}
            {!visible.length && <JuEmptyState title={objects.length ? "没有匹配对象" : "此库没有可见表或视图"} />}
        </div>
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
            <JuButton variant="outline" disabled={work.busy || !profile} onClick={() => load(choice.profile)}>刷新数据库</JuButton>
            <JuSelect label="数据库" value={choice.schema}
                options={choice.schemas.map(schema => ({ value: schema, label: schema }))}
                disabled={work.busy || !choice.schemas.length} onValueChange={schema => load(choice.profile, schema)} />
        </div>
        {choice.objects !== null && <ObjectsPicker key={`${choice.profile}/${choice.schema}`} objects={choice.objects} selected={choice.selected}
            disabled={work.busy} onChange={selected => onChange({ ...choice, selected })} />}
        {choice.schema && !work.busy && <JuButton size="compact" variant="ghost" onClick={() => load(choice.profile, choice.schema, true)}>
            刷新对象
        </JuButton>}
    </div>;
}
