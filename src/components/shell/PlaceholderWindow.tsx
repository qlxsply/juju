import { JuStatusBar } from "../ju";

export function PlaceholderWindow({ title }: { title: string }) {
    return <div className="tool-window-shell">
        <main className="tool-window-content">
            <p className="eyebrow">JuJu TOOL</p>
            <h1>{title} 正在开发中</h1>
            <p>工具入口和窗口生命周期已接入，业务功能按开发计划逐步完成。</p>
            <JuStatusBar><span>窗口已独立创建</span><span>关闭只影响此工具窗口</span></JuStatusBar>
        </main>
    </div>;
}
