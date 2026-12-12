import { SettingRow, SettingsSection, ShortcutRow, ToolSwitch, ValidatedNumberSetting } from "../../components/shell/settings-controls";
import type { ToolSettingsProps } from "../../sdk/settings";
import { changeJsonSettings } from "./client";
import { closeShortcut, defaultShortcuts, jsonShortcutConflicts, refreshShortcut, shortcutError, shortcutLabels, type JsonCommand, type JsonSettings } from "./preferences";
import { settingsCache as cache } from "./settings-data";
import { shortcutIsEnabled } from "../../sdk/shortcuts";
import { monacoShortcuts } from "./editor-shortcuts";

export default function JsonSettingsPanel({ reportError, globalShortcutConflict }: ToolSettingsProps) {
    const { value: settings, error, loading } = cache.useSnapshot();
    if (!settings) return <div role={error ? "alert" : "status"}>
        {error ? <>读取 JSON 设置失败：{error} <button type="button" onClick={() => void cache.refresh()}>重试</button></>
            : loading ? "正在加载工具设置…" : "工具设置尚未加载。"}
    </div>;
    const update = async (edit: (value: JsonSettings) => JsonSettings) => {
        reportError("");
        try {
            cache.set(await changeJsonSettings(edit));
            return true;
        } catch (error) {
            reportError(String(error));
            return false;
        }
    };
    const conflicts = jsonShortcutConflicts(settings.shortcuts);
    const exitDiff = { id: "ExitDiff", name: shortcutLabels.ExitDiff, value: defaultShortcuts.ExitDiff };
    const labels: Record<string, string> = { ...shortcutLabels, ...Object.fromEntries([
        [refreshShortcut.id, refreshShortcut.name], [closeShortcut.id, closeShortcut.name],
        ...monacoShortcuts.map(({ id, label }) => [id, label]),
    ]) };
    const conflictMessage = (id: string, value: string) => [
        !shortcutIsEnabled(conflicts, id)
            ? `与 ${conflicts.get(id)?.map(conflict => labels[conflict.other] ?? conflict.other).join("、")} 快捷键冲突，当前不生效。`
            : "",
        globalShortcutConflict?.(value) ?? "",
    ].filter(Boolean).join(" ") || undefined;
    const editableShortcut = (command: JsonCommand) => (
        <ShortcutRow key={command} label={shortcutLabels[command]} value={settings.shortcuts[command]} allowModifiers
            conflict={conflictMessage(command, settings.shortcuts[command])}
            validateCandidate={candidate => globalShortcutConflict?.(candidate) ?? shortcutError(command, candidate, settings.shortcuts)}
            onSave={next => update(previous => ({ ...previous, shortcuts: { ...previous.shortcuts, [command]: next } }))}
        />
    );
    const fixedShortcut = ({ id, name, value }: { id: string; name: string; value: string }) => (
        <ShortcutRow key={id} label={name} value={value} conflict={conflictMessage(id, value)} />
    );

    return <>
        {error && <p className="settings-error" role="alert">刷新 JSON 设置失败：{error}</p>}
        <SettingsSection title="窗口与进程">
            <SettingRow kind="toggle" label="默认最大化打开">
                <ToolSwitch label="默认最大化打开" checked={settings.openMaximized}
                    onChange={openMaximized => void update(previous => ({ ...previous, openMaximized }))} />
            </SettingRow>
        </SettingsSection>
        <SettingsSection title="编辑设置">
            <SettingRow kind="numeric" label="自动保存延迟（毫秒）">
                <ValidatedNumberSetting key={settings.autosaveDelayMilliseconds} label="自动保存延迟（毫秒）"
                    min={100} max={10_000} value={settings.autosaveDelayMilliseconds}
                    onSave={autosaveDelayMilliseconds => update(previous => ({ ...previous, autosaveDelayMilliseconds }))} />
            </SettingRow>
            <SettingRow kind="numeric" label="缩进空格数">
                <ValidatedNumberSetting key={settings.indentSize} label="缩进空格数" min={1} max={8} value={settings.indentSize}
                    onSave={indentSize => update(previous => ({ ...previous, indentSize }))} />
            </SettingRow>
        </SettingsSection>
        <SettingsSection title="窗口与文档快捷键">
            {(["Save", "New", "CopyFile"] as const).map(editableShortcut)}
            {fixedShortcut(closeShortcut)}
        </SettingsSection>
        <SettingsSection title="编辑器快捷键">
            {(["Format", "FoldAll", "UnfoldAll", "UnfoldLevel", "CopyText", "CopyMinified"] as const).map(editableShortcut)}
            {monacoShortcuts.map(({ id, label, value }) => fixedShortcut({ id, name: label, value }))}
        </SettingsSection>
        <SettingsSection title="文件列表快捷键">
            {fixedShortcut(refreshShortcut)}
            {(["Rename", "Delete"] as const).map(editableShortcut)}
        </SettingsSection>
        <SettingsSection title="对比快捷键">
            {editableShortcut("EnterDiff")}
            {fixedShortcut(exitDiff)}
        </SettingsSection>
    </>;
}
