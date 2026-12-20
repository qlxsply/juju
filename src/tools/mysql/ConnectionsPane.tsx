import { clsx } from "clsx";
import mysql from "./mysql.module.css";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Eye, EyeOff, X } from "lucide-react";
import {
    filterListRows, focusFirstInvalidField, JuButton, JuCheckbox, JuConfirmDialog, JuDialog, JuIconButton, JuInput, JuList, JuListPanel,
    JuListRowActions, JuListToolbar, JuSelect, JuMessageIcon, JuRevealText, JuToast,
    type JuListColumn, type JuListTone, type ValidationMessage,
} from "../../components/ju";
import type { MysqlCertificates, MysqlProfile } from "./profiles";
import { toolCloseCoordinator } from "../../sdk/windows/tool-close";
import { registerOperation } from "../../sdk/operation";
import { allowsClientCert, verifiesCa } from "./connections";
import type { MysqlConnectionConfig } from "../../sdk/database/mysql";
import { testConnection } from "./capture";
import { MysqlNotice } from "./MysqlNotice";
import { useClipboardCopy } from "./useClipboardCopy";
import type { MysqlWork } from "./work";

interface Editor {
    name: string;
    config: MysqlProfile["config"];
    original: MysqlProfile | null;
    password: string;
    show: boolean;
    files: Record<"ca" | "cert" | "key", File | string | null>;
}
type FieldErrors = Partial<Record<"name" | "host" | "port" | "user" | "connectTimeoutSec" | "readTimeoutSec" | keyof Editor["files"], string>>;
interface ConnectionCheck {
    revision: string;
    label: string;
    tone: JuListTone;
    at?: string;
    error?: string;
}

// Keep short connection probes out of the page-wide busy/disabled state.
function useConnectionProbe() {
    const active = useRef<{ target: string; controller: AbortController } | null>(null);
    const [pending, setPending] = useState<string>();
    useEffect(() => {
        const unregister = toolCloseCoordinator.register("mysql-probe", () => {
            active.current?.controller.abort();
            return true;
        });
        return () => {
            unregister();
            active.current?.controller.abort();
        };
    }, []);

    const cancel = () => {
        active.current?.controller.abort();
        active.current = null;
        setPending(undefined);
    };
    const run = async (target: string, action: (signal: AbortSignal) => Promise<void>) => {
        if (active.current?.target === target) return;
        if (active.current) cancel();
        const controller = new AbortController();
        active.current = { target, controller };
        const unregister = registerOperation(cancel, "task");
        controller.signal.addEventListener("abort", unregister, { once: true });
        const timer = setTimeout(() => {
            if (!controller.signal.aborted) setPending(target);
        }, 250);
        try {
            await action(controller.signal);
        } finally {
            clearTimeout(timer);
            unregister();
            if (active.current?.controller === controller) {
                active.current = null;
                setPending(undefined);
            }
        }
    };
    return { run, cancel, pending };
}
const transports = [
    { value: "verifyIdentity", label: "加密并验证服务器身份（推荐）" },
    { value: "verifyCa", label: "加密并验证证书" },
    { value: "required", label: "强制加密" },
    { value: "preferred", label: "优先加密" },
    { value: "disabled", label: "不加密" },
];
const transportHelp: Record<MysqlConnectionConfig["transport"], string> = {
    verifyIdentity: "强制加密，验证服务器证书及主机名。",
    verifyCa: "强制加密，验证服务器证书，但不验证主机名。",
    required: "强制加密，不验证服务器证书。",
    preferred: "优先使用加密连接，服务器不支持加密时使用非加密连接。",
    disabled: "不使用加密连接，数据将以明文传输。",
};

function PasswordToggle({ visible, toggle }: { visible: boolean; toggle: () => void }) {
    const label = visible ? "隐藏密码" : "显示密码";
    const Icon = visible ? EyeOff : Eye;
    return <JuIconButton label={label} title={label} onMouseDown={event => event.preventDefault()} onClick={toggle}>
        <Icon size={17} />
    </JuIconButton>;
}

function PemField({ label, file, error, hint, onChange }: {
    hint?: string;
    label: string; file: File | string | null; error?: string; onChange: (value: File | null) => void;
}) {
    const input = useRef<HTMLInputElement>(null);
    const id = useId();
    return <div className={mysql.pem}>
        <div className="ju-field-heading">
            <label className="ju-field-label" htmlFor={id}>{label}</label>
            <JuMessageIcon fieldId={id} messages={error ? [{ level: "error", text: error }] : hint ? [{ level: "info", text: hint }] : []} />
        </div>
        <div className={mysql.pemPicker}>
            <input hidden type="file" ref={input} accept=".pem,.crt,.cer,.key" onChange={event => {
                const selected = event.target.files?.[0];
                if (selected) onChange(selected);
                event.target.value = "";
            }} />
            <JuButton id={id} type="button" variant="outline" size="compact" aria-label={`选择${label}`} aria-invalid={!!error}
                aria-describedby={error || hint ? `${id}-validation` : undefined}
                onClick={() => input.current?.click()}>选择文件</JuButton>
            <span>{typeof file === "string" ? file : file?.name ?? "未选择文件"}</span>
            {file && <JuIconButton label={`移除${label}`} size="compact" onClick={() => onChange(null)}><X size={15} /></JuIconButton>}
        </div>
    </div>;
}

function properties({ config, name, password }: MysqlProfile): [string, string, boolean?][] {
    return [
        ["连接名称", name], ["主机", config.host], ["端口", String(config.port)], ["用户名", config.user],
        ["密码", password, true], ["默认数据库", config.database ?? ""],
        ["加密模式", transports.find(item => item.value === config.transport)?.label ?? config.transport],
        ["连接超时", `${config.connectTimeoutSec} 秒`], ["读取超时", `${config.readTimeoutSec} 秒`],
        ...(verifiesCa(config.transport) ? [["CA 证书", config.hasCaCert ? "ca.pem" : "系统信任根"] as [string, string]] : []),
        ["客户端证书认证", config.useClientCert ? "client-cert.pem / client-key.pem" : "未启用"],
    ];
}

function formValues(editor: Editor) {
    return {
        ...editor.config, host: editor.config.host.trim(), user: editor.config.user.trim(),
        database: editor.config.database?.trim() || undefined,
        hasCaCert: verifiesCa(editor.config.transport) && !!editor.files.ca,
        useClientCert: allowsClientCert(editor.config.transport) && editor.config.useClientCert,
    };
}

async function selectedCertificates(editor: Editor): Promise<MysqlCertificates> {
    const { hasCaCert, useClientCert } = formValues(editor);
    const text = (file: File | string | null) => file instanceof File ? file.text() : undefined;
    return { hasCaCert, useClientCert, ca: hasCaCert ? await text(editor.files.ca) : undefined,
        cert: useClientCert ? await text(editor.files.cert) : undefined, key: useClientCert ? await text(editor.files.key) : undefined };
}

export function ConnectionsPane({ profiles, onChange, canSave, work }: {
    profiles: MysqlProfile[]; onChange: (profiles: MysqlProfile[], id: string, certificates: MysqlCertificates, signal: AbortSignal) => Promise<void>; canSave: boolean; work: MysqlWork;
}) {
    const [search, setSearch] = useState("");
    const [selected, setSelected] = useState<string | null>(null);
    const [editing, setEditing] = useState<Editor | null>(null);
    const [detail, setDetail] = useState<MysqlProfile | null>(null);
    const [deleting, setDeleting] = useState<MysqlProfile | null>(null);
    const [checked, setChecked] = useState<Record<string, ConnectionCheck>>({});
    const [batchRow, setBatchRow] = useState<string>();
    const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
    const [feedback, setFeedback] = useState<ValidationMessage>();
    const probe = useConnectionProbe();
    const { copyText, copyError } = useClipboardCopy();
    const form = useRef<HTMLFormElement>(null);
    const advanced = useRef<HTMLDetailsElement>(null);
    useEffect(() => {
        const mask = () => {
            setEditing(editor => editor?.show ? { ...editor, show: false } : editor);
        };
        window.addEventListener("blur", mask);
        return () => window.removeEventListener("blur", mask);
    }, []);

    const clearFeedback = () => {
        probe.cancel();
        setFieldErrors({});
        setFeedback(undefined);
        work.setError("");
    };
    const startEdit = (profile: MysqlProfile | null) => {
        clearFeedback();
        setEditing({
            original: profile, name: profile?.name ?? "", password: profile?.password ?? "", show: false,
            config: profile?.config ?? {
                id: crypto.randomUUID(), host: "localhost", port: 3306, user: "root", transport: "preferred",
                connectTimeoutSec: 10, readTimeoutSec: 30, hasCaCert: false, useClientCert: false,
                intervalMs: 30_000, consecutiveFailures: 2,
            },
            files: { ca: profile?.config.hasCaCert ? "ca.pem" : null,
                cert: profile?.config.useClientCert ? "client-cert.pem" : null,
                key: profile?.config.useClientCert ? "client-key.pem" : null },
        });
    };
    const edit = (values: Partial<Editor>) => {
        clearFeedback();
        setEditing(editor => editor && ({ ...editor, ...values }));
    };
    const editConfig = (values: Partial<Editor["config"]>) => {
        if (editing) edit({ config: { ...editing.config, ...values } });
    };
    const currentCheck = (profile: MysqlProfile) => checked[profile.config.id]?.revision === profile.revision
        ? checked[profile.config.id] : undefined;
    const status = (profile: MysqlProfile) => currentCheck(profile)?.label ?? "未测试";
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
        for (const [field, max] of [["connectTimeoutSec", 300], ["readTimeoutSec", 3600]] as const) {
            if (!Number.isInteger(config[field]) || config[field] < 1 || config[field] > max) errors[field] = `请输入 1 至 ${max} 的整数。`;
        }
        for (const field of ["ca", "cert", "key"] as const) {
            if (field === "ca" ? !config.hasCaCert : !config.useClientCert) continue;
            const file = editor.files[field];
            if (!file) errors[field] = "请选择文件。";
            else if (file instanceof File && (!file.size || file.size > 1024 * 1024)) errors[field] = "文件不能为空或超过 1 MiB。";
        }
        if (advanced.current && (errors.connectTimeoutSec || errors.readTimeoutSec || errors.ca || errors.cert || errors.key)) {
            advanced.current.open = true;
        }
        setFieldErrors(errors);
        if (!Object.keys(errors).length) return true;
        requestAnimationFrame(() => { if (form.current) focusFirstInvalidField(form.current); });
        return false;
    };
    const copy = (profile: MysqlProfile) => {
        void copyText([...properties(profile), ["状态", status(profile)]]
            .map(([label, value]) => `${label}：${value}`).join("\n"));
    };
    const test = (targets: readonly MysqlProfile[], target: string) => {
        void probe.run(target, async signal => {
            for (const profile of targets) {
                if (signal.aborted) return;
                const { config, revision } = profile;
                if (target === "all") setBatchRow(config.id);
                const update = (label: string, tone: JuListTone, error?: string) =>
                    setChecked(value => ({ ...value, [config.id]: { revision, label, tone, error, at: new Date().toLocaleString() } }));
                try {
                    const version = await testConnection(profile, signal);
                    if (!signal.aborted) update(`连接成功 · ${version}`, "success");
                } catch (error) {
                    if (!signal.aborted) update("连接失败", "danger", error instanceof Error ? error.message : String(error));
                }
            }
        });
    };
    const testEditor = () => {
        if (!editing || !validate(editing)) return;
        void probe.run("editor", async signal => {
            try {
                const version = await testConnection({ config: formValues(editing), password: editing.password,
                    certificates: await selectedCertificates(editing) }, signal);
                if (!signal.aborted) setFeedback({ level: "success", text: `连接成功 · ${version}` });
            } catch (error) {
                if (!signal.aborted) setFeedback({ level: "error", text: error instanceof Error ? error.message : String(error) });
            }
        });
    };
    const save = (event: FormEvent) => {
        event.preventDefault();
        if (!editing || !canSave || !validate(editing)) return;
        probe.cancel();
        setFeedback(undefined);
        void work.run("保存连接", async ({ committing, signal }) => {
            const certificates = await selectedCertificates(editing);
            signal.throwIfAborted();
            committing();
            const result = { config: formValues(editing), name: editing.name.trim(), password: editing.password,
                revision: crypto.randomUUID() };
            const id = result.config.id;
            const onlyName = editing.original && !Object.values(editing.files).some(file => file instanceof File)
                && editing.password === editing.original.password
                && JSON.stringify(result.config) === JSON.stringify(editing.original.config);
            await onChange([...profiles.filter(profile => profile.config.id !== id), result].sort((a, b) => a.name.localeCompare(b.name)),
                id, certificates, signal);
            if (onlyName && checked[id]) setChecked(value => ({ ...value, [id]: { ...value[id], revision: result.revision } }));
            setEditing(null);
        });
    };
    const confirmDelete = () => {
        if (!deleting) return;
        probe.cancel();
        void work.run("删除连接", async ({ committing, signal }) => {
            committing();
            await onChange(profiles.filter(item => item.config.id !== deleting.config.id), deleting.config.id,
                { hasCaCert: false, useClientCert: false }, signal);
        });
    };

    const columns: JuListColumn<MysqlProfile>[] = [
        { key: "name", title: "连接名称", minWidth: 158, field: "name" },
        { key: "host", title: "主机", minWidth: 150, render: profile => profile.config.host },
        { key: "port", title: "端口", width: 75, align: "center", render: profile => profile.config.port },
        { key: "user", title: "用户名", minWidth: 100, render: profile => profile.config.user },
        { key: "database", title: "默认数据库", minWidth: 126, render: profile => profile.config.database ?? "—" },
        { key: "status", title: "状态", minWidth: 150, render: profile => {
            const check = currentCheck(profile);
            const testing = probe.pending === profile.config.id || (probe.pending === "all" && batchRow === profile.config.id);
            return <div className={mysql.checkResult}>
                <span className={mysql.connectionStatus} data-tone={check?.tone} title={testing ? undefined : status(profile)}>
                    {testing ? "测试中" : status(profile)}
                </span>
                {!testing && check?.error && <MysqlNotice level="error" text={check.error} />}
            </div>;
        } },
        { key: "actions", title: "操作", width: 146, fixed: "right", render: profile =>
            <JuListRowActions moreLabel={`更多操作：${profile.name}`} actions={[
                { key: "test", label: probe.pending === profile.config.id ? "取消" : "测试",
                    disabled: work.busy || probe.pending === "all",
                    onClick: () => probe.pending === profile.config.id ? probe.cancel() : test([profile], profile.config.id) },
                { key: "edit", label: "编辑", disabled: work.busy, onClick: () => startEdit(profile) },
                { key: "details", label: "详情", disabled: work.busy, onClick: () => setDetail(profile) },
                { key: "copy", label: "复制", disabled: work.busy, onClick: () => copy(profile) },
                { key: "delete", label: "删除", tone: "danger", disabled: work.busy || !canSave,
                    onClick: () => setDeleting(profile) },
            ]} /> },
    ];
    const notice = feedback ?? (work.error ? { level: "error" as const, text: work.error } : undefined);
    const visibleProfiles = filterListRows(profiles, search, ["name", profile => profile.config.host]);
    const searchLabel = "搜索连接名称或主机";

    return <>
        <JuListPanel>
            <JuListToolbar
                actions={[
                    { key: "add", label: "新增连接", variant: "primary", disabled: work.busy || !canSave, onClick: () => startEdit(null) },
                    { key: "testAll", label: probe.pending === "all" ? "取消测试" : "全部测试",
                        disabled: work.busy || (probe.pending !== "all" && !visibleProfiles.length),
                        onClick: () => probe.pending === "all" ? probe.cancel() : test(visibleProfiles, "all") },
                ]}
                filters={<JuInput label={searchLabel} labelHidden type="search" placeholder={searchLabel}
                    value={search} onChange={event => setSearch(event.currentTarget.value)} />} />
            <JuList label="数据库连接" appearance="status" columns={columns} rows={visibleProfiles}
                emptyMessage={profiles.length ? "暂无匹配记录" : "暂无数据"}
                rowKey={profile => profile.config.id} selectedKey={selected} rowTone={profile => currentCheck(profile)?.tone ?? "neutral"}
                onRowClick={profile => setSelected(profile.config.id)} onRowDoubleClick={setDetail} />
        </JuListPanel>
        {copyError && <JuToast>{copyError}</JuToast>}
        {deleting && <JuConfirmDialog open onOpenChange={open => { if (!open) setDeleting(null); }}
            title="删除连接" description={`从连接文档删除「${deleting.name}」；已备份结构会保留。`}
            destructive onConfirm={confirmDelete} />}
        <JuDialog title={editing?.original ? "编辑连接" : "新增连接"} open={Boolean(editing)} onOpenChange={open => {
            if (!open && !work.busy) { probe.cancel(); setEditing(null); }
        }} titleAccessory={notice && <MysqlNotice {...notice} />} className={clsx(mysql.dialog, mysql.connectionDialog)} footer={<>
            <JuButton variant="outline" disabled={work.committing} onClick={() => {
                if (work.busy) work.cancel();
                else { probe.cancel(); setEditing(null); }
            }}>取消</JuButton>
            <JuButton variant="outline" disabled={work.busy} onClick={probe.pending === "editor" ? probe.cancel : testEditor}>
                {probe.pending === "editor" ? "停止" : "测试"}
            </JuButton>
            <JuButton type="submit" form="mysql-connection-editor" loading={work.committing} disabled={!canSave || work.busy}>保存</JuButton>
        </>}>
            {editing && <form ref={form} id="mysql-connection-editor" onSubmit={save} noValidate><fieldset className={mysql.form} disabled={work.busy}>
                <JuInput label="连接名称" placeholder="例如：本地开发数据库" required maxLength={100} value={editing.name} error={fieldErrors.name} onChange={event => edit({ name: event.target.value })} />
                <div className={mysql.address}>
                    <JuInput label="主机" required value={editing.config.host} error={fieldErrors.host} onChange={event => editConfig({ host: event.target.value })} />
                    <JuInput label="端口" required type="number" min={1} max={65535} value={editing.config.port || ""}
                        error={fieldErrors.port} onChange={event => editConfig({ port: Number(event.target.value) })} />
                </div>
                <JuInput label="用户名" required value={editing.config.user} error={fieldErrors.user} onChange={event => editConfig({ user: event.target.value })} />
                <div className={mysql.password}>
                    <JuInput label="密码" type={editing.show ? "text" : "password"} value={editing.password}
                        autoComplete="new-password" onChange={event => edit({ password: event.target.value })} />
                    <PasswordToggle visible={editing.show} toggle={() => setEditing({ ...editing, show: !editing.show })} />
                </div>
                <JuInput label="默认数据库" placeholder="可选，连接后选择" value={editing.config.database ?? ""} onChange={event => editConfig({ database: event.target.value })} />
                <JuSelect label="加密模式" required value={editing.config.transport} options={transports}
                    description={`${transportHelp[editing.config.transport]}\n强制加密及以上模式支持客户端证书认证。`}
                    onValueChange={value => editConfig({ transport: value as MysqlConnectionConfig["transport"] })} />
                <details ref={advanced} className={mysql.advanced}>
                    <summary>高级配置</summary>
                    <div className={mysql.timeouts}>
                        <JuInput label="连接超时（秒）" type="number" min={1} max={300} value={editing.config.connectTimeoutSec || ""}
                            error={fieldErrors.connectTimeoutSec} onChange={event => editConfig({ connectTimeoutSec: Number(event.target.value) })} />
                        <JuInput label="读取超时（秒）" type="number" min={1} max={3600} value={editing.config.readTimeoutSec || ""}
                            error={fieldErrors.readTimeoutSec} onChange={event => editConfig({ readTimeoutSec: Number(event.target.value) })} />
                    </div>
                    {allowsClientCert(editing.config.transport) && <div className={clsx(mysql.form, mysql.certificates)}>
                        {verifiesCa(editing.config.transport) && <PemField label="CA 证书（可选）" file={editing.files.ca}
                            error={fieldErrors.ca} hint="未选择时使用系统信任的根证书。"
                            onChange={ca => edit({ files: { ...editing.files, ca } })} />}
                        <JuCheckbox label="使用客户端证书认证" checked={editing.config.useClientCert}
                            onCheckedChange={useClientCert => editConfig({ useClientCert })} />
                        {editing.config.useClientCert && <>
                            <PemField label="客户端证书" file={editing.files.cert} error={fieldErrors.cert}
                                onChange={cert => edit({ files: { ...editing.files, cert } })} />
                            <PemField label="客户端私钥" file={editing.files.key} error={fieldErrors.key}
                                onChange={key => edit({ files: { ...editing.files, key } })} />
                        </>}
                    </div>}
                </details>
            </fieldset></form>}
        </JuDialog>
        <JuDialog title="连接详情" open={Boolean(detail)} onOpenChange={open => {
            if (!open) setDetail(null);
        }} footer={<>
            {detail && <JuButton variant="outline" disabled={work.busy} onClick={() => copy(detail)}>复制</JuButton>}
            <JuButton onClick={() => setDetail(null)}>关闭</JuButton>
        </>}>
            {detail && <dl className={mysql.meta} key={detail.config.id}>
                {properties(detail).map(([label, value, masked]) => <div key={label}>
                    <dt>{label}</dt>
                    <dd>{masked ? <JuRevealText label={label} value={value} /> : value || "—"}</dd>
                </div>)}
                <div><dt>状态</dt><dd>{status(detail)} {currentCheck(detail)?.at}</dd></div>
                {currentCheck(detail)?.error && <div><dt>失败原因</dt><dd>{currentCheck(detail)?.error}</dd></div>}
            </dl>}
        </JuDialog>
    </>;
}
