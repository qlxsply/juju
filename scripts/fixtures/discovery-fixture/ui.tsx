import { useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { closeCurrentToolWindow, openSettingsWindow } from "../../services/desktop";
import { toolClient } from "../../sdk/ui";
import manifest from "./manifest.json";

const client = toolClient(manifest.id);

export default function FixtureWindow({ view }: { view: string }) {
    const [result, setResult] = useState("");
    const [file, setFile] = useState("");
    const [connection, setConnection] = useState("");
    const run = (operation: Promise<unknown>) =>
        void operation.then(value => setResult(value == null ? "完成" : JSON.stringify(value)), error => setResult(String(error)));

    if (view === "detail") return (
        <main>
            <p>附属窗口</p>
            <button onClick={() => run(getCurrentWindow().center())}>测试居中权限</button>
            <button onClick={() => run(closeCurrentToolWindow())}>关闭</button>
            <output>{result}</output>
        </main>
    );
    return (
        <main>
            <button onClick={() => run(client.request("status"))}>读取后台状态</button>
            <button onClick={() => run(client.request("open"))}>后台打开附属窗口</button>
            <button onClick={() => run(getCurrentWindow().center())}>测试未声明权限</button>
            <button onClick={() => run(openSettingsWindow(manifest.id))}>打开设置</button>
            <label>隔离文件绝对路径<input value={file} onChange={event => setFile(event.target.value)} /></label>
            <button onClick={() => run(client.request("watch-file", file))}>监听文件</button>
            <label>隔离 MySQL 连接 UUID<input value={connection} onChange={event => setConnection(event.target.value)} /></label>
            <button onClick={() => run(client.request("watch-mysql", connection))}>订阅 MySQL</button>
            <button onClick={() => run(client.request("query-mysql", connection))}>查询 MySQL</button>
            <output>{result}</output>
        </main>
    );
}
