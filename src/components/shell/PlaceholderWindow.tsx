import { JuButton, JuStatusBar } from "../ju";
import { closeCurrentToolWindow } from "../../services/desktop";

export function PlaceholderWindow({ title }: { title: string }) {
    return <div className="product-shell tool-window-shell">
        <header className="app-header">
            <a className="brand" href="#tool">
                <span className="brand-mark" aria-hidden="true">{title.slice(0, 1)}</span>
                <span>{title}</span>
            </a>
            <JuButton variant="outline" onClick={() => void closeCurrentToolWindow()}>关闭窗口</JuButton>
        </header>
        <main className="tool-window-content">
            <p className="eyebrow">JuJu TOOL</p>
            <h1>{title} 正在开发中</h1>
            <p>工具入口和窗口生命周期已接入，业务功能按开发计划逐步完成。</p>
            <JuStatusBar><span>窗口已独立创建</span><span>关闭只影响此工具窗口</span></JuStatusBar>
        </main>
    </div>;
}
