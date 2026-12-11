import { SettingRow, SettingsSection, ShortcutRow, ToolSwitch, ValidatedNumberSetting } from "../../components/shell/settings-controls";
import type { ToolSettingsProps } from "../../sdk/settings";
import { changeJsonSettings } from "./client";
import { shortcutError, type JsonCommand, type JsonSettings } from "./preferences";
import { settingsCache as cache } from "./settings-data";

const windowShortcuts = [
    ["保存", "Save"], ["格式化", "Format"], ["折叠", "FoldAll"], ["展开", "UnfoldAll"],
    ["新建", "New"], ["逐层展开", "UnfoldLevel"], ["复制压缩文本", "CopyMinified"],
    ["复制文件", "CopyFile"], ["进入对比", "EnterDiff"],
] as const;

export default function JsonSettingsPanel({ reportError }: ToolSettingsProps) {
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
    const shortcuts = (title: string, entries: readonly (readonly [string, JsonCommand])[]) =>
        <SettingsSection title={title}>{entries.map(([label, command]) =>
            <ShortcutRow key={command} label={label} value={settings.shortcuts[command]} allowModifiers
                validateCandidate={candidate => shortcutError(command, candidate, settings.shortcuts)}
                onSave={next => update(previous => ({ ...previous, shortcuts: { ...previous.shortcuts, [command]: next } }))}
            />,
        )}</SettingsSection>;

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
        {shortcuts("编辑模式窗口快捷键", windowShortcuts)}
        {shortcuts("编辑器快捷键", [["复制文本", "CopyText"]])}
        {shortcuts("文件列表快捷键", [["重命名", "Rename"], ["删除", "Delete"]])}
    </>;
}
