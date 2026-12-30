import showcase from "./showcase.module.css";
import { useEffect, useRef, useState } from "react";
import { writeClipboardText } from "../../sdk/system/clipboard";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { LayerPortal } from "../../components/ui/layer-portal";
import { useTimeContext } from "../../components/date-time/time-context";
import { Plus, Save } from "lucide-react";
import {
    JuAccordion, JuBadge, JuActionIcon, JuButton, JuSplitButton, JuCheckbox, JuConfirmDialog,
    JuContextMenu, JuDatePicker, JuDateRangePicker, JuDialog, JuDialogClose, JuDragHandle, JuEmptyState, JuIconButton, JuInput, JuList, JuLoading,
    JuOverflowText, JuPagination, JuRadioGroup, JuRevealText, JuSelect,
    JuSeparator, JuSlider, JuStatusBar, JuSwitch, JuTabs, JuText, JuTextarea, JuToast,
    JuToolbar, JuTooltip, JuMessageIcon, JuScrollArea, JuWindowControls, type ValidationLevel,
} from "../../components/ju";
import { messageIconDefinitions } from "../../components/ju/message-icon-definitions";
import { actionIconDefinitions, type ActionIconName } from "../../components/ju/action-icon-definitions";
import { ShowcaseExample } from "./ShowcaseExample";

const accordionQuestions = [
    ["手风琴适合展示什么？", "当内容较多时，先列出各组标题，让读者只展开感兴趣的部分。常见问题、设置项和文件清单都适合这样展示。"],
    ["可以同时展开多项吗？", "可以。这里一次只展开一个答案，下方的配送说明可以同时展开多项。"],
    ["如何用键盘操作？", "按 Tab 将焦点移到问题标题，再按 Enter 或空格键展开。再次按下即可收起。"],
];

export function WindowControlsExamples() {
    const [maximized, setMaximized] = useState(false);
    const [action, setAction] = useState("点击按钮查看操作");
    return <>
        <ShowcaseExample title="完整窗口" description="试用最小化、最大化、恢复与关闭。示例仅切换预览状态，不操作工作台。">
            <div className="titlebar">
                <span role="status">{action}</span>
                <JuWindowControls maximized={maximized} onMinimize={() => setAction("最小化")}
                    onToggleMaximize={() => { setAction(maximized ? "恢复窗口" : "最大化"); setMaximized(!maximized); }}
                    onClose={() => setAction("关闭")} />
            </div>
        </ShowcaseExample>
        <ShowcaseExample title="固定尺寸窗口" description="仅提供关闭操作时，按钮仍位于标题栏最右侧。">
            <div className="titlebar">
                <span>固定尺寸</span>
                <JuWindowControls onClose={() => setAction("关闭固定尺寸窗口")} />
            </div>
        </ShowcaseExample>
    </>;
}

export function AccordionExamples() {
    const [active, setActive] = useState<number | null>(0);
    const [shipping, setShipping] = useState(true);
    const [delivery, setDelivery] = useState(true);
    return <>
        <ShowcaseExample title="常见问题 · 单项展开" description="点击另一个问题，当前答案会自动收起。再次点击已展开的标题，可以收起全部答案。">
            <div className={showcase.accordion}>
                {accordionQuestions.map(([question, answer], index) =>
                    <JuAccordion key={question} heading={question} open={active === index}
                        onOpenChange={open => setActive(open ? index : null)}>
                        <p>{answer}</p>
                    </JuAccordion>)}
            </div>
        </ShowcaseExample>
        <ShowcaseExample title="配送说明 · 多项展开" description="两项可以同时展开。点击「发货时间」将它收起，「送达时间」仍保持展开。">
            <div className={showcase.accordion}>
                <JuAccordion heading="发货时间" open={shipping} onOpenChange={setShipping}>
                    <p>工作日 16:00 前付款的订单当天发货，其他订单在下一个工作日发货。</p>
                </JuAccordion>
                <JuAccordion heading="送达时间" open={delivery} onOpenChange={setDelivery}>
                    <p>发货后，同城通常次日送达，跨省配送预计需要 2～4 天。</p>
                </JuAccordion>
            </div>
        </ShowcaseExample>
    </>;
}

export function RevealTextExamples() {
    return <ShowcaseExample title="点击查看原文" description="点击星号或按 Enter、空格显示原文。显示后可以选中复制。">
        <JuRevealText label="示例密码" value="demo-password" />
    </ShowcaseExample>;
}

export function SliderExamples() {
    const [volume, setVolume] = useState(60);
    const formatPercent = (value: number) => `${value}%`;

    return <>
        <ShowcaseExample title="可编辑滑块" description="点击或拖动轨道，或者用 Tab 聚焦后按方向键调整。Home 和 End 跳到两端。">
            <JuSlider label="音量" min={0} max={100} step={5} value={volume}
                formatValue={formatPercent} onValueChange={setVolume} />
        </ShowcaseExample>
        <ShowcaseExample title="只读滑块" description="以静态刻度展示同一个值，并标记为只读。它不会进入 Tab 顺序。">
            <JuSlider label="当前音量" min={0} max={100} value={volume} formatValue={formatPercent} readOnly />
        </ShowcaseExample>
    </>;
}

export function ButtonExamples() {
    const [result, setResult] = useState("请选择操作");
    return <>
        <ShowcaseExample title="主要、次要、描边与轻量操作" description="使用不同视觉权重区分操作优先级。">
            <div className={showcase.focusActions}>
                <JuButton>主要操作</JuButton>
                <JuButton variant="secondary">次要操作</JuButton>
                <JuButton variant="outline">描边操作</JuButton>
                <JuButton variant="ghost">轻量操作</JuButton>
            </div>
        </ShowcaseExample>
        <ShowcaseExample title="尺寸与图标" description="按布局选择尺寸，图标可补充文字含义。">
            <div className={showcase.focusActions}>
                <JuButton size="compact" variant="outline"><Save className="ju-icon" aria-hidden="true" />保存</JuButton>
                <JuButton><Plus className="ju-icon" aria-hidden="true" />新增</JuButton>
                <JuButton size="large">大尺寸</JuButton>
            </div>
        </ShowcaseExample>
        <ShowcaseExample title="分裂按钮" description="左侧执行默认操作，右侧展开同组操作。">
            <div className={showcase.focusActions}>
                <JuSplitButton label="保存" icon={<Save className="ju-icon" />}
                    primary={{ label: "保存", onClick: () => setResult("已保存") }}
                    alternatives={[{ label: "另存为", onClick: () => setResult("已选择另存为") }]} />
                <span role="status">{result}</span>
            </div>
        </ShowcaseExample>
        <ShowcaseExample title="危险、禁用与加载" description="危险操作用高风险样式；禁用和加载时不响应重复操作。">
            <div className={showcase.focusActions}>
                <JuButton variant="destructive">删除</JuButton>
                <JuButton disabled>不可用</JuButton>
                <JuButton loading>正在处理</JuButton>
            </div>
        </ShowcaseExample>
    </>;
}

export function ActionIconExamples() {
    return <ShowcaseExample wide title="操作图标一览" code={'<JuActionIcon name="add" />'}
        description="图标按实际尺寸展示。下方英文标识对应组件的 name 属性。">
        <ul className={showcase.actionIcons}>
            {(Object.keys(actionIconDefinitions) as ActionIconName[]).map(name =>
                <li key={name}>
                    <JuActionIcon name={name} />
                    <span>{actionIconDefinitions[name].label}</span>
                    <code>{name}</code>
                </li>)}
        </ul>
    </ShowcaseExample>;
}

export function DragHandleExamples() {
    const [items, setItems] = useState(["昵称", "账号", "备注"]);
    const move = (from: number, to: number) => {
        if (from === to || !items[to]) return;
        const next = [...items];
        next.splice(from, 1);
        next.splice(to, 0, items[from]);
        setItems(next);
    };
    return <>
        <ShowcaseExample title="拖动排序" description="拖动手柄到另一行松开，或聚焦手柄后按上下方向键。">
            {items.map((item, index) => <div key={item} className={showcase.focusActions} data-sort-index={index}>
                <JuDragHandle label={`调整${item}顺序`}
                    onPointerDown={e => {
                        if (e.isPrimary && e.button === 0) e.currentTarget.setPointerCapture(e.pointerId);
                    }}
                    onPointerUp={e => {
                        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
                        const row = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-sort-index]");
                        if (row) move(index, Number(row.dataset.sortIndex));
                    }}
                    onKeyDown={e => {
                        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
                        e.preventDefault();
                        move(index, index + (e.key === "ArrowUp" ? -1 : 1));
                    }} />
                {item}
            </div>)}
        </ShowcaseExample>
        <ShowcaseExample title="紧凑尺寸" description="保存期间可以暂时禁用排序。">
            <JuDragHandle size="compact" disabled label="排序不可用" />
        </ShowcaseExample>
    </>;
}

export function IconButtonExamples() {
    const [action, setAction] = useState("");
    return <>
        <ShowcaseExample title="图标与可访问名称" description="没有可见文本时，用 label 明确操作含义。">
            <div className={showcase.focusActions}>
                <JuIconButton label="新增" onClick={() => setAction("新增")}><JuActionIcon name="add" /></JuIconButton>
                <JuIconButton label="保存（不可用）" disabled><JuActionIcon name="save" /></JuIconButton>
            </div>
        </ShowcaseExample>
        <ShowcaseExample title="作为菜单触发器" description="使用紧凑尺寸收纳次要操作，点击或用键盘选择菜单项。">
            <div className={showcase.menuExample}>
                <DropdownMenu.Root>
                    <DropdownMenu.Trigger asChild>
                        <JuIconButton label="更多操作" size="compact"><JuActionIcon name="more" /></JuIconButton>
                    </DropdownMenu.Trigger>
                    <LayerPortal portal={DropdownMenu.Portal}>
                        <DropdownMenu.Content data-juju-layer="popup" className={showcase.actionMenu} sideOffset={4} align="start">
                            {["编辑", "复制", "删除"].map((item) => (
                                <DropdownMenu.Item className={showcase.actionMenuItem} key={item} onSelect={() => setAction(item)}>
                                    {item}
                                </DropdownMenu.Item>
                            ))}
                        </DropdownMenu.Content>
                    </LayerPortal>
                </DropdownMenu.Root>
                <span className={showcase.menuResult} role="status">{action ? `示例操作：${action}` : ""}</span>
            </div>
        </ShowcaseExample>
    </>;
}

export function BadgeExamples() {
    return <ShowcaseExample title="状态与强调程度" description="通知状态和严重程度可用颜色配合明确的文字说明。">
        <div className={showcase.focusActions}>
            <JuBadge>中性</JuBadge><JuBadge variant="muted">弱强调</JuBadge>
            <JuBadge variant="success">成功</JuBadge><JuBadge variant="warning">提醒</JuBadge>
            <JuBadge variant="destructive">错误</JuBadge>
        </div>
    </ShowcaseExample>;
}

export function TextExamples() {
    return <ShowcaseExample title="普通文本与样式继承" description="文本组件继承周围的文字样式，可作为行内内容使用。">
        <div><JuText>普通文本</JuText>，与其余正文在同一行。</div>
        <span className={showcase.menuResult}><JuText>继承次要文字颜色与字号</JuText></span>
        <strong><JuText>继承强调字重</JuText></strong>
    </ShowcaseExample>;
}

export function InputExamples() {
    const [text, setText] = useState("示例文本");
    return <>
        <ShowcaseExample title="普通输入" description="输入单行文字；字段的补充说明可从提示图标查看。">
            <JuInput label="名称" placeholder="输入名称" hint="名称仅用于本地显示" />
        </ShowcaseExample>
        <ShowcaseExample title="必填输入" code="required" description="用于提交前必须填值的字段。">
            <JuInput label="必填输入" placeholder="请输入" required />
        </ShowcaseExample>
        <ShowcaseExample title="清空输入" code="onClear" description="悬停或聚焦时显示与日期选择器相同的清空按钮。清空后焦点回到输入框。">
            <JuInput label="可清空输入" value={text} onChange={(event) => setText(event.target.value)}
                onClear={text ? () => setText("") : undefined} />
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

export function MessageIconExamples() {
    return (Object.keys(messageIconDefinitions) as ValidationLevel[]).map((level) => {
        const { label, description } = messageIconDefinitions[level];
        return <ShowcaseExample key={level} title={label} code={level} description={description}>
            <JuMessageIcon fieldId={`showcase-message-${level}`} messages={[{ level, text: description }]} />
        </ShowcaseExample>;
    });
}

export function ScrollAreaExamples() {
    return <ShowcaseExample title="双向滚动" description="悬停显示滚动条，拖动滑块或点击轨道浏览内容。" wide>
        <JuScrollArea className={showcase.scrollExample} label="滚动示例" tabIndex={0}>
            {Array.from({ length: 12 }, (_, row) => <div key={row}>
                {Array.from({ length: 10 }, (_, column) => <span key={column}>第 {row + 1} 行 · 第 {column + 1} 列</span>)}
            </div>)}
        </JuScrollArea>
    </ShowcaseExample>;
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
        <ShowcaseExample title="预置颜色" code="options[].swatch" description="选项和当前值同时显示色块与名称。">
            <JuSelect label="颜色" defaultValue="teal" options={[
                { value: "teal", label: "青竹", swatch: "#168578" },
                { value: "blue", label: "海蓝", swatch: "#2563eb" },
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

export function OverflowTextExamples() {
    return <>
        <ShowcaseExample title="未截断文本" description="宽度足够时完整显示短文本。">
            <div className={showcase.overflowDemoWidth}><JuOverflowText text="简短内容" /></div>
        </ShowcaseExample>
        <ShowcaseExample title="长文本" description="内容超出宽度时截断，可展开或复制全文。">
            <div className={showcase.overflowDemoWidth}><JuOverflowText text="这是超出单元格宽度的长文本，可以展开查看和复制完整内容。" /></div>
        </ShowcaseExample>
        <ShowcaseExample title="长链接" code="copyText" description="可指定复制全文时使用的剪贴板写入函数。">
            <div className={showcase.overflowDemoWidth}><JuOverflowText copyText={writeClipboardText} text="https://example.com/design-system/components/overflow-text?source=workbench" /></div>
        </ShowcaseExample>
        <ShowcaseExample title="在表格中使用" description="不增加列宽，也能从单元格展开查看完整备注。" wide>
            <JuList label="溢出文本示例表格" columns={[
                { key: "name", title: "事项", width: 110 },
                { key: "notes", title: "备注", render: row => <div className={showcase.overflowDemoWidth}><JuOverflowText text={row.notes} /></div> },
            ]} rows={[{ name: "示例事项", notes: "表格列宽有限时，完整内容仍可展开查看并复制。" }]} rowKey="name" />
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

function NestedDialogFields() {
    const time = useTimeContext();
    const [notice, setNotice] = useState("");
    useEffect(() => {
        if (!notice) return;
        const timer = setTimeout(() => setNotice(""), 3000);
        return () => clearTimeout(timer);
    }, [notice]);

    return <div className={showcase.dialogFields}>
        <JuSelect label="提醒方式" defaultValue="once" options={[
            { value: "once", label: "仅一次" }, { value: "daily", label: "每天" },
        ]} />
        <JuDatePicker {...time} label="提醒日期" defaultValue={null} />
        <JuDateRangePicker {...time} label="有效日期" />
        <div className={showcase.focusActions}>
            <JuContextMenu trigger="click" actions={[{ label: "预览提醒", onClick: () => setNotice("提醒预览") }]}>
                <JuButton variant="outline">提醒操作</JuButton>
            </JuContextMenu>
            <JuTooltip content="仅作演示，不会发送提醒">
                <JuButton variant="outline" onClick={() => setNotice("已显示窗口通知")}>显示通知</JuButton>
            </JuTooltip>
            <JuDialog title="确认提醒" trigger={<JuButton>打开子对话框</JuButton>}
                footer={<JuDialogClose><JuButton>返回</JuButton></JuDialogClose>}>
                <JuSelect label="确认选项" options={[{ value: "save", label: "保存提醒" }, { value: "skip", label: "暂不保存" }]} />
            </JuDialog>
        </div>
        {notice && <JuToast>{notice}</JuToast>}
    </div>;
}

export function DialogExamples() {
    return <>
        <ShowcaseExample title="对话框与焦点" description="打开后试用键盘或关闭按钮；焦点会回到触发控件。">
            <JuDialog title="示例弹窗" description="弹窗尺寸、遮罩和焦点行为由公共组件统一管理。"
                trigger={<JuButton variant="outline">打开弹窗</JuButton>}
                footer={<JuDialogClose><JuButton>完成</JuButton></JuDialogClose>}>
                <p className={showcase.dialogCopy}>这是 JuDialog 的真实工作示例。</p>
            </JuDialog>
        </ShowcaseExample>
        <ShowcaseExample title="嵌套浮层" description="试用日期、菜单和通知。打开子对话框后展开选项，连续按 Esc，观察每次关闭一层及焦点返回的位置。">
            <JuDialog title="提醒设置" trigger={<JuButton variant="outline">打开嵌套示例</JuButton>}
                footer={<JuDialogClose><JuButton>完成</JuButton></JuDialogClose>}>
                <NestedDialogFields />
            </JuDialog>
        </ShowcaseExample>
        <ShowcaseExample title="长内容弹窗" description="缩小窗口或用 Tab 切换字段，观察标题和底部按钮的位置。">
            <JuDialog title="编辑列表列名" trigger={<JuButton variant="outline">打开长内容弹窗</JuButton>}
                footer={<JuDialogClose><JuButton>完成</JuButton></JuDialogClose>}>
                <div className={showcase.dialogFields}>
                    {Array.from({ length: 24 }, (_, i) => <JuInput key={i} label={`第 ${i + 1} 列`} defaultValue={`字段 ${i + 1}`} />)}
                </div>
            </JuDialog>
        </ShowcaseExample>
    </>;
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
