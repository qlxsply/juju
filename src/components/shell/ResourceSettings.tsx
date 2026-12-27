import { JuSelect } from "../ju";
import type { AppSettings, CommitSettings } from "../../services/desktop";
import { SettingRow, SettingsSection, ToolSwitch } from "./settings-controls";

const modes = [
    { value: "economy", label: "节能模式", description: "关闭工具时释放窗口，下次打开时重新加载。" },
    { value: "balanced", label: "均衡模式", description: "优先保留最近使用的两个闲置工具窗口，内存紧张时回收。" },
    { value: "performance", label: "性能模式", description: "保留已打开的工具窗口，仅在内存紧张时自动回收闲置窗口。" },
] as const;

export function ResourceSettings({ settings, commit }: { settings: AppSettings; commit: CommitSettings }) {
    const mode = modes.find(option => option.value === settings.resourceMode) ?? modes[1];
    return <div data-settings-page="resources">
        <SettingsSection title="窗口与内存">
            <SettingRow label="资源管理模式" kind="select" description={mode.description}
                info="启动器始终保留。临时窗口关闭后销毁。自动回收会跳过未通过安全检查的窗口，日程提醒后台继续运行。">
                <JuSelect ariaLabel="资源管理模式" value={mode.value} options={[...modes]} onValueChange={value => {
                    const next = modes.find(option => option.value === value);
                    if (next) void commit({ ...settings, resourceMode: next.value, releaseMemoryOnWindowClose: next.value === "economy" });
                }} />
            </SettingRow>
            {mode.value !== "economy" && <SettingRow label="空闲时预热工具" kind="toggle"
                description={`内存充足时按使用频率提前加载，最多同时预热 ${mode.value === "performance" ? 2 : 1} 个。`}>
                <ToolSwitch label="空闲时预热工具" checked={settings.prewarmTools}
                    onChange={value => void commit({ ...settings, prewarmTools: value })} />
            </SettingRow>}
        </SettingsSection>
    </div>;
}
