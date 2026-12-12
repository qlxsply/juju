import { defineBackground, host } from "../../sdk/background";

let ticks = 0;
let file: string | null = null;
let connectionState = "unknown";

defineBackground(async event => {
    switch (event.type) {
        case "start": {
            const marker = await host.read("starts.txt");
            await host.write("starts.txt", String(Number(marker.text ?? "0") + 1), marker.revision);
            host.schedulePeriodic("tick", host.now().timestamp + 100, 100);
            return;
        }
        case "stop": host.cancel("tick"); return;
        case "task": ticks++; return;
        case "fileChanged": file = await host.readWatchedFile(event.id); return;
        case "connectionChanged":
            connectionState = event.state;
            host.openWindow("mysql-status", "detail", "mysql", `MySQL：${event.state}`);
            await host.notify("隔离 MySQL 连接", `${event.previous} → ${event.state}`);
            return;
        case "request": {
            switch (event.method) {
                case "status":
                    return { ticks, file, connectionState, settings: (await host.readConfig("settings")).values,
                        starts: (await host.read("starts.txt")).text };
                case "open":
                    host.openWindow("detail", "detail", "fixture");
                    return;
                case "watch-file":
                    await host.watchFile("fixture", String(event.data));
                    return;
                case "watch-mysql":
                    connectionState = await host.watchConnection(String(event.data));
                    return;
                case "query-mysql":
                    return host.query(String(event.data), "SELECT ? AS sample", ["fixture"]);
                default: throw new Error("未知验证操作");
            }
        }
    }
});
