import mysql from "./mysql.module.css";
import { useEffect, useState } from "react";
import { Database, Download, Eye, Folder as FolderIcon, FolderOpen, Pencil, Table2, Tag, Trash2 } from "lucide-react";
import {
    JuAccordion, JuBadge, JuActionIcon, JuButton, JuConfirmDialog, JuContextMenu, JuDescriptions, JuDialog, JuEmptyState,
    JuIconButton, JuInput, JuList, JuOverflowText, JuScrollArea, JuSplitter, JuTabs, JuTree,
    type JuMenuAction, type JuTreeNode,
} from "../../components/ju";
import type { MysqlProfile } from "./profiles";
import { toolClient } from "../../sdk/ui";
import {
    backupSnapshot, checkedName, createFolder, deleteFolder, editFolder, revealBackup,
    type BackupCatalog, type BackupDatabase, type BackupVersion, type Folder,
} from "./backups";
import { BackupWizard } from "./BackupWizard";
import { ident, viewDefinition } from "./ddl";
import { labelKind, objectKey, type IndexDefinition, type ObjectDefinition, type Snapshot } from "./model";
import { useClipboardCopy } from "./useClipboardCopy";
import manifest from "./manifest.json";
import { MysqlNotice } from "./MysqlNotice";
import type { MysqlWork } from "./work";

const files = toolClient(manifest.id);
const filename = (name: string) => `${manifest.id}-${name.replace(/[<>:"/\\|?*\p{Cc}]/gu, "_").slice(0, 100) || "structure"}.sql`;
const statement = (sql: string) => sql.trimEnd().replace(/;$/, "") + ";";

function exportDatabase(snapshot: Snapshot) {
    const count = `表 ${snapshot.objects.filter(item => item.kind === "table").length}，视图 ${snapshot.objects.filter(item => item.kind === "view").length}`;
    return [`-- ${snapshot.complete ? "完整可见范围" : "部分备份"}：${count}\n-- 默认字符集：${snapshot.charset}；默认排序规则：${snapshot.collation}`, statement(snapshot.databaseDdl),
        `USE ${ident(snapshot.schema)};`, ...snapshot.objects.map(item => statement(item.ddl))].join("\n\n") + "\n";
}

function BackupObject({ database, object }: { database: BackupDatabase; object: BackupDatabase["objects"][number] }) {
    const [result, setResult] = useState<{ path: string[]; detail: ObjectDefinition } | { error: string }>();
    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        void backupSnapshot(database, [objectKey(object)], signal).then(snapshot => {
            if (!signal.aborted) setResult({ path: database.path, detail: snapshot.objects[0] });
        }).catch(error => {
            if (!signal.aborted) setResult({ error: String(error) });
        });
        return () => controller.abort();
    }, [database, object]);
    const loaded = result && "detail" in result ? result : undefined;
    const displayed = loaded?.detail ?? object;
    return <>
        <header>
            <div className={mysql.crumb}>{(loaded?.path ?? database.path).join("  /  ")}</div>
            <h2>{displayed.kind === "table" ? <Table2 /> : <Eye />}
                <span title={displayed.name}>{displayed.name}</span>
            </h2>
        </header>
        {loaded ? <ObjectDetail object={loaded.detail} />
            : result && "error" in result ? <MysqlNotice level="error" text={result.error} /> : null}
    </>;
}

function IndexList({ indexes, primary, maxHeight }: { indexes?: IndexDefinition[]; primary: boolean; maxHeight?: string }) {
    const label = primary ? "主键" : "索引";
    return <JuList label={label} maxHeight={maxHeight} rowKey="name"
        emptyMessage={indexes ? `暂无${label}` : "此备份未采集索引属性，请重新备份。"}
        rows={indexes?.filter(index => (index.name === "PRIMARY") === primary) ?? []} columns={[
            { key: "name", title: "名称", minWidth: 140, render: row => <JuOverflowText text={row.name} /> },
            { key: "type", title: "索引类型", width: 110 },
            { key: "unique", title: "唯一", width: 70, render: row => row.unique ? "是" : "否" },
            { key: "parts", title: "组成列", minWidth: 180, render: row => <JuOverflowText text={row.parts.map(part =>
                `${part.column ?? part.expression}${part.prefix == null ? "" : `(${part.prefix})`}`).join(", ")} /> },
            { key: "order", title: "排序规则", minWidth: 120, render: row => <JuOverflowText text={row.parts.map(part => part.order ?? "—").join(", ")} /> },
            { key: "visible", title: "可见", width: 70, render: row => row.visible ? "是" : "否" },
            { key: "comment", title: "注释", minWidth: 130, render: row => <JuOverflowText text={row.comment || "—"} /> },
        ]} />;
}

export function ObjectDetail({ object, stacked = false }: { object: ObjectDefinition; stacked?: boolean }) {
    const [closed, setClosed] = useState<string[]>([]);
    const view = object.kind === "view";
    const maxHeight = stacked ? undefined : "50vh";
    const columns = <JuList label="字段" maxHeight={maxHeight} rowKey="name" rows={object.columns ?? []} columns={[
        { key: "name", title: "名称", minWidth: 150, render: row => <JuOverflowText text={row.name} /> },
        { key: "type", title: "类型", minWidth: 125, render: row => <JuOverflowText text={row.type} /> },
        { key: "nullable", title: "允许空值", width: 90, render: row => row.nullable ? "是" : "否" },
        { key: "defaultValue", title: "默认值", minWidth: 110, render: row => <JuOverflowText text={row.defaultValue ?? "—"} /> },
        { key: "charset", title: "字符集", minWidth: 105, render: row => row.charset === null ? "不适用" : row.charset ?? "未采集" },
        { key: "collation", title: "排序规则", minWidth: 175, render: row => <JuOverflowText text={row.collation === null ? "不适用" : row.collation ?? "未采集"} /> },
        { key: "extra", title: "附加属性", minWidth: 120, render: row => <JuOverflowText text={[row.extra, row.generationExpression].filter(Boolean).join(" ") || "—"} /> },
        { key: "comment", title: "注释", minWidth: 130, render: row => <JuOverflowText text={row.comment || "—"} /> },
    ]} />;
    const raw = { id: "sql", label: "原始 SQL", content: <JuScrollArea className={mysql.sql}><pre>{object.ddl}</pre></JuScrollArea> };
    const overview = { id: "overview", label: "基本信息", content: <JuDescriptions title="对象信息" items={[
        { label: "对象类型", value: labelKind(object.kind) }, { label: "字段数量", value: object.columns?.length },
        { label: "MySQL 版本", value: object.server.version }, { label: "采集时间", value: new Date(object.capturedAt).toLocaleString() },
        { label: view ? "创建字符集" : "字符集", value: object.charset ?? "未采集" },
        { label: view ? "创建排序规则" : "排序规则", value: object.collation ?? "未采集" },
        ...(!view ? [{ label: "存储引擎", value: object.engine }, { label: "行格式", value: object.rowFormat }] : []),
        { label: "注释", value: view && object.comment === "VIEW" ? "—" : object.comment ?? "未采集", wide: true },
    ]} /> };
    const tabs = [overview, { id: "columns", label: "字段", content: columns }];
    if (stacked && view) {
        let definition;
        try {
            definition = viewDefinition(object.ddl, object.server.sqlMode);
        } catch {
            definition = null;
        }
        tabs.push({ id: "query", label: "视图定义", content: definition ? <>
            <JuDescriptions title="定义属性" items={Object.entries(definition.fields).map(([label, value]) => ({ label, value }))} />
            <JuScrollArea className={mysql.sql}><pre>{definition.query}</pre></JuScrollArea>
        </> : <p>无法解析视图定义。</p> });
    }
    if (!view) tabs.push(
        { id: "primary", label: "主键", content: <IndexList indexes={object.indexes} primary maxHeight={maxHeight} /> },
        { id: "index", label: "索引", content: <IndexList indexes={object.indexes} primary={false} maxHeight={maxHeight} /> },
    );
    if (!view && !stacked) tabs.push(
        { id: "foreign", label: "外键", content: <JuList label="外键" rowKey="name" maxHeight={maxHeight}
            rows={object.foreignKeys ?? []} emptyMessage={object.foreignKeys ? "暂无外键" : "此备份未采集外键属性，请重新备份。"} columns={[
                { key: "name", title: "名称", minWidth: 120, render: row => <JuOverflowText text={row.name} /> },
                { key: "columns", title: "组成列", minWidth: 120, render: row => <JuOverflowText text={row.columns.join(", ")} /> },
                { key: "target", title: "引用表", minWidth: 150, render: row => <JuOverflowText text={`${row.referencedSchema}.${row.referencedTable}`} /> },
                { key: "referencedColumns", title: "引用列", minWidth: 120, render: row => <JuOverflowText text={row.referencedColumns.join(", ")} /> },
                { key: "onUpdate", title: "更新规则", minWidth: 110 }, { key: "onDelete", title: "删除规则", minWidth: 110 },
            ]} /> },
        { id: "check", label: "检查约束", content: <JuList label="检查约束" rowKey="name" maxHeight={maxHeight}
            rows={object.checks ?? []} emptyMessage={object.checks ? "暂无检查约束" : "此备份未采集检查约束，请重新备份。"} columns={[
                { key: "name", title: "名称", minWidth: 130, render: row => <JuOverflowText text={row.name} /> },
                { key: "clause", title: "表达式", minWidth: 240, render: row => <JuOverflowText text={row.clause} /> },
                { key: "enforced", title: "启用", width: 80, render: row => row.enforced ? "是" : "否" },
        ]} /> },
    );
    if (stacked) return tabs.map(tab => <JuAccordion key={tab.id} heading={tab.label} open={!closed.includes(tab.id)}
        onOpenChange={open => setClosed(open ? closed.filter(id => id !== tab.id) : [...closed, tab.id])}>{tab.content}</JuAccordion>);
    return <JuTabs label={view ? "视图详情" : "表详情"} tabs={[...tabs, raw]} />;
}

type NameDialog = { parent: string[]; name: string; note: string; siblings: Folder[]; item?: Folder | BackupDatabase };
type BackupDialog = { version: BackupVersion; previous?: BackupDatabase };

export function BackupPane({ catalog, profiles, refresh, work }: {
    catalog: BackupCatalog; profiles: MysqlProfile[]; refresh: () => Promise<void>; work: MysqlWork;
}) {
    const [path, setPath] = useState<string[]>(() => catalog.environments[0]?.path ?? []);
    const [deleting, setDeleting] = useState<Folder | BackupDatabase>();
    const [nameDialog, setNameDialog] = useState<NameDialog | null>(null);
    const [dialog, setDialog] = useState<BackupDialog | null>(null);
    const environments = catalog.environments;
    const environment = environments.find(item => item.name === path[0]);
    const version = environment?.versions.find(item => item.name === path[1]);
    const database = version?.databases.find(item => item.name === path[2]);
    const object = database?.objects.find(item => objectKey(item) === path[3]);
    const item = database ?? version ?? environment;
    const edit = () => {
        if (!nameDialog) return;
        void work.run("保存目录信息", async ({ committing }) => {
            const { parent, siblings, item, note } = nameDialog;
            const name = checkedName(nameDialog.name, siblings, item);
            committing();
            if (item) await editFolder(item, name, note);
            else await createFolder([...parent, name], note);
            await refresh();
            setPath([...parent, name]);
            setNameDialog(null);
        });
    };
    const openBackup = (version: BackupVersion, previous?: BackupDatabase) => {
        work.setError("");
        setDialog({ version, previous });
    };
    const { copyText, copyFeedback } = useClipboardCopy();
    const sqlActions = (database: BackupDatabase, object?: BackupDatabase["objects"][number]): JuMenuAction[] => {
        const key = JSON.stringify(object ? [...database.path, objectKey(object)] : database.path);
        const feedback = copyFeedback?.key === key ? copyFeedback : undefined;
        const icon = !feedback ? <JuActionIcon name="copy" /> : feedback.success
            ? <JuActionIcon name="success" className={mysql.copySuccess} /> : <JuActionIcon name="close" className={mysql.copyFailure} />;
        const readSql = async (signal: AbortSignal) => {
            const snapshot = await backupSnapshot(database, object ? [objectKey(object)] : "all", signal);
            return object ? snapshot.objects[0].ddl : exportDatabase(snapshot);
        };
        return [
            { label: "复制 SQL", icon, onClick: () => void copyText(readSql, key) },
            { label: "导出 SQL", icon: <Download />, onClick: () => void work.run("导出结构定义", async ({ signal }) => {
                await files.exportText(filename(object?.name ?? database.name), "sql", await readSql(signal));
            }) },
        ];
    };
    const openName = (parent: string[], siblings: Folder[], item?: Folder | BackupDatabase) => {
        work.setError("");
        setNameDialog({ parent, siblings, item, name: item?.name ?? "", note: item?.note ?? "" });
    };
    const addEnvironment = () => openName([], environments);
    const reveal = (path: string[], file?: string): JuMenuAction => ({
        label: "在资源管理器中打开", icon: <FolderOpen />, separator: true,
        onClick: () => void revealBackup(path, file).catch(error => work.setError(String(error))),
    });
    const folderActions = (folder: Folder | BackupDatabase, siblings: Folder[], empty: boolean): JuMenuAction[] => [
        { label: "编辑", icon: <Pencil />, onClick: () => openName(folder.path.slice(0, -1), siblings, folder) },
        reveal(folder.path),
        { label: "删除", icon: <Trash2 />, danger: true, separator: true, disabled: !empty, onClick: () => setDeleting(folder) },
    ];
    const node = (path: string[], label: string) => ({ id: JSON.stringify(path), label, onSelect: () => setPath(path) });
    const nodes: JuTreeNode[] = environments.map(env => ({
        ...node(env.path, env.name), icon: <FolderIcon />, expandedIcon: <FolderOpen />,
        actions: [
            { label: "新增版本", icon: <JuActionIcon name="add" />, onClick: () => openName(env.path, env.versions) },
            ...folderActions(env, environments, !env.versions.length),
        ],
        children: env.versions.map(ver => ({
            ...node(ver.path, ver.name), icon: <Tag />,
            actions: [
                { label: "备份", icon: <JuActionIcon name="backup" />, onClick: () => openBackup(ver) },
                ...folderActions(ver, env.versions, !ver.databases.length),
            ],
            children: ver.databases.map(db => ({
                ...node(db.path, db.name), icon: <Database />,
                actions: [
                    ...sqlActions(db),
                    { label: "重新备份", icon: <JuActionIcon name="backup" />, onClick: () => openBackup(ver, db) },
                    ...folderActions(db, ver.databases, true),
                ],
                children: db.objects.map(obj => ({
                    ...node([...db.path, objectKey(obj)], obj.name), icon: obj.kind === "table" ? <Table2 /> : <Eye />,
                    actions: [...sqlActions(db, obj), reveal(db.path, obj.file)],
                })),
            })),
        })),
    }));
    const selected = JSON.stringify(path);
    const tree = <JuContextMenu disabled={work.busy} actions={[
        { label: "新增环境", icon: <JuActionIcon name="add" />, onClick: addEnvironment }, reveal([]),
    ]}>
        <nav className={mysql.tree} aria-label="备份目录树">
            <header><strong>备份环境</strong>
                {!dialog && !nameDialog && work.error && <MysqlNotice text={work.error} level="error" />}
                <JuIconButton label="新增环境" title="新增环境" disabled={work.busy} onClick={addEnvironment}><JuActionIcon name="add" /></JuIconButton>
            </header>
            <JuScrollArea tabIndex={-1}>
                {nodes.length ? <JuTree label="备份环境" nodes={nodes} selected={selected} disabled={work.busy} />
                    : <JuEmptyState title="尚无备份环境" action={<JuButton size="compact" disabled={work.busy} onClick={addEnvironment}>新增环境</JuButton>} />}
            </JuScrollArea>
        </nav>
    </JuContextMenu>;
    const tables = database?.objects.filter(obj => obj.kind === "table").length ?? 0;
    const detail = <JuScrollArea key={object ? "object" : selected} className={mysql.backupDetail} label="备份详情">
        {!item ? <JuEmptyState title={nodes.length ? "选择左侧节点查看详情" : "新建环境和版本后，即可备份数据库结构"} />
            : database && object ? <BackupObject database={database} object={object} /> : <>
            <header>
                {path.length > 1 && <div className={mysql.crumb}>{path.slice(0, -1).join("  /  ")}</div>}
                <h2>{database ? <Database /> : version ? <Tag /> : <FolderOpen />}
                    <span title={item.name}>{item.name}</span>
                    {database && <JuBadge>{database.complete ? "完整可见范围" : "部分备份"}</JuBadge>}
                </h2>
            </header>
            {environment && !version && <>
                <JuDescriptions title="环境信息" items={[
                    { label: "版本数量", value: environment.versions.length },
                    { label: "数据库数量", value: environment.versions.reduce((sum, ver) => sum + ver.databases.length, 0) },
                    { label: "备注", value: environment.note, wide: true },
                ]} />
                <JuList label="版本列表" rows={environment.versions} rowKey="name" emptyMessage="此环境还没有版本"
                    onRowClick={ver => setPath(ver.path)} columns={[
                        { key: "name", title: "版本", minWidth: 120 },
                        { key: "count", title: "数据库数量", width: 110, render: ver => ver.databases.length },
                        { key: "note", title: "备注", render: ver => ver.note || "—" },
                    ]} />
            </>}
            {version && !database && <>
                <JuDescriptions title="版本信息" items={[
                    { label: "所属环境", value: path[0] }, { label: "数据库数量", value: version.databases.length },
                    { label: "备注", value: version.note, wide: true },
                ]} />
                <JuList label="数据库列表" rows={version.databases} rowKey="name" emptyMessage="此版本还没有库备份"
                    onRowClick={db => setPath(db.path)} columns={[
                        { key: "name", title: "库别名", minWidth: 110 }, { key: "schema", title: "真实库名", minWidth: 120 },
                        { key: "completedAt", title: "采集时间", minWidth: 170, render: db => new Date(db.completedAt).toLocaleString() },
                        { key: "complete", title: "备份范围", minWidth: 116, render: db => db.complete ? "完整可见范围" : "部分备份" },
                    ]} />
            </>}
            {database && <>
                <JuDescriptions title="基本信息" items={[
                    { label: "真实库名", value: database.schema }, { label: "默认字符集", value: database.charset },
                    { label: "排序规则", value: database.collation }, { label: "备注", value: database.note },
                ]} />
                <JuDescriptions title="备份信息" items={[
                    { label: "采集连接", value: database.source }, { label: "MySQL 版本", value: database.server.version },
                    { label: "采集时间", value: new Date(database.completedAt).toLocaleString() },
                    { label: "备份对象", value: `${tables} 张表 · ${database.objects.length - tables} 个视图` },
                ]} />
                <section><h3>数据库原始 SQL</h3><JuScrollArea className={mysql.sql}><pre>{database.databaseDdl}</pre></JuScrollArea></section>
            </>}
        </>}
    </JuScrollArea>;
    return <div className={mysql.backupLayout}>
        <JuSplitter label="备份环境宽度" first={tree} second={detail} />
        {deleting && <JuConfirmDialog open title="删除本地备份目录" confirmLabel="删除" destructive
            description={`确认删除「${deleting.path.join(" / ")}」？此操作不修改源数据库。`}
            onOpenChange={open => { if (!open) setDeleting(undefined); }}
            onConfirm={() => void work.run("删除本地备份目录", async ({ committing }) => {
                committing();
                await deleteFolder(deleting);
                if (deleting.path.every((part, i) => path[i] === part)) setPath(deleting.path.slice(0, -1));
                await refresh();
            })} />}
        <JuDialog open={Boolean(nameDialog)} title={`${nameDialog?.item ? "编辑" : "新增"}${["环境", "版本", "数据库"][nameDialog?.parent.length ?? 0]}`}
            titleAccessory={work.error && <MysqlNotice text={work.error} level="error" />}
            onOpenChange={open => { if (!open && !work.busy) setNameDialog(null); }}
            footer={<><JuButton variant="outline" disabled={work.busy} onClick={() => setNameDialog(null)}>取消</JuButton>
                <JuButton disabled={work.busy} onClick={edit}>保存</JuButton></>}>
            {nameDialog && <div className={mysql.form}>
                <JuInput label="名称" value={nameDialog.name} maxLength={100} onChange={event => setNameDialog({ ...nameDialog, name: event.target.value })} />
                <JuInput label="备注" value={nameDialog.note} onChange={event => setNameDialog({ ...nameDialog, note: event.target.value })} />
            </div>}
        </JuDialog>
        {dialog && <BackupWizard {...dialog} profiles={profiles} work={work} refresh={refresh}
            onClose={path => { if (path) setPath(path); setDialog(null); }} />}
    </div>;
}
