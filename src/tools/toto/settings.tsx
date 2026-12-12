import { useEffect, useRef, useState } from "react";
import { JuInput, JuTimePicker } from "../../components/ju";
import { useTimeContext } from "../../components/date-time/time-context";
import { SettingRow, SettingsSection, ShortcutRow, ToolSwitch } from "../../components/shell/settings-controls";
import type { ToolSettingsProps } from "../../sdk/settings";
import { saveTotoSettings } from "./client";
import { defaultTotoToolSettings, totoFixedClose, totoShortcutLabels, totoShortcuts, type TotoToolSettings } from "./model";
import { settingsCache as cache } from "./settings-data";
import { findShortcutConflicts, shortcutIsEnabled } from "../../sdk/shortcuts";

const localShortcuts = Object.entries(totoShortcutLabels);
const reviewFields = [
    ["开始盘点", "daily_review_start_time"],
    ["结束盘点", "daily_review_end_time"],
] as const;

export default function TotoSettings({ reportError, globalShortcutConflict }: ToolSettingsProps) {
    const timeContext = useTimeContext();
    const { value: settings, error, loading } = cache.useSnapshot();
    const [draft, setDraft] = useState(() => settings ?? defaultTotoToolSettings);
    const baseline = useRef(settings ?? defaultTotoToolSettings);
    const [minutesError, setMinutesError] = useState("");
    useEffect(() => {
        if (!settings) return;
        const old = baseline.current;
        baseline.current = settings;
        setDraft(previous => {
            // A refresh must not replace an in-progress field edit.
            return Object.fromEntries(Object.entries(settings).map(([key, value]) =>
                [key, previous[key] === old[key] ? value : previous[key]])) as TotoToolSettings;
        });
    }, [settings]);

    async function update(key: string, value: string) {
        reportError("");
        try {
            const next = await saveTotoSettings({ [key]: value });
            const saved = key === "default_remind_minutes" ? String(Number(value)) : value;
            cache.set(next);
            baseline.current = { ...baseline.current, [key]: saved };
            setDraft(previous => previous[key] === value ? { ...previous, [key]: saved } : previous);
            return true;
        } catch (error) {
            if (key === "default_remind_minutes") setMinutesError(String(error));
            else reportError(String(error));
            if (settings) setDraft(previous => ({ ...previous, [key]: settings[key] }));
            return false;
        }
    }

    if (!settings) return <div role={error ? "alert" : "status"}>
        {error ? <>读取 ToTo 设置失败：{error} <button type="button" onClick={() => void cache.refresh()}>重试</button></>
            : loading ? "正在加载工具设置…" : "工具设置尚未加载。"}
    </div>;
    const entries = totoShortcuts(settings);
    const conflicts = findShortcutConflicts(entries);
    const conflictMessage = (id: string) => !shortcutIsEnabled(conflicts, id)
        ? `与 ${conflicts.get(id)?.map(conflict => entries.find(entry => entry.id === conflict.other)?.label).join("、")} 冲突，当前不生效。`
        : "";
    return <>
        {error && <p className="settings-error" role="alert">刷新 ToTo 设置失败：{error}</p>}
        <SettingsSection title="提醒设置">
            <SettingRow kind="numeric" label="默认提前提醒分钟">
                <JuInput label="默认提前提醒分钟" labelHidden type="number" min={0} step={1}
                    value={draft.default_remind_minutes} error={minutesError}
                    onChange={event => setDraft({ ...draft, default_remind_minutes: event.currentTarget.value })}
                    onBlur={() => void update("default_remind_minutes", draft.default_remind_minutes)}
                    onKeyDown={event => {
                        if (event.key !== "Escape" || (draft.default_remind_minutes === settings.default_remind_minutes && !minutesError)) return;
                        event.preventDefault();
                        event.stopPropagation();
                        setMinutesError("");
                        setDraft({ ...draft, default_remind_minutes: settings.default_remind_minutes });
                    }}
                />
            </SettingRow>
        </SettingsSection>
        <SettingsSection title="每日事项盘点">
            {reviewFields.map(([label, key]) => <SettingRow key={key} kind="time" label={label}>
                <JuTimePicker label={label} {...timeContext} labelHidden value={draft[key]}
                    onBlur={time => update(key, time ?? "")}
                    onChange={time => setDraft(previous => ({ ...previous, [key]: time ?? "" }))}
                />
            </SettingRow>)}
            <SettingRow kind="toggle" label="仅工作日提醒">
                <ToolSwitch label="仅工作日提醒" checked={settings.daily_review_workdays === "1"}
                    onChange={next => void update("daily_review_workdays", next ? "1" : "0")} />
            </SettingRow>
        </SettingsSection>
        <SettingsSection title="窗口快捷键">
            {localShortcuts.map(([key, label]) => <ShortcutRow key={key} label={label} value={settings[key]}
                conflict={[conflictMessage(key), globalShortcutConflict?.(settings[key]) ?? ""].filter(Boolean).join(" ") || undefined}
                onSave={next => update(key, next)} allowModifiers
                validateCandidate={candidate => globalShortcutConflict?.(candidate) ?? (!shortcutIsEnabled(
                    findShortcutConflicts(totoShortcuts({ ...settings, [key]: candidate })), key,
                ) ? "快捷键已存在，请更换其他组合。" : null)}
            />)}
            <ShortcutRow label={totoFixedClose.name} value={totoFixedClose.value}
                conflict={[conflictMessage(totoFixedClose.id), globalShortcutConflict?.(totoFixedClose.value) ?? ""].filter(Boolean).join(" ") || undefined} />
        </SettingsSection>
    </>;
}
