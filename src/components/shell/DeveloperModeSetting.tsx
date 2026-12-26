import { useState } from "react";
import type { AppSettings, CommitSettings } from "../../services/desktop";
import { environment } from "../../services/environment";
import { JuConfirmDialog, JuSwitch } from "../ju";
import { SettingRow } from "./settings-controls";

export function DeveloperModeSetting({ settings, commit, onNotice }: {
    settings: AppSettings;
    commit: CommitSettings;
    onNotice: (message: string) => void;
}) {
    const [confirming, setConfirming] = useState(false);
    const [saving, setSaving] = useState(false);
    const needsConfirmation = !environment.development && !settings.developerModeAcknowledged;

    const save = async (enabled: boolean) => {
        if (saving) return;
        setSaving(true);
        onNotice("");
        try {
            const applied = await commit({
                ...settings,
                developerMode: enabled,
                developerModeAcknowledged: settings.developerModeAcknowledged || (enabled && needsConfirmation),
            });
            if (applied.status === "saved") onNotice(enabled ? "已开启开发模式" : "已禁用开发者快捷键。请关闭已打开的开发者工具或重启应用。");
        } finally {
            setSaving(false);
        }
    };

    return <>
        <SettingRow kind="toggle" label="开发模式" info="开启后按 F12 打开开发者工具。关闭开发模式后，请手动关闭已打开的开发者工具或重启应用。">
            <JuSwitch ariaLabel="开发模式" checked={settings.developerMode} disabled={saving} onCheckedChange={enabled => {
                if (enabled && needsConfirmation) setConfirming(true);
                else void save(enabled);
            }} />
        </SettingRow>
        <JuConfirmDialog title="开启开发模式？" open={confirming} onOpenChange={setConfirming}
            description="开发者工具可以查看和修改应用运行状态，可能暴露敏感数据。请仅在开发或排查问题时开启。"
            confirmLabel="开启" onConfirm={() => void save(true)} />
    </>;
}
