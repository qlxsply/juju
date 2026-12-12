import { useState } from "react";
import type { ToolSettingsProps } from "../../sdk/settings";
import { toolClient } from "../../sdk/ui";
import manifest from "./manifest.json";

const client = toolClient(manifest.id);

export default function FixtureSettings({ reportError }: ToolSettingsProps) {
    const [value, setValue] = useState("");
    return (
        <section>
            <label>测试值<input type="number" min={1} max={8} value={value} onChange={event => setValue(event.target.value)} /></label>
            <button type="button" onClick={() => {
                void client.readConfig("settings").then(snapshot => setValue(String(snapshot.values.sample)))
                    .catch(error => reportError(String(error)));
            }}>读取测试值</button>
            <button type="button" onClick={() => {
                void client.readConfig("settings").then(snapshot =>
                    client.updateConfig("settings", snapshot.revision, { sample: Number(value) }))
                    .catch(error => reportError(String(error)));
            }}>保存测试值</button>
        </section>
    );
}
