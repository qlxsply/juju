import { useState, type ReactNode } from "react";
import { Database, Eye, Folder as FolderIcon, Table2 } from "lucide-react";
import { JuBadge, JuButton, JuCheckbox, JuConfirmDialog, JuDialog, JuEmptyState, JuInput, JuList, JuOverflowText, JuTabs, JuToolbar } from "../../components/ju";
import type { MysqlProfile } from "../../sdk/mysql";
import { toolClient } from "../../sdk/ui";
import {
    backupSnapshot, checkedName, createFolder, deleteFolder, editFolder, saveBackup,
    type BackupCatalog, type BackupDatabase, type Folder,
} from "./backups";
import { capture, emptyLive, type LiveChoice } from "./capture";
import { ident, parseTable } from "./ddl";
import { labelKind, objectKey, type ObjectDefinition, type Snapshot } from "./model";
import { LivePicker } from "./SourcePicker";
import { SchemaNotice } from "./SchemaNotice";
import type { SchemaWork } from "./work";

const files = toolClient("mysqlschema");
const matches = (a: string[], b: string[]) => a.length === b.length && a.every((part, index) => part === b[index]);
const filename = (name: string) => `schema-${name.replace(/[<>:"/\\|?*\p{Cc}]/gu, "_").slice(0, 100) || "structure"}.sql`;
const statement = (sql: string) => sql.trimEnd().replace(/;$/, "") + ";";

function exportDatabase(snapshot: Snapshot) {
    const count = `表 ${snapshot.objects.filter(item => item.kind === "table").length}，视图 ${snapshot.objects.filter(item => item.kind === "view").length}`;
    return [`-- ${snapshot.complete ? "完整可见范围" : "部分备份"}：${count}\n-- 默认字符集：${snapshot.charset}；默认排序规则：${snapshot.collation}`, statement(snapshot.databaseDdl),
        `USE ${ident(snapshot.schema)};`, ...snapshot.objects.map(item => statement(item.ddl))].join("\n\n") + "\n";
}

function TreeNode({ label, active, select, children, icon }: {
    label: string; active: boolean; select: () => void; children?: ReactNode; icon: ReactNode;
}) {
    const [expanded, setExpanded] = useState(true);
    return <li>
        <div className="mysql-tree-row">
            {children && <button type="button" className="mysql-tree-toggle" aria-expanded={expanded}
                aria-label={`${expanded ? "折叠" : "展开"} ${label}`} onClick={() => setExpanded(!expanded)}>{expanded ? "⌄" : "›"}</button>}
            <button type="button" className="mysql-tree-label" title={label} aria-current={active ? "true" : undefined}
                onClick={select}>{icon}<span>{label}</span></button>
        </div>
        {children && expanded && <ul>{children}</ul>}
    </li>;
}

function ObjectDetail({ object }: { object: ObjectDefinition }) {
    const columns = <JuList label="字段" maxHeight="50vh" rowKey="name" rows={object.columns ?? []} columns={[
        { key: "name", title: "名称", minWidth: 110 },
        { key: "type", title: "类型", minWidth: 110 },
        { key: "nullable", title: "允许空值", width: 90, render: row => row.nullable ? "是" : "否" },
        { key: "defaultValue", title: "默认值", render: row => row.defaultValue ?? "—" },
        { key: "extra", title: "附加属性" },
        { key: "comment", title: "注释", minWidth: 110, render: row => <JuOverflowText text={row.comment} /> },
    ]} />;
    const raw = { id: "sql", label: "原始 SQL", content: <pre className="mysql-sql">{object.ddl}</pre> };
    if (object.kind === "view") return <JuTabs label="视图详情" tabs={[
        { id: "columns", label: "字段", content: columns },
        { id: "context", label: "创建上下文", content: <p>{object.charset ?? "未知"} / {object.collation ?? "未知"}</p> }, raw,
    ]} />;
    let table: ReturnType<typeof parseTable>;
    try { table = parseTable(object.ddl, object.server.sqlMode); }
    catch (error) { return <><SchemaNotice text={String(error)} level="error" />{raw.content}</>; }
    return <JuTabs label="表详情" tabs={[
            { id: "columns", label: "字段", content: columns },
            ...([["primary", "主键"], ["index", "索引"], ["foreign", "外键"], ["check", "检查约束"]] as const).map(([kind, label]) => ({
                id: kind, label, content: <JuList label={label} maxHeight="50vh" rowKey="name"
                    rows={table.parts.filter(part => part.kind === kind)} columns={[
                        { key: "name", title: "名称", width: 130 },
                        { key: "sql", title: "定义", minWidth: 180, render: row => <code><JuOverflowText text={row.sql} /></code> },
                    ]} />,
            })), raw,
    ]} />;
}

type NameDialog = { parent: string[]; name: string; note: string; siblings: Folder[]; item?: Folder | BackupDatabase };
type BackupDialog = { parent: string[]; alias: string; previous?: BackupDatabase; live: LiveChoice; confirmed: boolean };

export function BackupPane({ catalog, profiles, refresh, work }: {
    catalog: BackupCatalog; profiles: MysqlProfile[]; refresh: () => Promise<void>; work: SchemaWork;
}) {
    const [path, setPath] = useState<string[]>([]);
    const [detail, setDetail] = useState<ObjectDefinition>();
    const [nameDialog, setNameDialog] = useState<NameDialog | null>(null);
    const [dialog, setDialog] = useState<BackupDialog | null>(null);
    const environments = catalog.environments;
    const environment = environments.find(item => item.name === path[0]);
    const version = environment?.versions.find(item => item.name === path[1]);
    const database = version?.databases.find(item => item.name === path[2]);
    const object = database?.objects.find(item => objectKey(item) === path[3]);
    const item = database ?? version ?? environment;
    const label = object?.name ?? item?.name;
    const siblings = database ? version!.databases : version ? environment!.versions : environments;
    const select = (next: string[], db?: BackupDatabase) => {
        if (work.busy) return;
        setPath(next);
        setDetail(undefined);
        if (db && next[3]) void work.run("读取备份对象", async ({ signal }) => {
            const snapshot = await backupSnapshot(db, [next[3]], signal);
            setDetail(snapshot.objects[0]);
        });
    };
    const edit = () => {
        if (!nameDialog) return;
        void work.run("保存目录信息", async ({ committing }) => {
            const { parent, siblings, item, note } = nameDialog;
            const name = checkedName(nameDialog.name, siblings, item);
            committing();
            if (item) await editFolder(item, name, note);
            else await createFolder([...parent, name], note);
            setPath([...parent, name]);
            setNameDialog(null);
            await refresh();
        });
    };
    const openBackup = (previous?: BackupDatabase) => {
        if (!version) return;
        setDialog({ parent: version.path, alias: previous?.name ?? "", previous, live: emptyLive(), confirmed: false });
    };
    const chosen = dialog?.live.objects?.filter(item => dialog.live.selected === "all" || dialog.live.selected.includes(objectKey(item))) ?? [];
    const tableCount = chosen.filter(item => item.kind === "table").length;
    const profile = profiles.find(item => item.config.id === dialog?.live.profile);
    const runBackup = () => {
        if (!dialog || !profile || !chosen.length) return;
        void work.run("采集数据库结构", async task => {
            const alias = dialog.previous?.name ?? checkedName(dialog.alias, version?.databases ?? []);
            const snapshot = await capture(profile, dialog.live.schema, chosen.map(objectKey), task.signal,
                (done, total) => task.progress(`采集与复核 ${done} / ${total}`), true);
            const path = [...dialog.parent, alias];
            task.committing();
            await saveBackup(path, snapshot, dialog.previous?.note ?? "", dialog.previous?.revision ?? null);
            setPath(path);
            setDetail(undefined);
            setDialog(null);
            await refresh();
        });
    };
    const exportCurrent = () => {
        if (!database) return;
        void work.run("导出结构定义", async ({ signal }) => {
            const snapshot = await backupSnapshot(database, object ? [objectKey(object)] : "all", signal);
            await files.exportText(filename(object?.name ?? database.name), "sql", object ? snapshot.objects[0].ddl : exportDatabase(snapshot));
        });
    };
    const canDelete = item && !object && (database || (version ? !version.databases.length : !environment?.versions.length));
    return <div className="mysql-backup-layout">
        <nav className="mysql-tree" aria-label="备份目录树">
            <JuToolbar>
                <JuButton size="compact" disabled={work.busy}
                    onClick={() => setNameDialog({ parent: [], name: "", note: "", siblings: environments })}>新增环境</JuButton>
                <JuButton size="compact" variant="outline" disabled={!environment || work.busy}
                    onClick={() => environment && setNameDialog({ parent: environment.path, name: "", note: "", siblings: environment.versions })}>新增版本</JuButton>
            </JuToolbar>
            {!environments.length && <JuEmptyState title="尚无备份环境" action={<SchemaNotice text="先新建环境和版本，再备份数据库结构。" />} />}
            <ul>{environments.map(env => <TreeNode key={env.name} label={env.name} active={matches(path, env.path)}
                icon={<FolderIcon size={15} />} select={() => select(env.path)}>
                {env.versions.map(ver => <TreeNode key={ver.name} label={ver.name} active={matches(path, ver.path)}
                    icon={<FolderIcon size={15} />} select={() => select(ver.path)}>
                    {ver.databases.map(db => <TreeNode key={db.name} label={db.name} active={matches(path, db.path)}
                        icon={<Database size={15} />} select={() => select(db.path)}>
                        {db.objects.map(obj => <TreeNode key={objectKey(obj)} label={`${obj.name} · ${labelKind(obj.kind)}`}
                            icon={obj.kind === "table" ? <Table2 size={15} /> : <Eye size={15} />}
                            active={matches(path, [...db.path, objectKey(obj)])}
                            select={() => select([...db.path, objectKey(obj)], db)} />)}
                    </TreeNode>)}
                </TreeNode>)}
            </TreeNode>)}</ul>
        </nav>
        <section className="mysql-backup-detail">
            <JuToolbar>
                <strong>{label ?? "结构备份"}</strong>
                {version && !database && <JuButton disabled={work.busy} onClick={() => openBackup()}>新建备份</JuButton>}
                {database && !object && <JuButton disabled={work.busy} onClick={() => openBackup(database)}>重新备份</JuButton>}
                {database && <JuButton variant="outline" disabled={work.busy} onClick={exportCurrent}>导出 SQL</JuButton>}
                {item && !object && <JuButton variant="outline" disabled={work.busy} onClick={() => setNameDialog({
                    parent: item.path.slice(0, -1), name: item.name, note: item.note, siblings, item,
                })}>编辑名称和备注</JuButton>}
                {canDelete && <JuConfirmDialog title="删除本地备份目录" description={`确认删除「${item.name}」？此操作不修改源数据库。`}
                    trigger={<JuButton variant="outline" disabled={work.busy}>删除</JuButton>} destructive
                    onConfirm={() => void work.run("删除本地备份目录", async ({ committing }) => {
                        committing();
                        await deleteFolder(item);
                        setPath(item.path.slice(0, -1));
                        await refresh();
                    })} />}
            </JuToolbar>
            {item && <p className="mysql-crumb">{[...item.path, object?.name].filter(Boolean).join(" / ")}</p>}
            {item?.note && !object && <p>{item.note}</p>}
            {database && !object && <>
                <JuBadge>{database.complete ? "完整可见范围" : "部分备份"}</JuBadge>
                <dl className="mysql-meta">
                    {[
                        ["真实库名", database.schema], ["采集连接", database.source], ["服务器版本", database.server.version],
                        ["采集时间", new Date(database.completedAt).toLocaleString()], ["备份对象", String(database.objects.length)],
                        ["默认字符集", database.charset], ["默认排序规则", database.collation ?? "默认"],
                    ].map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}
                </dl>
                <details><summary>数据库原始 SQL</summary><pre className="mysql-sql">{database.databaseDdl}</pre></details>
            </>}
            {object && detail && <ObjectDetail object={detail} />}
            {!item && <JuEmptyState title="选择一个目录或备份对象查看详情" />}
            {version && !database && !version.databases.length && <JuEmptyState title="此版本还没有库备份" />}
        </section>
        <JuDialog open={Boolean(nameDialog)} title={nameDialog?.item ? "编辑目录" : "新增目录"}
            titleAccessory={work.error && <SchemaNotice text={work.error} level="error" />}
            onOpenChange={open => { if (!open && !work.busy) setNameDialog(null); }}
            footer={<><JuButton variant="outline" disabled={work.busy} onClick={() => setNameDialog(null)}>取消</JuButton>
                <JuButton disabled={work.busy} onClick={edit}>保存</JuButton></>}>
            {nameDialog && <div className="mysql-form">
                <JuInput label="名称" value={nameDialog.name} maxLength={100} onChange={event => setNameDialog({ ...nameDialog, name: event.target.value })} />
                <JuInput label="备注" value={nameDialog.note} onChange={event => setNameDialog({ ...nameDialog, note: event.target.value })} />
            </div>}
        </JuDialog>
        <JuDialog title={dialog?.previous ? "重新备份" : "新建备份"} open={Boolean(dialog)} className="mysql-dialog"
            titleAccessory={work.error ? <SchemaNotice text={work.error} level="error" />
                : work.busy ? <SchemaNotice text={work.status} /> : undefined}
            onOpenChange={open => { if (!open && !work.busy) setDialog(null); }}
            footer={<><JuButton variant="outline" disabled={work.committing} onClick={() => { if (work.busy) work.cancel(); else setDialog(null); }}>取消</JuButton>
                <JuButton disabled={work.busy || !profile || !chosen.length || !dialog?.alias || Boolean(dialog.previous && !dialog.confirmed)}
                    onClick={runBackup}>开始备份</JuButton></>}>
            {dialog && <div className="mysql-form">
                <p>{dialog.parent.join(" / ")}</p>
                <LivePicker profiles={profiles} choice={dialog.live} work={work}
                    onChange={live => setDialog({ ...dialog, live, confirmed: false })} />
                <JuInput label="库别名" value={dialog.alias} maxLength={100} disabled={work.busy || Boolean(dialog.previous)}
                    onChange={event => setDialog({ ...dialog, alias: event.target.value })} />
                {dialog.live.schema && <p>真实库：{dialog.live.schema} · 表 {tableCount} 个 · 视图 {chosen.length - tableCount} 个</p>}
                {dialog.previous && <JuCheckbox label={`确认整库替换「${dialog.previous.name}」中的 ${dialog.previous.objects.length} 个旧对象`}
                    disabled={work.busy} checked={dialog.confirmed} onCheckedChange={confirmed => setDialog({ ...dialog, confirmed })} />}
            </div>}
        </JuDialog>
    </div>;
}
