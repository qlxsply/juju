import { useEffect, useRef, useState } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Ellipsis, Plus, Save } from "lucide-react";
import {
    JuBadge, JuButton, JuCheckbox, JuConfirmDialog, JuDataTable, type JuColumn,
    JuDialog, JuDialogClose, JuEmptyState, JuIconButton, JuInput, JuLoading,
    JuOverflowText, JuPagination, JuRadioGroup, JuSearchInput, JuSelect,
    JuSeparator, JuStatusBar, JuSwitch, JuTabs, JuText, JuTextarea, JuToast,
    JuToolbar, JuTooltip, ValidationIndicator, type ValidationLevel,
} from "../../components/ju";
import { validationIndicatorDefinitions } from "../../components/ju/validation-indicator-definitions";
import { ShowcaseExample } from "./ShowcaseExample";

export function ButtonExamples() {
    return <>
        <ShowcaseExample title="主要、次要、描边与轻量操作" description="使用不同视觉权重区分操作优先级。">
            <div className="showcase-focus-actions">
                <JuButton>主要操作</JuButton>
                <JuButton variant="secondary">次要操作</JuButton>
                <JuButton variant="outline">描边操作</JuButton>
                <JuButton variant="ghost">轻量操作</JuButton>
            </div>
        </ShowcaseExample>
        <ShowcaseExample title="尺寸与图标" description="按布局选择尺寸，图标可补充文字含义。">
            <div className="showcase-focus-actions">
                <JuButton size="compact" variant="outline"><Save size={16} aria-hidden="true" />保存</JuButton>
                <JuButton><Plus size={16} aria-hidden="true" />新增</JuButton>
                <JuButton size="large">大尺寸</JuButton>
            </div>
        </ShowcaseExample>
        <ShowcaseExample title="危险、禁用与加载" description="危险操作用高风险样式；禁用和加载时不响应重复操作。">
            <div className="showcase-focus-actions">
                <JuButton variant="destructive">删除</JuButton>
                <JuButton disabled>不可用</JuButton>
                <JuButton loading>正在处理</JuButton>
            </div>
        </ShowcaseExample>
    </>;
}

export function IconButtonExamples() {
    const [action, setAction] = useState("");
    return <>
        <ShowcaseExample title="图标与可访问名称" description="没有可见文本时，用 label 明确操作含义。">
            <div className="showcase-focus-actions">
                <JuIconButton label="新增" onClick={() => setAction("新增")}><Plus size={16} aria-hidden="true" /></JuIconButton>
                <JuIconButton label="保存（不可用）" disabled><Save size={16} aria-hidden="true" /></JuIconButton>
            </div>
        </ShowcaseExample>
        <ShowcaseExample title="作为菜单触发器" description="使用紧凑尺寸收纳次要操作，点击或用键盘选择菜单项。">
            <div className="showcase-menu-example">
                <DropdownMenu.Root>
                    <DropdownMenu.Trigger asChild>
                        <JuIconButton label="更多操作" size="compact"><Ellipsis size={16} aria-hidden="true" /></JuIconButton>
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Portal>
                        <DropdownMenu.Content className="showcase-action-menu" sideOffset={4} align="start">
                            {["编辑", "复制", "删除"].map((item) => (
                                <DropdownMenu.Item className="showcase-action-menu-item" key={item} onSelect={() => setAction(item)}>
                                    {item}
                                </DropdownMenu.Item>
                            ))}
                        </DropdownMenu.Content>
                    </DropdownMenu.Portal>
                </DropdownMenu.Root>
                <span className="showcase-menu-result" role="status">{action ? `示例操作：${action}` : ""}</span>
            </div>
        </ShowcaseExample>
    </>;
}

export function BadgeExamples() {
    return <ShowcaseExample title="状态与强调程度" description="通知状态和严重程度可用颜色配合明确的文字说明。">
        <div className="showcase-focus-actions">
            <JuBadge>中性</JuBadge><JuBadge variant="muted">弱强调</JuBadge>
            <JuBadge variant="success">成功</JuBadge><JuBadge variant="warning">提醒</JuBadge>
            <JuBadge variant="destructive">错误</JuBadge>
        </div>
    </ShowcaseExample>;
}

export function TextExamples() {
    return <ShowcaseExample title="普通文本与样式继承" description="文本组件继承周围的文字样式，可作为行内内容使用。">
        <div><JuText>普通文本</JuText>，与其余正文在同一行。</div>
        <span className="showcase-menu-result"><JuText>继承次要文字颜色与字号</JuText></span>
        <strong><JuText>继承强调字重</JuText></strong>
    </ShowcaseExample>;
}

export function InputExamples() {
    return <>
        <ShowcaseExample title="普通输入" description="输入单行文字；字段的补充说明可从提示图标查看。">
            <JuInput label="名称" placeholder="输入名称" hint="名称仅用于本地显示" />
        </ShowcaseExample>
        <ShowcaseExample title="必填输入" code="required" description="用于提交前必须填值的字段。">
            <JuInput label="必填输入" placeholder="请输入" required />
        </ShowcaseExample>
        <ShowcaseExample title="只读输入" code="readOnly" description="浅色底和标签旁的「只读」标记表示内容可选择和复制，但不能修改。">
            <JuInput label="应用名称" value="JuJu Desktop" readOnly />
        </ShowcaseExample>
        <ShowcaseExample title="禁用输入" code="disabled" description="字段不可交互，也不进入 Tab 顺序。">
            <JuInput label="禁用输入" placeholder="不可编辑" disabled />
        </ShowcaseExample>
        <ShowcaseExample title="警告提示" code="warning" description="提示用户留意当前输入，仍使用主题焦点颜色。">
            <JuInput label="警告示例" defaultValue="即将达到限制" warning="接近长度上限" />
        </ShowcaseExample>
        <ShowcaseExample title="错误提示" code="error" description="标记需要修正的输入，聚焦时使用错误色轮廓。">
            <JuInput label="错误示例" defaultValue="字段有错误" error="请检查该字段" />
        </ShowcaseExample>
        <ShowcaseExample title="成功提示" code="success" description="说明当前输入已通过校验。">
            <JuInput label="成功示例" defaultValue="有效值" success="字段已通过校验" />
        </ShowcaseExample>
    </>;
}

export function ValidationIndicatorExamples() {
    return (Object.keys(validationIndicatorDefinitions) as ValidationLevel[]).map((level) => {
        const { label, description } = validationIndicatorDefinitions[level];
        return <ShowcaseExample key={level} title={label} code={level} description={description}>
            <ValidationIndicator fieldId={`showcase-indicator-${level}`} messages={[{ level, text: description }]} />
        </ShowcaseExample>;
    });
}

export function SelectExamples() {
    const [value, setValue] = useState("general");
    return <>
        <ShowcaseExample title="单选" description="用鼠标或方向键从选项列表中选择一项。">
            <JuSelect label="工具分类" value={value} onValueChange={setValue}
                options={[{ value: "general", label: "通用工具" }, { value: "data", label: "数据工具" }]} />
        </ShowcaseExample>
        <ShowcaseExample title="分组选项" code="groups" description="按类别组织选项，组内仍可单独禁用某项。">
            <JuSelect label="分组选项" placeholder="请选择" groups={[
                { label: "常用工具", options: [{ value: "toto", label: "ToTo" }, { value: "other", label: "不可用选项", disabled: true }] },
                { label: "数据工具", options: [{ value: "json", label: "JSON" }] },
            ]} />
        </ShowcaseExample>
        <ShowcaseExample title="禁用选择器" code="disabled" description="整个选择器不可用，不能打开选项列表。">
            <JuSelect label="禁用选择器" disabled options={[{ value: "a", label: "选项" }]} />
        </ShowcaseExample>
        <ShowcaseExample title="选择错误" code="error" description="列表仍可打开，字段图标说明需要修正的问题。">
            <JuSelect label="无效选择器" error="请选择一个选项" options={[{ value: "a", label: "选项" }]} />
        </ShowcaseExample>
    </>;
}

export function TextareaExamples() {
    return <>
        <ShowcaseExample title="多行输入" description="适用于备注等可换行内容。">
            <JuTextarea label="备注" placeholder="输入备注" rows={3} />
        </ShowcaseExample>
        <ShowcaseExample title="只读内容" code="readOnly" description="保留换行格式，允许查看和复制。">
            <JuTextarea label="已保存备注" value={"第一行\n第二行"} rows={2} readOnly />
        </ShowcaseExample>
        <ShowcaseExample title="校验错误" code="error" description="通过字段图标说明待补充的内容。">
            <JuTextarea label="补充说明" rows={2} error="请填写说明。" />
        </ShowcaseExample>
    </>;
}

export function CheckboxExamples() {
    return <>
        <ShowcaseExample title="默认选中" code="defaultChecked" description="初始已选中，点击标签或按空格键可取消。">
            <JuCheckbox label="订阅本地提醒" defaultChecked />
        </ShowcaseExample>
        <ShowcaseExample title="默认未选中" description="初始为空，点击标签可选中。">
            <JuCheckbox label="未选中" description="可点击标签切换。" />
        </ShowcaseExample>
        <ShowcaseExample title="部分选中" code={'checked="indeterminate"'} description="用于汇总一组子项，其中只有部分已选。">
            <JuCheckbox label="部分选中" checked="indeterminate" />
        </ShowcaseExample>
        <ShowcaseExample title="禁用勾选" code="disabled" description="状态不可修改，也不进入 Tab 顺序。">
            <JuCheckbox label="禁用勾选" disabled />
        </ShowcaseExample>
        <ShowcaseExample title="未满足校验" code="error" description="用于用户需要确认同意才能继续的场景。">
            <JuCheckbox label="需要同意" error="请先同意。" />
        </ShowcaseExample>
    </>;
}

export function SwitchExamples() {
    return <>
        <ShowcaseExample title="立即切换" description="点击开关或按空格键，即可切换状态。">
            <JuSwitch label="启用通知" />
        </ShowcaseExample>
        <ShowcaseExample title="默认开启" code="defaultChecked" description="初始为开启状态，可继续切换。">
            <JuSwitch label="默认开启" defaultChecked description="切换后立即生效。" />
        </ShowcaseExample>
        <ShowcaseExample title="禁用开关" code="disabled" description="当前设置不可修改，只展示状态。">
            <JuSwitch label="禁用开关" disabled />
        </ShowcaseExample>
        <ShowcaseExample title="设置错误" code="error" description="通过字段图标说明开启前需要完成的设置。">
            <JuSwitch label="无效开关" error="请先完成设置。" />
        </ShowcaseExample>
    </>;
}

export function RadioGroupExamples() {
    const [mode, setMode] = useState("desktop");
    return <ShowcaseExample title="互斥选择" description="同一组只能选择一项，可使用方向键移动焦点并选择。">
        <JuRadioGroup label="工作环境" value={mode} onValueChange={setMode} options={[
            { value: "desktop", label: "桌面" },
            { value: "portable", label: "便携" },
        ]} />
    </ShowcaseExample>;
}

interface DemoRow {
    name: string;
    category: string;
    status: "ready" | "planned";
}

const rows: DemoRow[] = [
    { name: "JuJu 设计系统", category: "基础能力", status: "ready" },
    { name: "ToTo 提醒", category: "工具", status: "planned" },
    { name: "JSON 文档", category: "工具", status: "planned" },
];

const columns: JuColumn<DemoRow>[] = [
    { id: "name", header: "名称", cell: (row) => row.name },
    { id: "category", header: "分类", cell: (row) => row.category },
    { id: "status", header: "状态", cell: (row) => (
        <JuBadge variant={row.status === "ready" ? "success" : "muted"}>{row.status === "ready" ? "可用" : "计划中"}</JuBadge>
    ) },
];

export function SearchInputExamples() {
    const [query, setQuery] = useState("");
    const [clearable, setClearable] = useState("示例关键词");
    const filtered = rows.filter((row) => row.name.toLowerCase().includes(query.trim().toLowerCase()));
    return <>
        <ShowcaseExample title="即时过滤" description="输入名称即时过滤下方表格。" wide>
            <JuSearchInput label="过滤表格" value={query} onValueChange={setQuery} placeholder="搜索工具名称" />
            <JuDataTable caption="搜索结果" columns={columns} data={filtered} getRowId={(row) => row.name} emptyMessage="没有匹配结果" />
        </ShowcaseExample>
        <ShowcaseExample title="一键清除" description="输入非空时显示清除按钮，点击后可重新输入。">
            <JuSearchInput label="清除搜索词" value={clearable} onValueChange={setClearable} />
        </ShowcaseExample>
    </>;
}

export function DataTableExamples() {
    const [selected, setSelected] = useState<string | null>(null);
    return <>
        <ShowcaseExample title="自定义列" description="状态列在单元格中渲染徽标，其他列显示普通文本。" wide>
            <JuDataTable caption="自定义列表格" columns={columns} data={rows} getRowId={(row) => row.name} />
        </ShowcaseExample>
        <ShowcaseExample title="行选择" description="点击一行选中它，并显示当前选中的记录。" wide>
            <JuDataTable columns={columns} data={rows} getRowId={(row) => row.name}
                selectedRowId={selected} onRowClick={(row) => setSelected(row.name)} />
            <output>选中行：{selected ?? "未选择"}</output>
        </ShowcaseExample>
        <ShowcaseExample title="空表格" description="没有数据时保留表头，并使用指定的空状态文本。" wide>
            <JuDataTable caption="空表格" columns={columns} data={[]} getRowId={(row) => row.name} emptyMessage="暂无可用工具" />
        </ShowcaseExample>
    </>;
}

export function OverflowTextExamples() {
    return <>
        <ShowcaseExample title="未截断文本" description="宽度足够时完整显示短文本。">
            <div className="overflow-demo-width"><JuOverflowText text="简短内容" /></div>
        </ShowcaseExample>
        <ShowcaseExample title="长文本" description="内容超出宽度时截断，可展开或复制全文。">
            <div className="overflow-demo-width"><JuOverflowText text="这是超出单元格宽度的长文本，可以展开查看和复制完整内容。" /></div>
        </ShowcaseExample>
        <ShowcaseExample title="长链接" description="没有空格的长文本也会截断，可复制完整链接。">
            <div className="overflow-demo-width"><JuOverflowText text="https://example.com/design-system/components/overflow-text?source=workbench" /></div>
        </ShowcaseExample>
        <ShowcaseExample title="在表格中使用" description="不增加列宽，也能从单元格展开查看完整备注。" wide>
            <JuDataTable caption="溢出文本示例表格" columns={[
                { id: "name", header: "事项", cell: (row) => row.name },
                { id: "notes", header: "备注", cell: (row) => <div className="overflow-demo-width"><JuOverflowText text={row.notes} /></div> },
            ]} data={[{ name: "示例事项", notes: "表格列宽有限时，完整内容仍可展开查看并复制。" }]} getRowId={(row) => row.name} />
        </ShowcaseExample>
    </>;
}

export function PaginationExamples() {
    const [page, setPage] = useState(1);
    return <>
        <ShowcaseExample title="多页数据" description="试用上一页和下一页，并观察当前页码及首尾边界。">
            <JuPagination page={page} pageCount={12} onPageChange={setPage} />
        </ShowcaseExample>
        <ShowcaseExample title="单页数据" description="没有其他页可切换。">
            <JuPagination page={1} pageCount={1} onPageChange={setPage} />
        </ShowcaseExample>
    </>;
}

export function EmptyStateExamples() {
    return <>
        <ShowcaseExample title="首次打开或无数据" description="说明为什么当前区域没有内容。">
            <JuEmptyState title="暂无文档" description="新建或导入文档后，文件会显示在这里。" />
        </ShowcaseExample>
        <ShowcaseExample title="搜索没有结果" description="引导用户调整查找条件。">
            <JuEmptyState title="没有匹配结果" description="试试不同的关键词。" />
        </ShowcaseExample>
    </>;
}

export function DialogExamples() {
    return <ShowcaseExample title="对话框与焦点" description="打开后试用键盘或关闭按钮；焦点会回到触发控件。">
        <JuDialog title="示例弹窗" description="弹窗尺寸、遮罩和焦点行为由公共组件统一管理。"
            trigger={<JuButton variant="outline">打开弹窗</JuButton>}
            footer={<JuDialogClose><JuButton>完成</JuButton></JuDialogClose>}>
            <p className="dialog-copy">这是 JuDialog 的真实工作示例。</p>
        </JuDialog>
    </ShowcaseExample>;
}

export function ConfirmDialogExamples() {
    return <>
        <ShowcaseExample title="普通确认" description="在继续某项操作之前确认意图。">
            <JuConfirmDialog title="确认继续" description="点击确认或取消，查看两种操作如何关闭对话框。"
                trigger={<JuButton variant="outline">继续</JuButton>} onConfirm={() => undefined} />
        </ShowcaseExample>
        <ShowcaseExample title="危险操作" description="使用危险样式强调须谨慎确认的操作。">
            <JuConfirmDialog title="确认清空" description="此示例展示清空前的确认，不会删除数据。"
                trigger={<JuButton variant="destructive">确认清空</JuButton>} confirmLabel="清空"
                destructive onConfirm={() => undefined} />
        </ShowcaseExample>
    </>;
}

export function ToastExamples() {
    const timer = useRef<number | undefined>(undefined);
    const [notification, setNotification] = useState<"completion" | "save" | null>(null);
    useEffect(() => () => window.clearTimeout(timer.current), []);

    function show(next: "completion" | "save") {
        window.clearTimeout(timer.current);
        setNotification(next);
        timer.current = window.setTimeout(() => setNotification(null), 2500);
    }

    return <>
        <ShowcaseExample title="完成通知" description="操作结束后短暂显示结果，然后自动关闭。">
            <JuButton variant="secondary" onClick={() => show("completion")}>显示通知</JuButton>
            {notification === "completion" && <JuToast>操作已完成</JuToast>}
        </ShowcaseExample>
        <ShowcaseExample title="保存通知" description="显示具体的保存结果；再次触发会重新计时。">
            <JuButton variant="outline" onClick={() => show("save")}>显示保存结果</JuButton>
            {notification === "save" && <JuToast>已保存示例设置</JuToast>}
        </ShowcaseExample>
    </>;
}

export function LoadingExamples() {
    return <>
        <ShowcaseExample title="组件初始化" description="明确告知用户正在读取组件。">
            <JuLoading label="正在读取组件" />
        </ShowcaseExample>
        <ShowcaseExample title="载入结果" description="等待数据时，使用针对当前任务的描述。">
            <JuLoading label="正在载入结果" />
        </ShowcaseExample>
    </>;
}

export function TooltipExamples() {
    return <>
        <ShowcaseExample title="上方提示" code={'side="top"'} description="鼠标悬停或用 Tab 聚焦，在控件上方显示说明。">
            <JuTooltip content="保存当前内容" side="top"><JuButton variant="outline">上方提示</JuButton></JuTooltip>
        </ShowcaseExample>
        <ShowcaseExample title="下方提示" code={'side="bottom"'} description="提示出现在控件下方，适合上方空间受限的布局。">
            <JuTooltip content="查看已保存记录" side="bottom"><JuButton variant="outline">下方提示</JuButton></JuTooltip>
        </ShowcaseExample>
    </>;
}

export function TabsExamples() {
    return <ShowcaseExample title="相关面板切换" description="使用鼠标或方向键在标签间切换。">
        <JuTabs label="示例标签页" tabs={[
            { id: "overview", label: "概览", content: <p>显示当前任务的摘要。</p> },
            { id: "details", label: "详情", content: <p>显示任务详细信息。</p> },
            { id: "history", label: "历史", content: <p>显示最近的变更记录。</p> },
        ]} />
    </ShowcaseExample>;
}

export function SeparatorExamples() {
    return <ShowcaseExample title="区分内容区域" description="使用分隔线隔开相邻但不同的内容。">
        <span>上方内容</span><JuSeparator /><span>下方内容</span>
    </ShowcaseExample>;
}

export function ToolbarExamples() {
    return <ShowcaseExample title="操作与状态布局" description="用伸缩空白把状态和操作集中在同一工具栏的不同位置。" wide>
        <JuToolbar>
            <span className="toolbar-label">连接管理</span><span className="toolbar-spacer" />
            <JuBadge variant="success">已连接</JuBadge><JuButton variant="outline">操作</JuButton>
        </JuToolbar>
    </ShowcaseExample>;
}

export function StatusBarExamples() {
    return <ShowcaseExample title="左右状态区域" description="展示当前处理状态和辅助信息。" wide>
        <JuStatusBar><span>就绪</span><span className="toolbar-spacer" /><span>3 项记录</span></JuStatusBar>
    </ShowcaseExample>;
}
