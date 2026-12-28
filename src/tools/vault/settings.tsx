import { useEffect, useState, useRef } from "react";
import { JuSelect } from "../../components/ju";
import {
  SettingRow,
  SettingsSection,
  ToolSwitch,
} from "../../components/shell/settings-controls";
import type { ToolSettingsProps } from "../../sdk/config/settings";
import { message, type Preferences } from "./model";
import { readPreferences, updatePreferences, ttlOptions } from "./preferences";

export default function VaultSettings({
  refresh,
  reportError,
}: ToolSettingsProps) {
  const [snapshot, set] =
    useState<Awaited<ReturnType<typeof readPreferences>>>();
  const [error, fail] = useState("");
  const [busy, saving] = useState(false);
  const request = useRef(0);
  useEffect(() => {
    let live = true;
    const id = ++request.current;
    void readPreferences().then(
      (data) => {
        if (live && id === request.current) {
          set(data);
          fail("");
        }
      },
      (e) => {
        if (live && id === request.current) fail(message(e));
      },
    );
    return () => {
      live = false;
    };
  }, [refresh]);
  if (!snapshot)
    return (
      <p role={error ? "alert" : "status"}>{error || "正在加载密码本设置…"}</p>
    );
  const { value, revision } = snapshot;
  async function update(changes: Partial<Preferences>) {
    if (busy) return;
    saving(true);
    reportError("");
    try {
      await updatePreferences(revision, changes);
    } catch (e) {
      reportError(message(e));
    } finally {
      const id = ++request.current;
      try {
        const next = await readPreferences();
        if (id === request.current) {
          set(next);
          fail("");
        }
      } catch (e) {
        fail(message(e));
      } finally {
        saving(false);
      }
    }
  }
  return (
    <>
      {error && (
        <p className="ju-error" role="alert">
          {error}
        </p>
      )}
      <SettingsSection title="自动锁定">
        <SettingRow
          kind="toggle"
          label="失焦时锁定"
          description="切换到其他应用会锁定密码本，并提前清除本次复制的内容。"
        >
          <ToolSwitch
            label="失焦时锁定"
            checked={value.lockOnBlur}
            onChange={(lockOnBlur) => void update({ lockOnBlur })}
          />
        </SettingRow>
        <SettingRow kind="toggle" label="最小化时锁定">
          <ToolSwitch
            label="最小化时锁定"
            checked={value.lockOnMinimize}
            onChange={(lockOnMinimize) => void update({ lockOnMinimize })}
          />
        </SettingRow>
      </SettingsSection>
      <SettingsSection title="剪贴板">
        <SettingRow
          kind="select"
          label="剪贴板自动清理"
          description="从下次复制起生效。锁定密码本时会提前清理。"
        >
          <JuSelect
            ariaLabel="剪贴板自动清理"
            value={String(value.ttl)}
            disabled={busy}
            options={ttlOptions.map((n) => ({
              value: String(n),
              label: `${n} 秒`,
            }))}
            onValueChange={(v) => void update({ ttl: Number(v) })}
          />
        </SettingRow>
      </SettingsSection>
    </>
  );
}
