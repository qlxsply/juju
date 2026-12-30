import type { ReactNode } from "react";
import {
    ActionIconExamples, BadgeExamples, ButtonExamples, CheckboxExamples, ConfirmDialogExamples,
    DialogExamples, DragHandleExamples, EmptyStateExamples, IconButtonExamples, InputExamples,
    LoadingExamples, OverflowTextExamples, PaginationExamples, RadioGroupExamples,
    AccordionExamples, SelectExamples, SeparatorExamples, SliderExamples, StatusBarExamples, SwitchExamples,
    TabsExamples, TextExamples, TextareaExamples, ToastExamples, ToolbarExamples,
    TooltipExamples, MessageIconExamples, RevealTextExamples, ScrollAreaExamples, WindowControlsExamples,
} from "./ComponentExamples";
import {
    DatePickerExamples, DateRangePickerExamples, DateTimePickerExamples,
    PresetDateRangePickerExamples, RelativeTimeExamples, TimePickerExamples,
} from "./DateTimeExamples";
import { ListDemo, ListPanelExamples } from "./ListDemo";
import { ListRowActionsExamples, ListToolbarExamples } from "./ListComponentExamples";
import { ContextMenuExamples, DescriptionsExamples, SplitterExamples, TreeExamples } from "./ExplorerExamples";

interface ComponentGuide {
    name: string;
    source: string;
    implementation?: string;
    capabilities: string[];
}

export interface ShowcasePage {
    id: string;
    title: string;
    content: ReactNode;
    componentGuide?: ComponentGuide;
}

type ComponentPage = ShowcasePage & { componentGuide: ComponentGuide };

export const listPage: ComponentPage = {
    id: "list",
    title: "通用列表",
    content: <ListDemo />,
    componentGuide: {
        name: "JuList",
        source: "src/components/ju/JuList.tsx",
        capabilities: [
            "自定义列宽和单元格内容，支持固定表头、固定最右列和双向覆盖式滚动。",
            "列表接收待显示的数据，无分页；最大高度只限制表格区域，数据较少时自然撑开。",
            "可切换斑马纹或按状态设置行的颜色。",
            "selection 支持受控多选、表头全选与半选。筛选工具栏与列表的组合用法见 JuListPanel。",
        ],
    },
};

export const componentPageGroups: { title: string; pages: ComponentPage[] }[] = [
    {
        title: "基础组件",
        pages: [
            {
                id: "window-controls", title: "窗口控制", content: <WindowControlsExamples />,
                componentGuide: {
                    name: "JuWindowControls", source: "src/components/ju/JuWindowControls.tsx",
                    capabilities: [
                        "统一标题栏右侧的窗口操作，按最小化、最大化或恢复、关闭的顺序排列。",
                        "宿主按窗口声明自动组合按钮，工具通过 WindowActions 添加业务操作。",
                        "图标跟随主题，关闭按钮悬停时使用红色背景，键盘焦点向内绘制。",
                    ],
                },
            },
            {
                id: "button", title: "按钮", content: <ButtonExamples />,
                componentGuide: {
                    name: "JuButton", source: "src/components/ju/JuButton.tsx",
                    capabilities: [
                        "提供主要、次要、描边、轻量、危险等样式，以及紧凑、标准和大尺寸。",
                        "支持文字与图标混排；加载时显示等待指示，并禁用按钮以避免重复触发。",
                    ],
                },
            },
            {
                id: "action-icon", title: "操作图标", content: <ActionIconExamples />,
                componentGuide: {
                    name: "JuActionIcon", source: "src/components/ju/JuActionIcon.tsx",
                    capabilities: [
                        "按名称绘制 SVG，含描边的图案外接矩形为 16 × 16 px，默认继承文字颜色。",
                        "图标本身不响应操作。放入 JuIconButton 或 JuContextMenu 时，由按钮或菜单项提供可访问名称和交互。",
                    ],
                },
            },
            {
                id: "icon-button", title: "图标按钮", content: <IconButtonExamples />,
                componentGuide: {
                    name: "JuIconButton", source: "src/components/ju/JuIconButton.tsx",
                    capabilities: [
                        "用于仅显示图标的操作，必填的 label 为按钮提供可访问名称。",
                        "使用 JuActionIcon，含描边的图案外接矩形为 16 × 16 px。标准和紧凑按钮只改变点击区域。",
                        "支持标准、紧凑尺寸和禁用状态，可用作菜单等弹层的触发器。",
                    ],
                },
            },
            {
                id: "drag-handle", title: "拖动手柄", content: <DragHandleExamples />,
                componentGuide: {
                    name: "JuDragHandle", source: "src/components/ju/JuDragHandle.tsx",
                    capabilities: [
                        "六点手柄提供标准和紧凑两种尺寸，用 label 说明排序对象。",
                        "列表负责捕获指针、计算位置、响应方向键并保存顺序。",
                    ],
                },
            },
            {
                id: "badge", title: "徽标", content: <BadgeExamples />,
                componentGuide: {
                    name: "JuBadge", source: "src/components/ju/JuBadge.tsx",
                    capabilities: [
                        "用短文字标记状态，提供中性、弱强调、成功、警告和危险样式。",
                        "可用于表格单元格、工具栏等紧凑区域。",
                    ],
                },
            },
            {
                id: "text", title: "文本", content: <TextExamples />,
                componentGuide: {
                    name: "JuText", source: "src/components/ju/JuText.tsx",
                    capabilities: [
                        "将内容渲染为行内 span，继承周围的字号、字重和颜色。",
                        "支持原生 span 属性和 ref，可嵌入段落或其他组件。",
                    ],
                },
            },
            {
                id: "reveal-text", title: "点击显示文本", content: <RevealTextExamples />,
                componentGuide: {
                    name: "JuRevealText", source: "src/components/ju/JuRevealText.tsx",
                    capabilities: [
                        "以六个星号代替属性值，点击后显示原文，空值显示为破折号。",
                        "显示后保留普通文本样式，再次点击不会隐藏。重新打开详情时恢复遮挡。",
                    ],
                },
            },
            {
                id: "scroll-area", title: "滚动区域", content: <ScrollAreaExamples />,
                componentGuide: {
                    name: "JuScrollArea", source: "src/components/ju/JuScrollArea.tsx",
                    capabilities: [
                        "在可用宽度或高度不足时滚动内容，覆盖式滚动条不占用布局空间。",
                        "支持滚轮、键盘、点击轨道和拖动滑块，内容或容器变化时自动调整。",
                    ],
                },
            },
            {
                id: "separator", title: "分隔线", content: <SeparatorExamples />,
                componentGuide: {
                    name: "JuSeparator", source: "src/components/ju/JuSeparator.tsx",
                    capabilities: [
                        "在相邻内容之间绘制统一的水平分隔线。",
                        "作为装饰元素，不增加键盘停靠点。",
                    ],
                },
            },
        ],
    },
    {
        title: "表单组件",
        pages: [
            {
                id: "input", title: "文本输入", content: <InputExamples />,
                componentGuide: {
                    name: "JuInput", source: "src/components/ju/JuInput.tsx",
                    capabilities: [
                        "提供带标签的单行输入，支持必填、只读、禁用和原生输入属性。",
                        "通过 JuMessageIcon 展示提示、警告、错误和成功状态。",
                        "传入 onClear 后，悬停或聚焦时显示与日期选择器共用的清空按钮，禁用或只读时隐藏。",
                    ],
                },
            },
            {
                id: "textarea", title: "多行输入", content: <TextareaExamples />,
                componentGuide: {
                    name: "JuTextarea", source: "src/components/ju/JuTextarea.tsx",
                    capabilities: [
                        "编辑多行文本，可用 rows 设置初始行数，也可展示只读内容。",
                        "标签与输入区关联，字段提示和校验消息使用 JuMessageIcon。",
                    ],
                },
            },
            {
                id: "select", title: "选择器", content: <SelectExamples />,
                componentGuide: {
                    name: "JuSelect", source: "src/components/ju/JuSelect.tsx",
                    capabilities: [
                        "从普通或分组的选项列表单选，支持键盘操作、禁用单项或禁用整个选择器。",
                        "支持由 value 控制选中值，或通过 defaultValue 指定初始选项。",
                        "选项可通过 swatch 在名称前展示色块。",
                    ],
                },
            },
            {
                id: "checkbox", title: "勾选框", content: <CheckboxExamples />,
                componentGuide: {
                    name: "JuCheckbox", source: "src/components/ju/JuCheckbox.tsx",
                    capabilities: [
                        "支持选中、未选中和部分选中，可用标签或键盘切换。",
                        "可设置默认状态、由调用方控制状态，或禁用控件并提供字段提示。",
                    ],
                },
            },
            {
                id: "radio-group", title: "单选组", content: <RadioGroupExamples />,
                componentGuide: {
                    name: "JuRadioGroup", source: "src/components/ju/JuRadioGroup.tsx",
                    capabilities: [
                        "将一组选项组织为互斥选择，支持方向键操作和禁用单个选项。",
                        "由调用方通过 value 和 onValueChange 管理所选值。",
                    ],
                },
            },
            {
                id: "switch", title: "开关", content: <SwitchExamples />,
                componentGuide: {
                    name: "JuSwitch", source: "src/components/ju/JuSwitch.tsx",
                    capabilities: [
                        "用于即时切换布尔设置，可由调用方控制状态或设置默认状态。",
                        "支持禁用、键盘操作，以及通过字段提醒图标展示说明和错误。",
                    ],
                },
            },
            {
                id: "message-icon", title: "消息图标", content: <MessageIconExamples />,
                componentGuide: {
                    name: "JuMessageIcon", source: "src/components/ju/JuMessageIcon.tsx",
                    capabilities: [
                        "根据提示、警告、错误和成功消息选择对应图标，多条消息按优先级决定图标样式。",
                        "消息与图标垂直居中，优先在右侧显示，空间不足时移到左侧。",
                        "点击图标查看说明，消息也可通过 aria-describedby 与表单字段关联。",
                    ],
                },
            },
        ],
    },
    {
        title: "日期与时间",
        pages: [
            {
                id: "date-picker", title: "日期选择器", content: <DatePickerExamples />,
                componentGuide: {
                    name: "JuDatePicker", source: "src/components/ju/JuDatePicker.tsx",
                    implementation: "src/components/date-time/AirDateTimePicker.tsx",
                    capabilities: [
                        "通过日历选取或清空单个日期。值为 YYYY-MM-DD 或 null，不包含时间和时区。",
                        "用 min 和 max 限制可选日期，包含边界；可让两个选择器互相限制起止日期。",
                        "支持由调用方控制选中值（value / onChange），或仅设置初始值（defaultValue），也支持只读、禁用和必填。",
                        "根据 now 和 timeZone 确定日历中的今天，按 locale 显示日期，也可用 format 自定义格式。",
                    ],
                },
            },
            {
                id: "time-picker", title: "时间选择器", content: <TimePickerExamples />,
                componentGuide: {
                    name: "JuTimePicker", source: "src/components/ju/JuTimePicker.tsx",
                    implementation: "src/components/date-time/AirDateTimePicker.tsx",
                    capabilities: [
                        "选择或清空单个时分，值为 HH:mm 或 null，不包含日期和时区。",
                        "支持 12 / 24 小时制、可选范围、分钟步长、只读和禁用。",
                    ],
                },
            },
            {
                id: "date-time-picker", title: "日期时间选择器", content: <DateTimePickerExamples />,
                componentGuide: {
                    name: "JuDateTimePicker", source: "src/components/ju/JuDateTimePicker.tsx",
                    implementation: "src/components/date-time/AirDateTimePicker.tsx",
                    capabilities: [
                        "选择日期和时分，以绝对时间保存，并按指定时区和语言地区展示。",
                        "支持时间范围限制，以及夏令时重复时间的拒绝、较早或较晚策略。",
                    ],
                },
            },
            {
                id: "date-range-picker", title: "日期范围", content: <DateRangePickerExamples />,
                componentGuide: {
                    name: "JuDateRangePicker", source: "src/components/ju/JuDateRangePicker.tsx",
                    implementation: "src/components/date-time/DateRangePicker.tsx",
                    capabilities: [
                        "在同一个日历中选取单日或多日，返回 start 和不包含在范围内的 endExclusive。",
                        "支持 min、max 与 disabledDates，禁止选中或跨越被禁用的日期。",
                    ],
                },
            },
            {
                id: "preset-date-range-picker", title: "预设日期范围", content: <PresetDateRangePickerExamples />,
                componentGuide: {
                    name: "JuPresetDateRangePicker", source: "src/components/ju/JuPresetDateRangePicker.tsx",
                    implementation: "src/components/date-time/DateRangePicker.tsx",
                    capabilities: [
                        "按参考时间和时区计算本周、上月等预设，也可在日历中手动选取。",
                        "与日期范围选择器共用范围结构和校验，支持展示当前匹配的预设。",
                    ],
                },
            },
            {
                id: "relative-time", title: "相对时间", content: <RelativeTimeExamples />,
                componentGuide: {
                    name: "JuRelativeTime", source: "src/components/ju/JuRelativeTime.tsx",
                    capabilities: [
                        "根据目标时间与当前时间的差值，显示剩余或逾期时间，支持切换到原始时间。",
                        "由调用方决定状态等级，可设置何时默认显示相对时间。",
                    ],
                },
            },
        ],
    },
    {
        title: "数据展示",
        pages: [
            listPage,
            {
                id: "accordion", title: "手风琴", content: <AccordionExamples />,
                componentGuide: {
                    name: "JuAccordion", source: "src/components/ju/JuAccordion.tsx",
                    capabilities: ["点击标题或按 Enter、空格键展开和收起内容。", "由页面控制各组的 open 状态，可实现单项展开或多项同时展开。"],
                },
            },
            {
                id: "tree", title: "树形导航", content: <TreeExamples />,
                componentGuide: {
                    name: "JuTree", source: "src/components/ju/JuTree.tsx",
                    capabilities: ["支持多级折叠、整行选择和键盘导航。", "首个操作可作为快捷按钮，更多菜单与右键菜单共用操作。"],
                },
            },
            {
                id: "descriptions", title: "属性详情", content: <DescriptionsExamples />,
                componentGuide: {
                    name: "JuDescriptions", source: "src/components/ju/JuDescriptions.tsx",
                    capabilities: ["按标题展示属性和值，根据容器宽度切换一列或两列。", "支持整行展示长文本和自定义属性内容。"],
                },
            },
            {
                id: "list-toolbar", title: "列表工具栏", content: <ListToolbarExamples />,
                componentGuide: {
                    name: "JuListToolbar", source: "src/components/ju/JuListToolbar.tsx",
                    capabilities: [
                        "接收独立的操作区和筛选区；只有一组内容时靠左，两组同时出现时筛选区靠右。",
                        "按传入顺序优先显示常用操作。宽度不足时，其余操作进入更多菜单，筛选区保持可用。",
                    ],
                },
            },
            {
                id: "slider", title: "滑块", content: <SliderExamples />,
                componentGuide: {
                    name: "JuSlider", source: "src/components/ju/JuSlider.tsx",
                    capabilities: [
                        "在指定范围内调节一个值，支持自定义步长和数值显示格式。",
                        "可编辑时支持键盘操作，焦点环只显示在圆点上；只读时展示当前值，不进入 Tab 顺序。",
                    ],
                },
            },
            {
                id: "list-row-actions", title: "列表行操作", content: <ListRowActionsExamples />,
                componentGuide: {
                    name: "JuListRowActions", source: "src/components/ju/JuListRowActions.tsx",
                    capabilities: [
                        "1–3 个操作全部直接显示；超过 3 个时保留前两个，其余按顺序放入更多菜单。",
                        "仅显示文字，普通、警告和危险分别使用主色、警告和危险颜色令牌。",
                        "菜单在滚动区域外渲染，操作按钮不会触发行点击或双击。",
                    ],
                },
            },
            {
                id: "overflow-text", title: "溢出文本", content: <OverflowTextExamples />,
                componentGuide: {
                    name: "JuOverflowText", source: "src/components/ju/JuOverflowText.tsx",
                    capabilities: [
                        "宽度不足时单行截断文本或链接，宽度足够时直接显示完整内容。",
                        "截断后可用鼠标或键盘打开完整内容，并复制全文。",
                        "使用 copyText 可接入页面自己的剪贴板写入和清理策略。",
                    ],
                },
            },
            {
                id: "pagination", title: "分页", content: <PaginationExamples />,
                componentGuide: {
                    name: "JuPagination", source: "src/components/ju/JuPagination.tsx",
                    capabilities: [
                        "显示当前页与总页数，提供上一页、下一页，并在首尾禁用对应按钮。",
                        "页码变化通过 onPageChange 通知调用方，数据加载由调用方处理。",
                    ],
                },
            },
            {
                id: "empty-state", title: "空状态", content: <EmptyStateExamples />,
                componentGuide: {
                    name: "JuEmptyState", source: "src/components/ju/JuEmptyState.tsx",
                    capabilities: [
                        "在首次使用、没有数据或搜索无结果时统一显示标题和可选说明。",
                        "可附加操作控件，例如新建、导入或重试。",
                    ],
                },
            },
        ],
    },
    {
        title: "弹窗与反馈",
        pages: [
            {
                id: "context-menu", title: "上下文菜单", content: <ContextMenuExamples />,
                componentGuide: {
                    name: "JuContextMenu", source: "src/components/ju/JuContextMenu.tsx",
                    capabilities: ["支持右键触发和按钮触发，菜单随窗口边界调整位置。", "支持图标、分隔线、禁用和危险操作。"],
                },
            },
            {
                id: "dialog", title: "对话框", content: <DialogExamples />,
                componentGuide: {
                    name: "JuDialog", source: "src/components/ju/JuDialog.tsx",
                    capabilities: [
                        "统一呈现弹窗标题、说明、内容、页脚和遮罩，并管理焦点。",
                        "内部选项、菜单和日期面板挂在当前对话框内。子对话框覆盖父层，窗口通知始终显示在上方。",
                        "与窗口边缘至少保留 16px，内容超高时通过 JuScrollArea 滚动，标题和页脚保持可见。",
                        "可由触发控件打开，也可通过 open 和 onOpenChange 控制显示状态。",
                    ],
                },
            },
            {
                id: "confirm-dialog", title: "确认对话框", content: <ConfirmDialogExamples />,
                componentGuide: {
                    name: "JuConfirmDialog", source: "src/components/ju/JuConfirmDialog.tsx",
                    capabilities: [
                        "为需要确认的操作提供固定的确认和取消按钮，支持自定义按钮文字。",
                        "支持危险操作样式；只有确认时才调用 onConfirm。",
                    ],
                },
            },
            {
                id: "tooltip", title: "文字提示", content: <TooltipExamples />,
                componentGuide: {
                    name: "JuTooltip", source: "src/components/ju/JuTooltip.tsx",
                    capabilities: [
                        "在鼠标悬停或键盘聚焦时，为触发控件展示补充说明。",
                        "可配置提示方向、距离和出现延迟，使用浮层展示，不占用页面布局空间。",
                    ],
                },
            },
            {
                id: "toast", title: "通知", content: <ToastExamples />,
                componentGuide: {
                    name: "JuToast", source: "src/components/ju/JuToast.tsx",
                    capabilities: [
                        "在窗口内展示操作结果，通过礼貌级实时区域播报消息。",
                        "通知内容、显示时机和关闭策略由调用方控制。",
                    ],
                },
            },
            {
                id: "loading", title: "加载指示", content: <LoadingExamples />,
                componentGuide: {
                    name: "JuLoading", source: "src/components/ju/JuLoading.tsx",
                    capabilities: [
                        "使用统一的加载指示展示进行中的任务。",
                        "可通过 label 提供面向辅助技术的等待说明。",
                    ],
                },
            },
            {
                id: "tabs", title: "标签页", content: <TabsExamples />,
                componentGuide: {
                    name: "JuTabs", source: "src/components/ju/JuTabs.tsx",
                    capabilities: [
                        "用一组标签切换对应的内容面板，支持鼠标和键盘操作。",
                        "默认选中第一项，也可由调用方控制当前标签和切换行为。",
                    ],
                },
            },
            {
                id: "toolbar", title: "工具栏", content: <ToolbarExamples />,
                componentGuide: {
                    name: "JuToolbar", source: "src/components/ju/JuToolbar.tsx",
                    capabilities: [
                        "把按钮、筛选控件、标题和状态整理到同一操作区域。",
                        "子控件由调用方组合，可用弹性空白分隔不同用途的操作。",
                    ],
                },
            },
            {
                id: "status-bar", title: "状态栏", content: <StatusBarExamples />,
                componentGuide: {
                    name: "JuStatusBar", source: "src/components/ju/JuStatusBar.tsx",
                    capabilities: [
                        "以统一的状态栏样式呈现当前状态、记录数量等辅助信息。",
                        "由调用方组合和更新内容，可用弹性空白组织左右区域。",
                    ],
                },
            },
        ],
    },
    {
        title: "组合组件",
        pages: [
            {
                id: "splitter", title: "分栏面板", content: <SplitterExamples />,
                componentGuide: {
                    name: "JuSplitter", source: "src/components/ju/JuSplitter.tsx",
                    capabilities: ["支持拖动调整左右宽度，双击还原初始宽度，Tab 导航跳过分隔线。", "可设置初始宽度、两侧最小宽度，随窗口缩放。"],
                },
            },
            {
                id: "list-panel", title: "列表面板", content: <ListPanelExamples />,
                componentGuide: {
                    name: "JuListPanel", source: "src/components/ju/JuListPanel.tsx",
                    capabilities: [
                        "将 JuListToolbar 和 JuList 放在同一边框内，工具栏保留在表格滚动区域外。",
                        "面板可统一限制宽度；由列表限制表格高度，由调用方处理筛选和操作。",
                    ],
                },
            },
        ],
    },
];
