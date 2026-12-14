import { useEffect, useRef, useState, type FormEvent } from "react";
import {
    filterListRows, focusFirstInvalidField, JuButton, JuConfirmDialog, JuDialog, JuInput, JuList, JuListPanel,
    JuListRowActions, JuListToolbar, JuSelect,
    type JuListColumn, type JuListTone, type ValidationMessage,
} from "../../components/ju";
import type { MysqlProfile } from "../../sdk/mysql";
import type { MysqlConnectionConfig } from "../../sdk/ui";
import { testConnection } from "./capture";
import { SchemaNotice } from "./SchemaNotice";
import type { SchemaWork } from "./work";

interface Editor {
    name: string;
    config: MysqlConnectionConfig;
    original: MysqlProfile | null;
    password: string;
    show: boolean;
}
type FieldErrors = Partial<Record<"name" | "host" | "port" | "user", string>>;
interface ConnectionCheck {
    revision: string;
    label: string;
    tone: JuListTone;
    at?: string;
}
const transports = [
    { value: "verifyIdentity", label: "TLS：校验证书及主机身份" },
    { value: "required", label: "TLS：要求加密" },
    { value: "localOnly", label: "仅本地环回：不加密" },
];
const transportHelp: Record<MysqlConnectionConfig["transport"], string> = {
    verifyIdentity: "加密，并要求证书受信且匹配所填主机。自签名证书未获信任时，连接会失败。",
    required: "始终加密，但不校验证书或主机身份。可用于本机 MySQL 的自签名证书。",
    localOnly: "不加密，只允许使用 127.0.0.1、::1 等环回 IP。",
};

function properties({ config, name }: MysqlProfile, secret?: string) {
    return [
        ["连接名称", name], ["主机", config.host], ["端口", String(config.port)], ["用户名", config.user],
        ...(secret === undefined ? [] : [["密码", secret]]), ["默认数据库", config.database ?? ""],
        ["传输", transports.find(item => item.value === config.transport)?.label ?? config.transport],
    ];
}

function formValues(editor: Editor) {
    return {
        ...editor.config, host: editor.config.host.trim(), user: editor.config.user.trim(),
        database: editor.config.database?.trim() || undefined,
    };
}

export function ConnectionsPane({ profiles, onChange, canSave, work }: {
    profiles: MysqlProfile[]; onChange: (profiles: MysqlProfile[]) => Promise<void>; canSave: boolean; work: SchemaWork;
}) {
    const [search, setSearch] = useState("");
    const [selected, setSelected] = useState<string | null>(null);
    const [editing, setEditing] = useState<Editor | null>(null);
    const [detail, setDetail] = useState<MysqlProfile | null>(null);
    const [confirmation, setConfirmation] = useState<{ kind: "copy" | "delete"; profile: MysqlProfile } | null>(null);
    const [secret, setSecret] = useState<string>();
    const [checked, setChecked] = useState<Record<string, ConnectionCheck>>({});
    const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
    const [feedback, setFeedback] = useState<ValidationMessage>();
    const form = useRef<HTMLFormElement>(null);
    useEffect(() => {
        const mask = () => setSecret(undefined);
        window.addEventListener("blur", mask);
        return () => window.removeEventListener("blur", mask);
    }, []);

    const clearFeedback = () => {
        setFieldErrors({});
        setFeedback(undefined);
        work.setError("");
    };
    const startEdit = (profile: MysqlProfile | null) => {
        clearFeedback();
        setEditing({
            original: profile, name: profile?.name ?? "", password: profile?.password ?? "", show: false,
            config: profile?.config ?? {
                id: crypto.randomUUID(), host: "", port: 3306, user: "", transport: "verifyIdentity",
                intervalMs: 30_000, timeoutMs: 5_000, consecutiveFailures: 2,
            },
        });
    };
    const edit = (values: Partial<Editor>) => {
        clearFeedback();
        setEditing(editor => editor && ({ ...editor, ...values }));
    };
    const editConfig = (values: Partial<MysqlConnectionConfig>) => {
        if (editing) edit({ config: { ...editing.config, ...values } });
    };
    const currentCheck = (profile: MysqlProfile) => checked[profile.config.id]?.revision === profile.revision
        ? checked[profile.config.id] : undefined;
    const status = (profile: MysqlProfile) => currentCheck(profile)?.label ?? "未测试";
    const openDetail = (profile: MysqlProfile) => { setSecret(undefined); setDetail(profile); };
    const validate = (editor: Editor) => {
        const config = formValues(editor);
        const errors: FieldErrors = {};
        const name = editor.name.trim();
        if (!name) errors.name = "请输入连接名称。";
        else if (profiles.some(item => item.config.id !== config.id && item.name.toLowerCase() === name.toLowerCase())) {
            errors.name = "连接名称已存在。";
        }
        if (!config.host || /\s/.test(config.host)) errors.host = "请输入有效的主机地址。";
        if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) errors.port = "端口必须是 1 至 65535 的整数。";
        if (!config.user) errors.user = "请输入用户名。";
        setFieldErrors(errors);
        setFeedback(undefined);
        work.setError("");
        if (!Object.keys(errors).length) return true;
        requestAnimationFrame(() => { if (form.current) focusFirstInvalidField(form.current); });
        return false;
    };
    const copy = (profile: MysqlProfile, include: boolean) => {
        void work.run("复制连接信息", async ({ signal }) => {
            signal.throwIfAborted();
            await navigator.clipboard.writeText([...properties(profile, include ? profile.password : undefined), ["状态", status(profile)]]
                .map(([label, value]) => `${label}：${value}`).join("\n"));
        });
    };
    const test = (profile: MysqlProfile) => {
        void work.run("测试已保存连接", async ({ signal }) => {
            const { config, revision } = profile;
            const update = (label: string, tone: JuListTone, at?: string) =>
                setChecked(value => ({ ...value, [config.id]: { revision, label, tone, at } }));
            update("测试中", "neutral");
            try {
                const version = await testConnection(profile, signal);
                signal.throwIfAborted();
                update(`连接成功 · ${version}`, "success", new Date().toLocaleString());
            } catch (error) {
                if (signal.aborted) update("未测试", "neutral");
                else update("连接失败", "danger", new Date().toLocaleString());
                throw error;
            }
        });
    };
    const testEditor = () => {
        if (!editing || !validate(editing)) return;
        void work.run("测试连接参数", async ({ signal }) => {
            try {
                const version = await testConnection({ config: formValues(editing), password: editing.password }, signal);
                signal.throwIfAborted();
                setFeedback({ level: "success", text: `连接成功 · ${version}` });
            } catch (error) {
                if (!signal.aborted) setFeedback({ level: "error", text: error instanceof Error ? error.message : String(error) });
                throw error;
            }
        });
    };
    const save = (event: FormEvent) => {
        event.preventDefault();
        if (!editing || !canSave || !validate(editing)) return;
        void work.run("保存连接", async ({ committing }) => {
            committing();
            const result = { config: formValues(editing), name: editing.name.trim(), password: editing.password,
                revision: crypto.randomUUID() };
            const id = result.config.id;
            const onlyName = editing.original && editing.password === editing.original.password
                && JSON.stringify(result.config) === JSON.stringify(editing.original.config);
            await onChange([...profiles.filter(profile => profile.config.id !== id), result].sort((a, b) => a.name.localeCompare(b.name)));
            if (onlyName && checked[id]) setChecked(value => ({ ...value, [id]: { ...value[id], revision: result.revision } }));
            setEditing(null);
        });
    };
    const confirm = () => {
        if (!confirmation) return;
        const { kind, profile } = confirmation;
        if (kind === "copy") copy(profile, true);
        else void work.run("删除连接", async ({ committing }) => {
            committing();
            await onChange(profiles.filter(item => item.config.id !== profile.config.id));
        });
    };

    const columns: JuListColumn<MysqlProfile>[] = [
        { key: "name", title: "连接名称", minWidth: 158, field: "name" },
        { key: "host", title: "主机", minWidth: 150, render: profile => profile.config.host },
        { key: "port", title: "端口", width: 75, align: "center", render: profile => profile.config.port },
        { key: "user", title: "用户名", minWidth: 100, render: profile => profile.config.user },
        { key: "database", title: "默认数据库", minWidth: 126, render: profile => profile.config.database ?? "—" },
        { key: "status", title: "状态", minWidth: 150, render: profile => <span
            className="mysql-connection-status" data-tone={currentCheck(profile)?.tone} title={status(profile)}>{status(profile)}</span> },
        { key: "actions", title: "操作", width: 146, fixed: "right", render: profile =>
            <JuListRowActions moreLabel={`更多操作：${profile.name}`} actions={[
                { key: "test", label: "测试", disabled: work.busy, onClick: () => test(profile) },
                { key: "edit", label: "编辑", disabled: work.busy, onClick: () => startEdit(profile) },
                { key: "details", label: "详情", disabled: work.busy, onClick: () => openDetail(profile) },
                { key: "copy", label: "复制（含密码）", tone: "warning", disabled: work.busy, onClick: () => setConfirmation({ kind: "copy", profile }) },
                { key: "delete", label: "删除", tone: "danger", disabled: work.busy || !canSave,
                    onClick: () => setConfirmation({ kind: "delete", profile }) },
            ]} /> },
    ];
    const notice = feedback ?? (work.error ? { level: "error" as const, text: work.error } : undefined);
    const visibleProfiles = filterListRows(profiles, search, ["name", profile => profile.config.host]);
    const searchLabel = "搜索连接名称或主机";

    return <>
        <JuListPanel>
            <JuListToolbar
                actions={[{ key: "add", label: "新增连接", variant: "primary", disabled: work.busy || !canSave,
                    onClick: () => startEdit(null) }]}
                filters={<JuInput label={searchLabel} labelHidden type="search" placeholder={searchLabel}
                    value={search} onChange={event => setSearch(event.currentTarget.value)} />} />
            <JuList label="数据库连接" appearance="status" columns={columns} rows={visibleProfiles}
                emptyMessage={profiles.length ? "暂无匹配记录" : "暂无数据"}
                rowKey={profile => profile.config.id} selectedKey={selected} rowTone={profile => currentCheck(profile)?.tone ?? "neutral"}
                onRowClick={profile => setSelected(profile.config.id)} onRowDoubleClick={openDetail} />
        </JuListPanel>
        {confirmation && <JuConfirmDialog open onOpenChange={open => { if (!open) setConfirmation(null); }}
            title={confirmation.kind === "copy" ? "复制全部连接属性" : "删除连接"}
            description={confirmation.kind === "copy" ? "剪贴板将包含明文密码；系统剪贴板历史或同步可能保留它。"
                : `从连接文档删除「${confirmation.profile.name}」；已备份结构会保留。`}
            destructive={confirmation.kind === "delete"} onConfirm={confirm} />}
        <JuDialog title={editing?.original ? "编辑连接" : "新增连接"} open={Boolean(editing)} onOpenChange={open => {
            if (!open && !work.busy) setEditing(null);
        }} titleAccessory={notice && <SchemaNotice {...notice} />} className="mysql-dialog mysql-connection-dialog" footer={<>
            <JuButton variant="outline" disabled={work.committing} onClick={() => { if (work.busy) work.cancel(); else setEditing(null); }}>取消</JuButton>
            <JuButton variant="outline" disabled={work.busy} onClick={testEditor}>测试</JuButton>
            <JuButton type="submit" form="mysql-connection-editor" loading={work.busy} disabled={!canSave}>保存</JuButton>
        </>}>
            {editing && <form ref={form} id="mysql-connection-editor" onSubmit={save} noValidate><fieldset className="mysql-form" disabled={work.busy}>
                <JuInput label="连接名称" required maxLength={100} value={editing.name} error={fieldErrors.name} onChange={event => edit({ name: event.target.value })} />
                <JuInput label="主机" required value={editing.config.host} error={fieldErrors.host} onChange={event => editConfig({ host: event.target.value })} />
                <JuInput label="端口" required type="number" min={1} max={65535} value={editing.config.port || ""}
                    error={fieldErrors.port} onChange={event => editConfig({ port: Number(event.target.value) })} />
                <JuInput label="用户名" required value={editing.config.user} error={fieldErrors.user} onChange={event => editConfig({ user: event.target.value })} />
                <div className="mysql-actions mysql-password">
                    <JuInput label="密码" type={editing.show ? "text" : "password"} value={editing.password}
                        autoComplete="new-password" onChange={event => edit({ password: event.target.value })} />
                    <JuButton variant="outline" onClick={() => setEditing({ ...editing, show: !editing.show })}>{editing.show ? "隐藏" : "显示"}</JuButton>
                </div>
                <JuInput label="默认数据库" value={editing.config.database ?? ""} onChange={event => editConfig({ database: event.target.value })} />
                <JuSelect label="传输" value={editing.config.transport} options={transports} description={transportHelp[editing.config.transport]}
                    onValueChange={value => editConfig({ transport: value as MysqlConnectionConfig["transport"] })} />
            </fieldset></form>}
        </JuDialog>
        <JuDialog title="连接详情" open={Boolean(detail)} onOpenChange={open => {
            if (!open) { setSecret(undefined); setDetail(null); }
        }} footer={<>
            {detail && <JuButton variant="outline" disabled={work.busy} onClick={() => copy(detail, false)}>复制（不含密码）</JuButton>}
            <JuButton onClick={() => { setSecret(undefined); setDetail(null); }}>关闭</JuButton>
        </>}>
            {detail && <>
                <dl className="mysql-meta">
                    {properties(detail).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || "—"}</dd></div>)}
                    <div><dt>状态</dt><dd>{status(detail)} {currentCheck(detail)?.at}</dd></div>
                </dl>
                <div className="mysql-actions mysql-password">
                    <JuInput label="密码" type={secret === undefined ? "password" : "text"} readOnly value={secret ?? (detail.password ? "••••••••" : "")} />
                    <JuButton variant="outline" disabled={work.busy} onClick={() => setSecret(secret === undefined ? detail.password : undefined)}>
                        {secret === undefined ? "显示" : "隐藏"}
                    </JuButton>
                </div>
            </>}
        </JuDialog>
    </>;
}
