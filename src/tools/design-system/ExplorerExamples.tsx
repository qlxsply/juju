import showcase from "./showcase.module.css";
import { useState } from "react";
import { Ellipsis, FileText, Folder, FolderOpen, Pencil, Trash2 } from "lucide-react";
import { JuActionIcon, JuButton, JuContextMenu, JuDescriptions, JuSplitter, JuTree, type JuMenuAction } from "../../components/ju";
import { ShowcaseExample } from "./ShowcaseExample";

function demoActions(report: (label: string) => void): JuMenuAction[] {
    return [
        { label: "收藏", icon: <JuActionIcon name="favorite" />, onClick: () => report("收藏") },
        { label: "重命名", icon: <Pencil />, onClick: () => report("重命名") },
        { label: "删除", icon: <Trash2 />, danger: true, separator: true, onClick: () => report("删除") },
    ];
}

export function TreeExamples() {
    const [selected, setSelected] = useState("订单");
    const [message, setMessage] = useState("");
    const node = (label: string) => ({
        id: label, label, onSelect: () => setSelected(label),
        actions: demoActions(action => setMessage(`${action}：${label}`)),
    });
    return <ShowcaseExample title="文档导航" description="使用方向键移动和展开节点，按 Enter 选择。试试右键菜单或行尾快捷操作。">
        <JuTree label="文档" selected={selected} nodes={[{
            ...node("订单"), icon: <Folder />, expandedIcon: <FolderOpen />,
            children: ["订单明细", "退款记录"].map(name => ({ ...node(name), icon: <FileText /> })),
        }, { ...node("月度汇总"), icon: <FileText /> }]} />
        <span role="status">{message || "操作仅作演示"}</span>
    </ShowcaseExample>;
}

export function ContextMenuExamples() {
    const [message, setMessage] = useState("");
    const actions = demoActions(action => setMessage(`已选择「${action}」· 仅作演示，不会修改文件。`));
    return <ShowcaseExample title="文件操作菜单" description="右键单击左侧文件，或点击右侧「更多」，都能打开同一组操作：收藏、重命名和删除。">
        <div className={showcase.menuRow}>
            <JuContextMenu actions={actions}>
                <div className={showcase.menuTarget} tabIndex={0} aria-haspopup="menu">
                    <FileText size={20} aria-hidden />
                    <span>月度汇总.xlsx<small>在此处点击右键打开菜单</small></span>
                </div>
            </JuContextMenu>
            <JuContextMenu actions={actions} trigger="click">
                <JuButton variant="outline"><Ellipsis size={16} aria-hidden />更多</JuButton>
            </JuContextMenu>
        </div>
        <span role="status">{message || "打开菜单后，选择一项操作试试。按 Esc 可关闭菜单。"}</span>
    </ShowcaseExample>;
}

export function DescriptionsExamples() {
    return <ShowcaseExample wide title="订单属性" description="缩小窗口查看单列布局。空值显示为破折号，备注独占一行。">
        <JuDescriptions title="订单信息" items={[
            { label: "订单号", value: "ORD-230086" }, { label: "渠道", value: "线上商城" },
            { label: "客户类型", value: "个人" }, { label: "配送单号", value: "" },
            { label: "备注", value: "请在送达前联系收件人。", wide: true },
        ]} />
    </ShowcaseExample>;
}

export function SplitterExamples() {
    return <ShowcaseExample wide title="左右分栏" description="拖动分隔线调整宽度，双击还原。分隔线不占用 Tab 停靠点。">
        <div className={showcase.splitter}>
            <JuSplitter label="导航宽度" min={100} minSecond={150} initial={210}
                first={<span>导航</span>} second={<span>内容</span>} />
        </div>
    </ShowcaseExample>;
}
