import { clsx } from "clsx";
import settings from "./settings.module.css";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { JuActionIcon, JuButton, JuDialog, JuDialogClose, JuIconButton, JuInput, JuSwitch, JuMessageIcon } from "../ju";
import { chooseDataRoot, isTauri, openDataDirectory } from "../../services/desktop";
import { invoke } from "../../services/tauri/invoke";
import { listen } from "@tauri-apps/api/event";
import { isReservedShortcut } from "../../sdk/config/shortcuts";

export function SettingsSection({
    title,
    children,
}: {
    title: string;
    children: ReactNode;
}) {
    return (
        <section className={settings.section}>
            <h3 className={settings.sectionTitle}>{title}</h3>
            <div className={settings.group}>{children}</div>
        </section>
    );
}

export function SettingRow({
    label,
    children,
    description,
    info,
    error,
    kind = "control",
}: {
    label: string;
    children: ReactNode;
    description?: string;
    info?: string;
    error?: string;
    kind?: "control" | "toggle" | "numeric" | "time" | "select" | "shortcut" | "status" | "info";
}) {
    const fieldId = useId();
    return (
        <div className={settings.settingRow} data-kind={kind}>
            <div className={settings.settingLabel}>
                <span className="ju-field-heading">
                    <span className={settings.settingName}>{label}</span>
                    {(info || error) && <JuMessageIcon fieldId={fieldId} messages={error ? [{ level: "error", text: error }] : [{ level: "info", text: info! }]} />}
                </span>
                {description && (
                    <div className={settings.settingDescription}>{description}</div>
                )}
            </div>
            <div className={settings.settingControl}>{children}</div>
        </div>
    );
}
export function ToolSwitch({
    label,
    checked,
    onChange,
}: {
    label: string;
    checked: boolean;
    onChange: (value: boolean) => void;
}) {
    return (
        <JuSwitch
            ariaLabel={label}
            checked={checked}
            onCheckedChange={onChange}
        />
    );
}

export function PathRow({
    path,
    label,
    onOpen,
    info,
    editable = false,
    onChange,
}: {
    path: string;
    label?: string;
    onOpen?: () => Promise<void>;
    info?: string;
    editable?: boolean;
    onChange?: (path: string) => void;
}) {
    const [error, setError] = useState("");
    const fieldId = useId();
    return (
        <>
        <div className={settings.settingRow} data-kind="path">
            <div className={clsx(settings.settingLabel, settings.pathLabel)}>
                <span className="ju-field-heading">
                    <span className={settings.pathName}>{label ?? (editable ? "根目录" : "数据目录")}</span>
                    {info && <JuMessageIcon fieldId={fieldId} messages={[{ level: "info", text: info }]} />}
                </span>
                <span className={settings.pathValue} title={path}>{path}</span>
            </div>
            <div className={settings.settingControl}>
                <JuIconButton
                    label="打开目录"
                    title="在文件资源管理器中打开目录"
                    disabled={!path}
                    onClick={() => {
                        setError("");
                        void (onOpen ? onOpen() : openDataDirectory(path)).catch((reason: unknown) => setError(String(reason)));
                    }}
                >
                    <JuActionIcon name="folder" />
                </JuIconButton>
                {editable && (
                    <JuIconButton
                        label="修改路径"
                        onClick={() =>
                            void chooseDataRoot().then(
                                (selected) => selected && onChange?.(selected),
                            )
                        }
                    >
                        <JuActionIcon name="edit" />
                    </JuIconButton>
                )}
            </div>
        </div>
        {error && <p className="ju-error" role="alert">{error}</p>}
        </>
    );
}

export function ShortcutRow({
    label,
    value,
    onSave,
    allowModifiers = false,
    requireModifier = false,
    allowNone = false,
    validateCandidate,
    conflict,
}: {
    label: string;
    value: string;
    onSave?: (value: string) => unknown | Promise<unknown>;
    allowModifiers?: boolean;
    requireModifier?: boolean;
    allowNone?: boolean;
    validateCandidate?: (value: string) => string | null;
    conflict?: string;
}) {
    const [open, setOpen] = useState(false);
    const [draft, setDraft] = useState(value);
    const [error, setError] = useState("");
    const shortcutInputId = useId();
    const pendingErrorFocus = useRef(false);
    const [submitAttempt, setSubmitAttempt] = useState(0);
    const candidateRef = useRef<(value: string) => void>(() => {});
    useEffect(() => {
        candidateRef.current = (next) => {
            if (isReservedShortcut(next)) {
                setError("Esc 和 F12 是应用保留键，请使用其他快捷键。");
                return;
            }
            if (!allowModifiers && next.includes("+")) {
                setError("此快捷键只能使用单个字母或数字。");
                return;
            }
            setDraft(next);
            setError(validateCandidate?.(next) ?? "");
        };
    }, [allowModifiers, validateCandidate]);
    useEffect(() => {
        if (!open || !isTauri()) return;
        let active = true;
        let stop: (() => void) | undefined;
        let enabled = false;
        const session = crypto.randomUUID();
        void (async () => {
            try {
                stop = await listen<string>("app:shortcut-captured", ({ payload }) => {
                    if (active) candidateRef.current(payload);
                });
                if (!active) { stop(); return; }
                await invoke("set_shortcut_capture", { enabled: true, session });
                enabled = true;
                if (!active) await invoke("set_shortcut_capture", { enabled: false, session });
            } catch (reason) {
                if (active) setError(`无法启用快捷键录入：${String(reason)}`);
            }
        })();
        return () => {
            active = false;
            stop?.();
            if (enabled) void invoke("set_shortcut_capture", { enabled: false, session }).catch(console.error);
        };
    }, [open]);
    useEffect(() => {
        if (!error || !pendingErrorFocus.current) return;
        pendingErrorFocus.current = false;
        const input = document.getElementById(shortcutInputId);
        input?.focus();
        document.dispatchEvent(new CustomEvent("juju:show-validation", { detail: shortcutInputId }));
    }, [error, shortcutInputId, submitAttempt]);
    const capture = (event: KeyboardEvent<HTMLInputElement> | globalThis.KeyboardEvent) => {
        event.preventDefault();
        event.stopPropagation();
        if (["Control", "Alt", "Shift", "Meta"].includes(event.key)) return;
        const modifiers = [
            event.ctrlKey ? "Ctrl" : "",
            event.altKey ? "Alt" : "",
            event.shiftKey ? "Shift" : "",
            event.metaKey ? "Win" : "",
        ].filter(Boolean);
        const key =
            event.key === " "
                ? "Space"
                : event.key.length === 1
                  ? event.key.toUpperCase()
                  : event.key;
        if (!allowModifiers && (modifiers.length > 0 || key.length !== 1)) {
            setError("此快捷键只能使用单个字母或数字。");
            return;
        }
        if (requireModifier && modifiers.length === 0) {
            setError("主界面快捷键必须包含修饰键。");
            return;
        }
        const next = [...modifiers, key].join(" + ");
        candidateRef.current(next);
    };
    const captureRef = useRef(capture);
    useEffect(() => { captureRef.current = capture; });
    useEffect(() => {
        if (!open) return;
        const handleKey = (event: globalThis.KeyboardEvent) => {
            if (event.target === document.getElementById(shortcutInputId)) return;
            if (!(event.ctrlKey || event.altKey || event.shiftKey || event.metaKey)) return;
            if (["Control", "Alt", "Shift", "Meta"].includes(event.key)) return;
            captureRef.current(event);
        };
        document.addEventListener("keydown", handleKey, true);
        return () => document.removeEventListener("keydown", handleKey, true);
    }, [open, shortcutInputId]);

    const submit = async () => {
        if (!onSave) return;
        pendingErrorFocus.current = true;
        setSubmitAttempt((attempt) => attempt + 1);
        if (!draft && !allowNone) {
            setError("此快捷键不能清空。");
            return;
        }
        const validationError = isReservedShortcut(draft)
            ? "Esc 和 F12 是应用保留键，请使用其他快捷键。"
            : validateCandidate?.(draft);
        if (validationError) {
            setError(validationError);
            return;
        }
        const result = await onSave(draft || "None");
        if (result === false) {
            setError("快捷键已存在或无法注册，请更换其他组合。");
            return;
        }
        if (typeof result === "string" && result) {
            setError(result);
            return;
        }
        pendingErrorFocus.current = false;
        setOpen(false);
    };

    return (
        <SettingRow kind="shortcut" label={label} error={conflict}>
            <span className={settings.shortcutValue}>
                {(value || "None").split("+").map((key, index) => (
                    <kbd key={`${key}-${index}`}>{key.trim()}</kbd>
                ))}
                {onSave && <JuDialog
                    title="设置快捷键"
                    titleAccessory={<JuMessageIcon fieldId={shortcutInputId} messages={error ? [{ level: "error", text: error }] : []} />}
                    description="点击输入框后按下需要使用的快捷键组合。"
                    trigger={
                        <JuIconButton
                            label={`修改${label}`}
                            onClick={() => {
                                setDraft(value);
                                setError("");
                                setOpen(true);
                            }}
                        >
                            <JuActionIcon name="edit" />
                        </JuIconButton>
                    }
                    open={open}
                    onOpenChange={setOpen}
                    footer={
                        <>
                            <JuDialogClose>
                                <JuButton variant="outline">取消</JuButton>
                            </JuDialogClose>
                            {allowNone && (
                                <JuButton
                                    variant="ghost"
                                    onClick={() => {
                                        setDraft("");
                                        setError("");
                                    }}
                                >
                                    清除
                                </JuButton>
                            )}
                            <JuButton onClick={() => void submit()}>
                                保存
                            </JuButton>
                        </>
                    }
                >
                    <JuInput
                        id={shortcutInputId}
                        label="新的快捷键"
                        labelHidden
                        value={draft}
                        readOnly
                        error={error}
                        externalMessageIcon
                        onKeyDown={capture}
                        placeholder="按下快捷键"
                    />
                </JuDialog>}
            </span>
        </SettingRow>
    );
}

export function ValidatedNumberSetting({
    label,
    value,
    min,
    max,
    onSave,
}: {
    label: string;
    value: number;
    min: number;
    max: number;
    onSave: (value: number) => unknown;
}) {
    const [draft, setDraft] = useState(String(value));
    const [error, setError] = useState("");
    const commit = () => {
        const parsed = Number(draft);
        if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
            setDraft(String(value));
            setError(`请输入 ${min} 到 ${max} 之间的整数。`);
            return;
        }
        setError("");
        onSave(parsed);
    };
    return (
        <JuInput
            label={label}
            labelHidden
            type="number"
            min={min}
            max={max}
            step={1}
            value={draft}
            error={error}
            onChange={(event) => setDraft(event.currentTarget.value)}
            onCancelEdit={() => {
                setDraft(String(value));
                setError("");
            }}
            onBlur={commit}
        />
    );
}
