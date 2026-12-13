import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Temporal } from "@js-temporal/polyfill";
import { Ellipsis, Palette, Plus, Save } from "lucide-react";
import { useWindowEscape } from "../../hooks/useWindowEscape";
import declarations from "./config-declarations.json";
import { configDefault } from "../../sdk/config-defaults";
import {
    JuBadge,
    JuButton,
    JuCheckbox,
    JuConfirmDialog,
    JuDatePicker,
    JuDateRangePicker,
    JuPresetDateRangePicker,
    JuDateTimePicker,
    JuDataTable,
    type JuColumn,
    JuDialog,
    JuDialogClose,
    JuEmptyState,
    JuInput,
    JuIconButton,
    JuLoading,
    JuOverflowText,
    JuPagination,
    JuRadioGroup,
    JuRelativeTime,
    JuSearchInput,
    JuSelect,
    JuSeparator,
    JuStatusBar,
    JuSwitch,
    JuTimePicker,
    JuTabs,
    JuText,
    JuTextarea,
    JuToast,
    JuToolbar,
    JuTooltip,
    ValidationIndicator,
} from "../../components/ju";
import { validationIndicatorDefinitions } from "../../components/ju/validation-indicator-definitions";
import type { ValidationLevel } from "../../components/ju/validation";
import { useThemeStore } from "../../design-system/theme-store";
import { colorTokenDetails, designTokens, layoutTokenDetails, tokenCategories } from "../../design-system/tokens";
import { parsePickerInput } from "../../components/date-time/direct-input";
import { resolvePickerFormat } from "../../components/date-time/picker-format";
import { useTimeContext } from "../../components/date-time/time-context";
import { closeCurrentToolWindow } from "../../services/desktop";
import type { JuTimeLevel } from "../../components/ju";
import { ListDemo } from "./ListDemo";

interface DemoRow {
    name: string;
    category: string;
    status: "Ready" | "Planned";
}

const demoRows: DemoRow[] = [
    { name: "JuJu 设计系统", category: "基础能力", status: "Ready" },
    { name: "Toto 提醒", category: "工具", status: "Planned" },
    { name: "JSON 文档", category: "工具", status: "Planned" },
];

const demoColumns: JuColumn<DemoRow>[] = [
    { id: "name", header: "名称", cell: (row) => row.name },
    { id: "category", header: "分类", cell: (row) => row.category },
    {
        id: "status",
        header: "状态",
        cell: (row) => <JuBadge variant={row.status === "Ready" ? "success" : "muted"}>{row.status === "Ready" ? "可用" : "计划中"}</JuBadge>,
    },
];

function demoTimeLevel(milliseconds: number): JuTimeLevel {
    if (milliseconds <= 0) return "danger";
    if (milliseconds <= 2 * 60 * 60_000) return "warning";
    if (milliseconds <= 24 * 60 * 60_000) return "reminder";
    return "normal";
}

function formatDemoWallTime(instant: string, timeZone: string, locale: string): string {
    const value = Temporal.Instant.from(instant).toZonedDateTimeISO(timeZone);
    const pad = (part: number) => String(part).padStart(2, "0");
    if (locale === "en-US") {
        const hour = value.hour % 12 || 12;
        return `${pad(value.month)}/${pad(value.day)}/${value.year} ${pad(hour)}:${pad(value.minute)} ${value.hour < 12 ? "AM" : "PM"}`;
    }
    return `${value.year}-${pad(value.month)}-${pad(value.day)} ${pad(value.hour)}:${pad(value.minute)}`;
}

function parseDemoWallTime(input: string, timeZone: string, locale: string): string {
    const formats = resolvePickerFormat({ mode: "datetime", locale });
    const fields = parsePickerInput(input, formats.inputFormat, "datetime", locale);
    return Temporal.PlainDateTime.from(fields)
        .toZonedDateTime(timeZone, { disambiguation: "reject" })
        .toInstant()
        .toString();
}

export default function DesignSystemShowcase() {
    useWindowEscape(() => { void closeCurrentToolWindow().catch((error: unknown) => console.error("无法关闭设计系统工作台：", error)); },
        configDefault(declarations, "closeShowcase", "string", "shortcut"));
    const [showToast, setShowToast] = useState(false);
    const [menuAction, setMenuAction] = useState("");
    const [category, setCategory] = useState("general");
    const [searchText, setSearchText] = useState("");
    const [newsletter, setNewsletter] = useState(true);
    const [notifications, setNotifications] = useState(false);
    const [preferredMode, setPreferredMode] = useState("desktop");
    const [focusDemoRadio, setFocusDemoRadio] = useState("first");
    const [selectedDate, setSelectedDate] = useState("2026-11-21");
    const [boundedDate, setBoundedDate] = useState<string | null>("2026-11-21");
    const [range, setRange] = useState({ start: null as string | null, endExclusive: null as string | null });
    const [presetRange, setPresetRange] = useState({ start: null as string | null, endExclusive: null as string | null });
    const [restrictedRange, setRestrictedRange] = useState({ start: null as string | null, endExclusive: null as string | null });
    const [rangeStart, setRangeStart] = useState<string | null>(null);
    const [rangeEnd, setRangeEnd] = useState<string | null>(null);
    const [selectedTime, setSelectedTime] = useState("09:30");
    const [boundedTime, setBoundedTime] = useState<string | null>("09:30");
    const [selectedDateTime, setSelectedDateTime] = useState("2026-11-21T01:30:00Z");
    const [dstPolicy, setDstPolicy] = useState<"reject" | "earlier" | "later">("reject");
    const appTimeContext = useTimeContext();
    const [demoTimeZone, setDemoTimeZone] = useState(appTimeContext.timeZone);
    const [demoLocale, setDemoLocale] = useState(appTimeContext.locale);
    const [demoNow, setDemoNow] = useState(() => Temporal.Now.instant().toString());
    const [demoTimeInput, setDemoTimeInput] = useState(() => formatDemoWallTime(demoNow, appTimeContext.timeZone, appTimeContext.locale));
    const [demoTimeError, setDemoTimeError] = useState("");
    const demoTimeContext = { now: demoNow, timeZone: demoTimeZone, locale: demoLocale };
    const [page, setPage] = useState(1);
    const mode = useThemeStore((state) => state.mode);
    const setMode = useThemeStore((state) => state.setMode);

    const showNotification = () => {
        setShowToast(true);
        window.setTimeout(() => setShowToast(false), 2500);
    };

    const demoUrl = new URL(window.location.href);
    if (demoUrl.searchParams.get("demo") === "list") {
        demoUrl.searchParams.delete("demo");
        demoUrl.hash = "list";
        return <main className="showcase-section showcase-list-page">
            <a className="showcase-nav-link" href={demoUrl.href}>返回设计系统工作台</a>
            <SectionHeading title="通用列表演示" description="添加或删除模拟连接，调节尺寸以检查固定列、过滤和覆盖式滚动条。" />
            <ListDemo />
        </main>;
    }
    demoUrl.searchParams.set("demo", "list");
    demoUrl.hash = "";

    return (
        <div className="showcase-shell design-system-workbench">
            <div className="showcase-body">
                <aside className="showcase-sidebar" aria-label="工作台目录">
                    <nav aria-label="设计系统导航">
                        <a className="showcase-nav-link" href="#environment">预览环境</a>
                        <details open>
                            <summary>Design Tokens</summary>
                            <div className="showcase-nav-children">
                                <a className="showcase-nav-link" href="#design-tokens">全部令牌</a>
                                {tokenCategories.map((tokenCategory) => (
                                    <a className="showcase-nav-link" href={`#token-${tokenCategory}`} key={tokenCategory}>
                                        {tokenCategory}
                                    </a>
                                ))}
                            </div>
                        </details>
                        <details open>
                            <summary>组件示例</summary>
                            <div className="showcase-nav-children">
                                <a className="showcase-nav-link" href="#buttons">按钮与状态</a>
                                <a className="showcase-nav-link" href="#forms">表单组件</a>
                                <a className="showcase-nav-link" href="#data">数据组件</a>
                                <a className="showcase-nav-link" href="#list">通用列表</a>
                                <a className="showcase-nav-link" href="#feedback">弹窗与反馈</a>
                            </div>
                        </details>
                    </nav>
                </aside>
                <main className="showcase-content">
                    <section className="showcase-section" id="environment">
                        <SectionHeading title="预览环境" description="应用主题影响整个应用；时区、语言地区和时间用于预览组件。" />
                        <div aria-label="预览环境设置" className="token-environment-settings">
                            <div className="token-environment-controls">
                                <JuSelect
                                    label="应用主题"
                                    value={mode}
                                    onValueChange={(value) => setMode(value as typeof mode)}
                                    options={[
                                        { value: "system", label: "跟随系统" },
                                        { value: "light", label: "浅色" },
                                        { value: "dark", label: "深色" },
                                    ]}
                                />
                                <JuSelect
                                    label="预览时区"
                                    value={demoTimeZone}
                                    onValueChange={(nextZone) => {
                                        setDemoTimeZone(nextZone);
                                        setDemoTimeInput(formatDemoWallTime(demoNow, nextZone, demoLocale));
                                        setDemoTimeError("");
                                    }}
                                    options={[
                                        { value: "Asia/Shanghai", label: "Asia/Shanghai" },
                                        { value: "America/New_York", label: "America/New_York" },
                                        { value: "UTC", label: "UTC" },
                                    ]}
                                />
                                <JuSelect
                                    label="语言地区"
                                    value={demoLocale}
                                    onValueChange={(nextLocale) => {
                                        setDemoLocale(nextLocale);
                                        setDemoTimeInput(formatDemoWallTime(demoNow, demoTimeZone, nextLocale));
                                        setDemoTimeError("");
                                    }}
                                    options={[
                                        { value: "zh-CN", label: "中文（中国） · zh-CN" },
                                        { value: "en-US", label: "英语（美国） · en-US" },
                                    ]}
                                />
                                <JuInput
                                    label="预览时间"
                                    value={demoTimeInput}
                                    hint={`传入组件的 now（绝对时间，UTC）：${demoNow}`}
                                    error={demoTimeError || undefined}
                                    placeholder={resolvePickerFormat({ mode: "datetime", locale: demoLocale }).inputFormat}
                                    onChange={(event) => {
                                        const nextInput = event.currentTarget.value;
                                        setDemoTimeInput(nextInput);
                                        try {
                                            setDemoNow(parseDemoWallTime(nextInput, demoTimeZone, demoLocale));
                                            setDemoTimeError("");
                                        } catch {
                                            // Keep editing text; validate and report a complete value on blur.
                                        }
                                    }}
                                    onBlur={() => {
                                        try {
                                            setDemoNow(parseDemoWallTime(demoTimeInput, demoTimeZone, demoLocale));
                                            setDemoTimeError("");
                                        } catch (error) {
                                            setDemoTimeError(error instanceof Error ? error.message : String(error));
                                        }
                                    }}
                                />
                            </div>
                            <div>
                                <JuButton variant="outline" size="compact" onClick={() => {
                                    const now = Temporal.Now.instant().toString();
                                    setDemoNow(now);
                                    setDemoTimeInput(formatDemoWallTime(now, demoTimeZone, demoLocale));
                                    setDemoTimeError("");
                                }}>使用当前时间</JuButton>
                            </div>
                        </div>
                    </section>
                    <section className="showcase-section" id="design-tokens">
                        <div className="token-heading-row">
                            <SectionHeading
                                title="Design Tokens"
                                description="颜色、字体、尺寸、形状、状态和动效由令牌统一定义，组件与页面均引用同一套规范。"
                            />
                        </div>
                        <div className="token-category-list">
                            {tokenCategories.map((tokenCategory) => (
                                <section className="token-category" id={`token-${tokenCategory}`} key={tokenCategory}>
                                    <h3>{tokenCategory}</h3>
                                    <div className="color-token-grid">
                                        {designTokens.filter((token) => token.category === tokenCategory).map((token) => (
                                            tokenCategory === "颜色"
                                                ? <ColorToken key={token.variable} {...token} />
                                                : layoutTokenDetails[token.variable]
                                                ? <LayoutToken key={token.variable} {...token} />
                                                : <TokenSwatch key={token.variable} {...token} />
                                        ))}
                                    </div>
                                </section>
                            ))}
                        </div>
                    </section>

                    <section className="showcase-section" id="buttons">
                        <SectionHeading title="按钮与状态" description="主要、次要、危险和禁用状态。" />
                        <div className="showcase-example-list">
                            <ShowcaseExample title="主要操作" description="用于页面中最重要的操作。" code="JuButton · primary"><JuButton>主要操作</JuButton></ShowcaseExample>
                            <ShowcaseExample title="次要操作" description="用于与主要操作并列的次要操作。" code="JuButton · secondary"><JuButton variant="secondary">次要操作</JuButton></ShowcaseExample>
                            <ShowcaseExample title="描边操作" description="用于需要保留边界但降低视觉权重的操作。" code="JuButton · outline"><JuButton variant="outline">描边操作</JuButton></ShowcaseExample>
                            <ShowcaseExample title="轻量操作" description="用于工具栏或其他低强调操作。" code="JuButton · ghost"><JuButton variant="ghost">轻量操作</JuButton></ShowcaseExample>
                            <ShowcaseExample title="危险操作" description="用于删除等不可逆或高风险操作。" code="JuButton · destructive"><JuButton variant="destructive">危险操作</JuButton></ShowcaseExample>
                            <ShowcaseExample title="大尺寸" description="用于需要更大点击区域的主要操作。" code="JuButton · large"><JuButton size="large">大尺寸</JuButton></ShowcaseExample>
                            <ShowcaseExample title="禁用状态" description="操作暂不可用时禁用按钮。" code="JuButton · disabled"><JuButton disabled>不可用</JuButton></ShowcaseExample>
                            <ShowcaseExample title="带图标操作" description="通过图标辅助表达按钮用途。" code="JuButton · icon"><JuButton><Plus size={16} aria-hidden="true" />带图标操作</JuButton></ShowcaseExample>
                            <ShowcaseExample title="保存操作" description="描边按钮搭配保存图标的示例。" code="JuButton · outline"><JuButton variant="outline"><Save size={16} aria-hidden="true" />保存</JuButton></ShowcaseExample>
                            <ShowcaseExample title="更多操作" description="将次要操作收纳到菜单中；选择菜单项可查看示例反馈。" code="JuIconButton · menu">
                                <div className="showcase-menu-example">
                                    <DropdownMenu.Root>
                                        <DropdownMenu.Trigger asChild>
                                            <JuIconButton label="更多操作" size="compact"><Ellipsis size={16} aria-hidden="true" /></JuIconButton>
                                        </DropdownMenu.Trigger>
                                        <DropdownMenu.Portal>
                                            <DropdownMenu.Content className="showcase-action-menu" sideOffset={4} align="start">
                                                {["编辑", "复制", "删除"].map((action) => (
                                                    <DropdownMenu.Item className="showcase-action-menu-item" key={action} onSelect={() => setMenuAction(action)}>
                                                        {action}
                                                    </DropdownMenu.Item>
                                                ))}
                                            </DropdownMenu.Content>
                                        </DropdownMenu.Portal>
                                    </DropdownMenu.Root>
                                    <span className="showcase-menu-result" role="status">{menuAction ? `示例操作：${menuAction}` : ""}</span>
                                </div>
                            </ShowcaseExample>
                            <ShowcaseExample title="加载状态" description="提交或处理期间展示进度，并阻止重复操作。" code="JuButton · loading"><JuButton loading>正在处理</JuButton></ShowcaseExample>
                            <ShowcaseExample title="成功状态" description="标记成功完成或正常的状态。" code="JuBadge · success"><JuBadge variant="success">成功</JuBadge></ShowcaseExample>
                            <ShowcaseExample title="提醒状态" description="标记需要注意的状态。" code="JuBadge · warning"><JuBadge variant="warning">提醒</JuBadge></ShowcaseExample>
                            <ShowcaseExample title="错误状态" description="标记错误或危险状态。" code="JuBadge · destructive"><JuBadge variant="destructive">错误</JuBadge></ShowcaseExample>
                            <ShowcaseExample title="中性状态" description="标记不带成功或错误含义的一般状态。" code="JuBadge"><JuBadge>中性</JuBadge></ShowcaseExample>
                            <ShowcaseExample title="加载指示" description="在内容加载时提示用户等待。" code="JuLoading"><JuLoading label="组件加载状态" /></ShowcaseExample>
                        </div>
                    </section>

                    <section className="showcase-section" id="forms">
                        <SectionHeading title="表单组件" description="输入、选择、日期和状态控制。" />
                        <div className="showcase-example-list form-examples">
                            <ShowcaseExample title="文本输入" code="JuInput" description="输入普通文本，支持提示、只读和校验状态。">
                            <JuInput label="名称" placeholder="输入名称" hint="名称仅用于本地显示" />
                            <JuInput label="只读字段" value="JuJu Desktop" readOnly />
                            <JuInput label="禁用输入" placeholder="不可编辑" disabled />
                            <JuInput label="必填输入" placeholder="请输入" required />
                            <JuInput label="警告示例" defaultValue="即将达到限制" warning="接近长度上限" />
                            <JuInput label="错误示例" defaultValue="字段有错误" error="请检查该字段" />
                            </ShowcaseExample>
                            <ShowcaseExample title="字段提醒图标" code="ValidationIndicator" description="统一的字段级提示状态；点击图标查看说明，错误优先于警告、成功和提示。">
                                <div className="showcase-validation-indicators" aria-label="字段提醒图标类型">
                                    {(Object.entries(validationIndicatorDefinitions) as [ValidationLevel, typeof validationIndicatorDefinitions[ValidationLevel]][]).map(([level, definition]) => (
                                        <div className="showcase-validation-indicator" key={level}>
                                            <span>{definition.label}</span>
                                            <code>{level}</code>
                                            <ValidationIndicator fieldId={`showcase-indicator-${level}`} messages={[{ level, text: definition.description }]} />
                                            <span>{definition.description}</span>
                                        </div>
                                    ))}
                                </div>
                            </ShowcaseExample>
                            <ShowcaseExample title="焦点与校验状态" code="Focus · error · warning" description="使用 Tab 和 Shift+Tab 遍历示例；鼠标可聚焦字段或展开选择器，错误使用错误色焦点轮廓，警告保留主题色焦点轮廓。">
                                <div className="showcase-focus-rules" id="focus-demo" aria-label="焦点规则交互示例">
                                    <p>键盘焦点：所有可操作控件使用统一轮廓；禁用控件不进入 Tab 顺序。</p>
                                    <div className="showcase-focus-actions">
                                        <JuButton>焦点示例按钮</JuButton>
                                        <JuIconButton label="焦点示例图标按钮"><Plus size={16} aria-hidden="true" /></JuIconButton>
                                        <a href="#focus-demo">焦点示例链接</a>
                                        <JuButton disabled>禁用示例按钮</JuButton>
                                    </div>
                                    <JuInput label="焦点示例普通输入" placeholder="鼠标或键盘聚焦" />
                                    <JuInput label="焦点示例提示输入" hint="提示不会改变焦点轮廓颜色。" />
                                    <JuInput label="焦点示例警告输入" warning="警告不会标记为输入错误。" />
                                    <JuInput label="焦点示例错误输入" error="请修正该字段。" />
                                    <JuInput label="焦点示例成功输入" success="字段已通过校验。" />
                                    <JuTextarea label="焦点示例多行输入" placeholder="多行文本焦点示例" />
                                    <JuSelect label="焦点示例选择器" defaultValue="a" options={[{ value: "a", label: "选项一" }, { value: "b", label: "选项二" }]} />
                                    <JuSelect label="焦点示例错误选择器" error="请选择有效选项。" options={[{ value: "a", label: "选项一" }]} />
                                    <JuDatePicker {...demoTimeContext} label="焦点示例日期" />
                                    <JuDateRangePicker {...demoTimeContext} label="焦点示例日期范围" />
                                    <JuTimePicker {...demoTimeContext} label="焦点示例时间" value={null} />
                                    <JuDateTimePicker {...demoTimeContext} label="焦点示例日期时间" value={null} />
                                    <div className="showcase-focus-actions">
                                        <JuCheckbox label="焦点示例复选框" />
                                        <JuSwitch label="焦点示例开关" />
                                        <DropdownMenu.Root>
                                            <DropdownMenu.Trigger asChild><JuButton variant="outline">焦点示例菜单</JuButton></DropdownMenu.Trigger>
                                            <DropdownMenu.Portal>
                                                <DropdownMenu.Content className="showcase-action-menu" sideOffset={4}>
                                                    <DropdownMenu.Item className="showcase-action-menu-item">焦点菜单选项</DropdownMenu.Item>
                                                </DropdownMenu.Content>
                                            </DropdownMenu.Portal>
                                        </DropdownMenu.Root>
                                    </div>
                                    <JuRadioGroup label="焦点示例单选组" value={focusDemoRadio} onValueChange={setFocusDemoRadio}
                                        options={[{ value: "first", label: "焦点单选一" }, { value: "second", label: "焦点单选二" }]} />
                                    <JuTabs label="焦点示例标签页" tabs={[{ id: "first", label: "焦点标签一", content: "使用方向键切换标签。" }, { id: "second", label: "焦点标签二", content: "标签页内容。" }]} />
                                </div>
                            </ShowcaseExample>
                            <ShowcaseExample title="选择器" code="JuSelect" description="从预设选项中选择一项。">
                            <JuSelect
                                label="工具分类"
                                value={category}
                                onValueChange={setCategory}
                                options={[
                                    { value: "general", label: "通用工具" },
                                    { value: "data", label: "数据工具" },
                                ]}
                            />
                            <JuSelect label="分组选项" placeholder="请选择" groups={[{ label: "常用工具", options: [{ value: "toto", label: "Toto" }, { value: "other", label: "不可用选项", disabled: true }] }, { label: "数据工具", options: [{ value: "json", label: "JSON" }] }]} />
                            <JuSelect label="禁用选择器" disabled options={[{ value: "a", label: "选项" }]} />
                            <JuSelect label="无效选择器" error="请选择一个选项" options={[{ value: "a", label: "选项" }]} />
                            </ShowcaseExample>
                            <ShowcaseExample title="日期选择器" code="JuDatePicker" description="选择单个日期；使用清空按钮移除已选日期。">
                            <JuDatePicker {...demoTimeContext} label="计划日期" value={selectedDate} onChange={(next) => setSelectedDate(next ?? "")} />
                            <JuDatePicker {...demoTimeContext} label="日期范围限制" hint="可选择 2026-11-01 至 2026-11-30（包含起止日期）。" value={boundedDate} onChange={setBoundedDate} min="2026-11-01" max="2026-11-30" />
                            <JuDatePicker {...demoTimeContext} label="禁用日期组件" value="2026-11-21" disabled />
                            </ShowcaseExample>
                            <ShowcaseExample title="日期范围" code="JuDateRangePicker" description="在一个日历中选择起止日期；点击范围内日期可选择单日。">
                                <JuDateRangePicker {...demoTimeContext} label="日期范围" value={range} onChange={setRange} />
                            </ShowcaseExample>
                            <ShowcaseExample title="预设日期范围" code="JuPresetDateRangePicker" description="按预览时间和时区选择本周、本月等范围，也可手动选择。">
                                <JuPresetDateRangePicker {...demoTimeContext} label="预设日期范围" value={presetRange} onChange={setPresetRange} />
                            </ShowcaseExample>
                            <ShowcaseExample title="禁止跨越禁用日期" code="JuDateRangePicker disabledDates" description="不可选择或跨越 2026-11-13。">
                                <JuDateRangePicker {...demoTimeContext} label="禁止跨越的日期范围" value={restrictedRange} onChange={setRestrictedRange} disabledDates={["2026-11-13"]} />
                            </ShowcaseExample>
                            <ShowcaseExample title="最小和最大日期" code="JuDatePicker min / max" description="开始和结束日期互相约束，允许同一天。">
                                <JuDatePicker {...demoTimeContext} label="开始日期" value={rangeStart} max={rangeEnd ?? undefined} onChange={setRangeStart} />
                                <JuDatePicker {...demoTimeContext} label="结束日期" value={rangeEnd} min={rangeStart ?? undefined} onChange={setRangeEnd} />
                            </ShowcaseExample>
                            <ShowcaseExample title="时间选择器" code="JuTimePicker" description="选择无时区的时间，支持范围和步长。">
                            <JuTimePicker {...demoTimeContext} label="计划时间" value={selectedTime} onChange={(next) => setSelectedTime(next ?? "")} />
                            <JuTimePicker {...demoTimeContext} label="时间范围与步长" hint="此示例允许选择 08:00 至 18:00（包含边界），分钟步长为 5 分钟。" value={boundedTime} onChange={setBoundedTime} min="08:00" max="18:00" minuteStep={5} />
                            </ShowcaseExample>
                            <ShowcaseExample title="日期时间选择器" code="JuDateTimePicker" description="选择绝对时间，按工作环境的时区展示并校验 DST。">
                            <JuDateTimePicker {...demoTimeContext} label="日期和时间" value={selectedDateTime} onChange={(next) => setSelectedDateTime(next ?? "")} />
                            <JuDateTimePicker {...demoTimeContext} label="now 默认值" />
                            <JuDateTimePicker
                                {...demoTimeContext}
                                label="DST 重复时间策略演示"
                                value="2026-11-01T05:30:00Z"
                                disambiguation={dstPolicy}
                            />
                            <JuSelect
                                label="重复时间处理"
                                value={dstPolicy}
                                onValueChange={(value) => setDstPolicy(value as typeof dstPolicy)}
                                options={[
                                    { value: "reject", label: "拒绝歧义时间" },
                                    { value: "earlier", label: "选择较早时刻" },
                                    { value: "later", label: "选择较晚时刻" },
                                ]}
                            />
                            <JuDateTimePicker {...demoTimeContext} label="错误状态示例" value="invalid-date-time" />
                            <JuDateTimePicker
                                {...demoTimeContext}
                                label="DST 重复时间示例"
                                value="2026-11-01T05:30:00Z"
                                disambiguation={dstPolicy}
                            />
                            <JuSelect
                                label="重复时间策略"
                                value={dstPolicy}
                                onValueChange={(value) => setDstPolicy(value as typeof dstPolicy)}
                                options={[
                                    { value: "reject", label: "拒绝歧义时间" },
                                    { value: "earlier", label: "选择较早时刻" },
                                    { value: "later", label: "选择较晚时刻" },
                                ]}
                            />
                            <JuButton
                                variant="secondary"
                                onClick={() => setSelectedDateTime(Temporal.Instant.from(demoNow).toString())}
                            >
                                将日期时间设为预览环境时间
                            </JuButton>
                            <div className="date-time-demo-output date-time-demo-values" aria-label="日期时间示例的内部值">
                                <div>日期：{selectedDate || "未选择"}</div>
                                <div>时间：{selectedTime || "未选择"}</div>
                                <div>日期时间（UTC）：{selectedDateTime ? Temporal.Instant.from(selectedDateTime).toString({ smallestUnit: "second", roundingMode: "trunc" }) : "未选择"}</div>
                            </div>
                            </ShowcaseExample>
                            <ShowcaseExample title="多行输入" code="JuTextarea" description="输入多行文本。">
                            <JuTextarea label="备注" placeholder="输入备注" rows={3} />
                            </ShowcaseExample>
                            <ShowcaseExample title="勾选框" code="JuCheckbox" description="选择布尔或部分选中的状态。">
                            <div className="choice-stack">
                                <JuCheckbox label="订阅本地提醒" checked={newsletter} onCheckedChange={setNewsletter} />
                                <JuCheckbox label="默认选中" defaultChecked description="可点击标签切换。" />
                                <JuCheckbox label="部分选中" checked="indeterminate" />
                                <JuCheckbox label="禁用勾选" disabled />
                                <JuCheckbox label="需要同意" error="请先同意。" />
                            </div>
                            </ShowcaseExample>
                            <ShowcaseExample title="开关" code="JuSwitch" description="立即切换功能状态。">
                            <div className="choice-stack">
                                <JuSwitch label="启用通知" checked={notifications} onCheckedChange={setNotifications} />
                                <JuSwitch label="默认开启" defaultChecked description="切换后立即生效。" />
                                <JuSwitch label="禁用开关" disabled />
                                <JuSwitch label="无效开关" error="请先完成设置。" />
                            </div>
                            </ShowcaseExample>
                            <ShowcaseExample title="文字提示" code="JuTooltip" description="鼠标悬停或键盘聚焦时显示补充说明。">
                                <JuTooltip content="保存当前内容" side="top"><JuButton variant="outline">悬停或聚焦</JuButton></JuTooltip>
                            </ShowcaseExample>
                            <ShowcaseExample title="单选" code="JuRadioGroup" description="在互斥选项中选择一项。">
                            <JuRadioGroup
                                label="工作环境"
                                value={preferredMode}
                                onValueChange={setPreferredMode}
                                options={[
                                    { value: "desktop", label: "桌面" },
                                    { value: "portable", label: "便携" },
                                ]}
                            />
                            </ShowcaseExample>
                        </div>
                    </section>

                    <section className="showcase-section" id="data">
                        <SectionHeading title="数据组件" description="表格、搜索、分页和空状态。" />
                        <div className="showcase-example-list component-examples">
                            <ShowcaseExample title="文本与完整内容" code="JuText · JuOverflowText" description="普通文本继承上下文样式；超长文本单行截断，可展开查看并复制全文。" wide>
                                <div className="overflow-demo">
                                    <div><JuText>普通文本</JuText><div className="overflow-demo-width"><JuText>继承上下文的普通文本</JuText></div></div>
                                    <div><span>未截断</span><div className="overflow-demo-width"><JuOverflowText text="简短内容" /></div></div>
                                    <div><span>固定宽度</span><div className="overflow-demo-width"><JuOverflowText text="这是超出单元格宽度的长文本，可以展开查看和复制完整内容。" /></div></div>
                                    <div><span>长链接</span><div className="overflow-demo-width"><JuOverflowText text="https://example.com/design-system/components/overflow-text?source=workbench" /></div></div>
                                </div>
                                <JuDataTable
                                    caption="溢出文本示例表格"
                                    columns={[
                                        { id: "name", header: "事项", cell: (row: { name: string; notes: string }) => row.name },
                                        { id: "notes", header: "备注（固定宽度）", cell: (row: { name: string; notes: string }) => <div className="overflow-demo-width"><JuOverflowText text={row.notes} /></div> },
                                    ]}
                                    data={[{ name: "示例事项", notes: "表格列宽有限时，完整内容仍可展开查看并复制。" }]}
                                    getRowId={(row) => row.name}
                                />
                            </ShowcaseExample>
                            <ShowcaseExample title="时间状态与相对时间" code="JuRelativeTime" description="等级由调用方判断；点击或使用键盘切换原时间与相对时间。示例使用固定时刻，便于比较边界。" wide>
                                <div className="relative-time-demo">
                                    {[
                                        ["正常：超过 24 小时", 25 * 60],
                                        ["提醒：恰好 24 小时", 24 * 60],
                                        ["提醒：超过 2 小时", 121],
                                        ["警告：恰好 2 小时", 120],
                                        ["警告：不足 1 分钟", 0.5],
                                        ["危险：恰好到时", 0],
                                        ["危险：已超时", -1500],
                                    ].map(([label, minutes]) => <div key={label}><span>{label}</span><JuRelativeTime
                                        now={0} target={Number(minutes) * 60_000} original={`示例目标时间（${label}）`}
                                        targetLabel="计划时间" getLevel={demoTimeLevel} /></div>)}
                                     <div><span>未设置</span><JuRelativeTime target={null} original={null} getLevel={demoTimeLevel} /></div>
                                     <div><span>仅危险显示相对时间</span><JuRelativeTime now={0} target={3600_000} original="示例原始时间" getLevel={demoTimeLevel} relativeFrom="danger" /></div>
                                </div>
                            </ShowcaseExample>
                            <ShowcaseExample title="搜索输入" code="JuSearchInput" description="按名称筛选下方数据表格。">
                            <div className="table-toolbar">
                                <JuSearchInput value={searchText} onValueChange={setSearchText} />
                            </div>
                            </ShowcaseExample>
                            <ShowcaseExample title="数据表格" code="JuDataTable" description="按列展示数据，支持行选择和空状态。" wide>
                            <JuDataTable
                                columns={demoColumns}
                                data={demoRows.filter((row) => row.name.toLocaleLowerCase().includes(searchText.toLocaleLowerCase()))}
                                getRowId={(row) => row.name}
                            />
                            </ShowcaseExample>
                            <ShowcaseExample title="分页" code="JuPagination" description="在多页数据之间切换。">
                            <JuPagination page={page} pageCount={3} onPageChange={setPage} />
                            </ShowcaseExample>
                            <ShowcaseExample title="空状态" code="JuEmptyState" description="没有可展示数据时提供说明。">
                            <JuEmptyState title="没有更多工具" description="新工具会在后续开发阶段加入。" />
                            </ShowcaseExample>
                        </div>
                    </section>

                    <section className="showcase-section" id="list">
                        <SectionHeading title="通用列表" description="JuList：固定表头和操作列、双向覆盖式滚动、即时过滤。" />
                        <a className="showcase-nav-link" href={demoUrl.href}>打开独立演示</a>
                        <ListDemo />
                    </section>

                    <section className="showcase-section" id="feedback">
                        <SectionHeading title="弹窗与反馈" description="统一的对话框、标签页和状态反馈。" />
                        <div className="showcase-example-list component-examples">
                            <ShowcaseExample title="对话框" code="JuDialog" description="展示需要用户查看或处理的内容。">
                                <JuDialog
                                    title="示例弹窗"
                                    description="弹窗尺寸、遮罩和焦点行为由公共组件统一管理。"
                                    trigger={<JuButton variant="outline">打开弹窗</JuButton>}
                                    footer={<JuDialogClose><JuButton>完成</JuButton></JuDialogClose>}
                                >
                                    <p className="dialog-copy">这是 JuDialog 的真实工作示例。</p>
                                </JuDialog>
                            </ShowcaseExample>
                            <ShowcaseExample title="确认对话框" code="JuConfirmDialog" description="执行危险或不可逆操作前请求确认。">
                                <JuConfirmDialog
                                    title="确认清空"
                                    description="此操作会清空当前示例数据。"
                                    trigger={<JuButton variant="destructive">确认弹窗</JuButton>}
                                    confirmLabel="清空"
                                    destructive
                                    onConfirm={showNotification}
                                />
                            </ShowcaseExample>
                            <ShowcaseExample title="通知" code="JuToast" description="显示操作结果的临时反馈。">
                                <div className="demo-row">
                                <JuButton variant="secondary" onClick={showNotification}>显示通知</JuButton>
                                {showToast && <JuToast>操作已完成</JuToast>}
                            </div>
                            </ShowcaseExample>
                            <ShowcaseExample title="分隔线" code="JuSeparator" description="区分相邻内容区域。">
                            <JuSeparator />
                            </ShowcaseExample>
                            <ShowcaseExample title="标签页" code="JuTabs" description="在相关内容面板之间切换。">
                            <JuTabs
                                label="示例标签页"
                                tabs={[
                                    { id: "first", label: "概览", content: <p>第一个面板内容。</p> },
                                    { id: "second", label: "详情", content: <p>第二个面板内容。</p> },
                                ]}
                            />
                            </ShowcaseExample>
                            <ShowcaseExample title="工具栏" code="JuToolbar" description="将状态和操作集中在同一工具栏。">
                            <JuToolbar>
                                <span className="toolbar-label">工具栏</span>
                                <span className="toolbar-spacer" />
                                <JuBadge variant="success">已连接</JuBadge>
                                <JuButton variant="outline">操作</JuButton>
                            </JuToolbar>
                            </ShowcaseExample>
                            <ShowcaseExample title="状态栏" code="JuStatusBar" description="在固定区域展示当前状态。">
                            <JuStatusBar><span>状态栏左侧</span><span>状态栏右侧</span></JuStatusBar>
                            </ShowcaseExample>
                        </div>
                    </section>
                </main>
            </div>
        </div>
    );
}

function SectionHeading({
    title,
    description,
}: {
    title: string;
    description: string;
}) {
    return (
        <div className="section-heading">
            <div>
                <h2>{title}</h2>
                <p>{description}</p>
            </div>
        </div>
    );
}

function ShowcaseExample({ title, description, code, children, wide = false }: { title: string; description: string; code: string; children: ReactNode; wide?: boolean }) {
    return (
        <article className={`showcase-example${wide ? " showcase-example-wide" : ""}`}>
            <div className="color-token-content">
                <div className="token-detail-heading"><h4>{title}</h4><code>{code}</code></div>
                <p>{description}</p>
            </div>
            <div className="showcase-example-preview">{children}</div>
        </article>
    );
}

function TokenSwatch({ name, variable, sample }: { name: string; variable: string; sample: string }) {
    return (
        <div className="token-card">
            <span
                aria-hidden="true"
                className={`token-preview is-${sample}`}
                style={{ "--design-token": `var(${variable})` } as CSSProperties}
            />
            <span className="token-name">{name}</span>
            <code>{variable}</code>
        </div>
    );
}

function ColorToken({ name, variable }: { name: string; variable: string }) {
    const [color, setColor] = useState("");
    const detail = colorTokenDetails[variable];

    useEffect(() => {
        const updateColor = () => {
            if (!getComputedStyle(document.documentElement).getPropertyValue(variable).trim()) return;
            const probe = document.createElement("span");
            probe.style.color = `var(${variable})`;
            document.documentElement.appendChild(probe);
            const resolvedColor = getComputedStyle(probe).color;
            probe.remove();
            const components = resolvedColor.match(/[\d.]+/g)?.map(Number);
            if (!components || components.length < 3) return;
            const toHex = (value: number) => Math.round(value).toString(16).padStart(2, "0").toUpperCase();
            const alpha = components[3] === undefined || components[3] >= 1 ? "" : toHex(components[3] * 255);
            setColor(`#${components.slice(0, 3).map(toHex).join("")}${alpha}`);
        };
        const frame = requestAnimationFrame(updateColor);
        const observer = new MutationObserver(updateColor);
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
        window.addEventListener("load", updateColor);
        return () => {
            cancelAnimationFrame(frame);
            observer.disconnect();
            window.removeEventListener("load", updateColor);
        };
    }, [variable]);

    return (
        <article className="color-token" data-token={variable} style={{
            "--design-token": `var(${variable})`,
            "--example-foreground": variable === "--destructive" ? "var(--destructive-foreground)" : "var(--primary-foreground)",
        } as CSSProperties}>
            <span className="color-token-swatch" aria-hidden="true" />
            <div className="color-token-content">
                <div className="token-detail-heading"><h4>{name}</h4><code>{variable}</code><code>{color || "读取颜色中…"}</code></div>
                <p>{detail.usage}</p>
            </div>
            <div className={`color-token-example is-${detail.example}`} aria-label={`${name}使用示例`}>
                {detail.example === "tool" && <Palette size={16} aria-hidden="true" />}
                {detail.label}
            </div>
        </article>
    );
}

function LayoutToken({ name, variable, sample }: { name: string; variable: string; sample: string }) {
    const [value, setValue] = useState("");
    const detail = layoutTokenDetails[variable];

    useEffect(() => {
        const updateValue = () => setValue(getComputedStyle(document.documentElement).getPropertyValue(variable).trim());
        const frame = requestAnimationFrame(updateValue);
        window.addEventListener("load", updateValue);
        return () => {
            cancelAnimationFrame(frame);
            window.removeEventListener("load", updateValue);
        };
    }, [variable]);

    return (
        <article className="color-token layout-token" data-token={variable} style={{ "--design-token": `var(${variable})` } as CSSProperties}>
            <span aria-hidden="true" className={`token-preview is-${sample}`} />
            <div className="color-token-content">
                <div className="token-detail-heading"><h4>{name}</h4><code>{variable}</code><code>{value}</code></div>
                <p>{detail.usage}</p>
            </div>
            {detail.example === "motion" ? <MotionTokenExample variable={variable} label={name} /> : detail.example === "layer" ? <LayerTokenExample variable={variable} label={name} /> : (
            <div className={`layout-token-example is-${detail.example}`} aria-label={`${name}使用示例`}>
                {["icon", "icon-button", "gap"].includes(detail.example) && <Plus aria-hidden="true" />}
                {detail.example === "spacing" ? (
                    <><span aria-hidden="true" /><span aria-hidden="true" /></>
                ) : detail.example === "line-height" ? (
                    <><span>设计系统示例文字</span><span>第二行文字用于对比</span><span>第三行文字用于对比</span></>
                ) : detail.example !== "icon-button" && detail.label}
            </div>
            )}
        </article>
    );
}

function MotionTokenExample({ variable, label }: { variable: string; label: string }) {
    const [active, setActive] = useState(false);
    const isEasing = variable === "--ease-standard";
    return (
        <div
            className="motion-token-example"
            data-active={active}
            style={{
                "--example-duration": isEasing ? "var(--duration-normal)" : `var(${variable})`,
                "--example-easing": isEasing ? `var(${variable})` : "var(--ease-standard)",
            } as CSSProperties}
        >
            <button type="button" className="motion-token-trigger" aria-label={`${label}使用示例`} aria-pressed={active} onClick={() => setActive((current) => !current)}>
                {active ? "反向播放" : "播放示例"}
            </button>
            <div className="motion-token-lane"><span>原速</span><span className="motion-token-track"><span className="motion-token-thumb" /></span></div>
            <div className="motion-token-lane"><span>慢放（时长×5）</span><span className="motion-token-track is-slow"><span className="motion-token-thumb" /></span></div>
            {isEasing && <div className="motion-token-lane"><span>线性对照（时长×5）</span><span className="motion-token-track is-slow is-linear"><span className="motion-token-thumb" /></span></div>}
        </div>
    );
}

const layerExamples = [
    { variable: "--z-toast", label: "通知" },
    { variable: "--z-dialog", label: "对话框" },
    { variable: "--z-popover", label: "浮层" },
    { variable: "--z-dropdown", label: "菜单" },
];

function LayerTokenExample({ variable, label }: { variable: string; label: string }) {
    return (
        <div className="layer-token-example" role="img" aria-label={`${label}使用示例：菜单、浮层、对话框和通知由低到高重叠`}>
            {layerExamples.map((layer, index) => (
                <span
                    key={layer.variable}
                    className={`layer-token-item layer-token-item-${index}${layer.variable === variable ? " is-current" : ""}`}
                    style={{ zIndex: `var(${layer.variable})` }}
                >
                    {layer.label}
                </span>
            ))}
        </div>
    );
}
