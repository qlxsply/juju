import { useState } from "react";
import { JuInput, JuListRowActions, JuListToolbar, type JuListToolbarAction } from "../../components/ju";
import { ShowcaseExample } from "./ShowcaseExample";

function ToolbarSearch() {
    const [search, setSearch] = useState("");

    return <JuInput label="搜索订单" labelHidden type="search" placeholder="搜索订单"
        value={search} onChange={event => setSearch(event.currentTarget.value)} />;
}

const ignoreAction = () => undefined;
const toolbarActions: JuListToolbarAction[] = [
    { key: "add", label: "新增", variant: "primary", onClick: ignoreAction },
    { key: "export", label: "导出", onClick: ignoreAction },
];
const overflowActions: JuListToolbarAction[] = [
    ...toolbarActions,
    ...["导入订单", "批量编辑", "打印标签", "刷新列表"].map(label => ({ key: label, label, onClick: ignoreAction })),
];

export function ListToolbarExamples() {
    return <>
        <ShowcaseExample title="仅功能按钮" description="独立排列列表级操作，按钮样式由使用方决定。" wide>
            <JuListToolbar actions={toolbarActions} />
        </ShowcaseExample>
        <ShowcaseExample title="仅筛选框" description="没有功能按钮时，筛选框靠左显示。" wide>
            <JuListToolbar filters={<ToolbarSearch />} />
        </ShowcaseExample>
        <ShowcaseExample title="功能按钮 + 筛选框" description="按钮靠左，筛选区靠右。搜索值由使用方管理。" wide>
            <JuListToolbar actions={toolbarActions} filters={<ToolbarSearch />} />
        </ShowcaseExample>
        <ShowcaseExample title="功能按钮溢出 + 筛选框" description="保留排在前面的常用操作，其余按原顺序收进「更多」，右侧筛选框始终可用。" wide>
            <div style={{ maxWidth: 480 }}>
                <JuListToolbar actions={overflowActions} filters={<ToolbarSearch />} />
            </div>
        </ShowcaseExample>
    </>;
}

const rowActions = [
    { key: "edit", label: "编辑", onClick: ignoreAction },
    { key: "cancel", label: "取消订单", tone: "warning" as const, onClick: ignoreAction },
    { key: "remove", label: "删除", tone: "danger" as const, onClick: ignoreAction },
];

export function ListRowActionsExamples() {
    return <>
        <ShowcaseExample title="单个操作" description="直接显示文字按钮。">
            <JuListRowActions actions={rowActions.slice(0, 1)} />
        </ShowcaseExample>
        <ShowcaseExample title="三个操作" description="三个按钮全部展示；普通、警告和危险操作使用各自的文字色。">
            <JuListRowActions actions={rowActions} />
        </ShowcaseExample>
        <ShowcaseExample title="超过三个操作" description="只有前两个按钮直接显示，其余按原顺序进入「更多」，并保留各自的文字色。">
            <JuListRowActions actions={[
                rowActions[0],
                { key: "detail", label: "详情", onClick: ignoreAction },
                ...rowActions.slice(1),
            ]} />
        </ShowcaseExample>
    </>;
}
