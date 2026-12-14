import { useRef, useState } from "react";
import { JuInput, JuList, JuListRowActions, JuSelect, type JuListColumn, type JuListTone } from "../../components/ju";
import { useTimeContext } from "../../components/date-time/time-context";
import { ShowcaseExample } from "./ShowcaseExample";

const customers = ["林知夏", "陈子墨", "顾予安", "许清禾", "周星野", "沈若宁", "唐书瑶", "何景川"];
const stores = [
    { name: "山间咖啡", products: [{ name: "冷萃咖啡", unitPrice: 2600 }, { name: "拼配咖啡豆", unitPrice: 6800 }] },
    { name: "青禾花房", products: [{ name: "桌面绿植", unitPrice: 3900 }, { name: "季节花束", unitPrice: 12800 }] },
    { name: "见山书店", products: [{ name: "旅行手账", unitPrice: 4200 }, { name: "风景明信片", unitPrice: 1250 }] },
    { name: "晴窗家居", products: [{ name: "亚麻靠垫", unitPrice: 8900 }, { name: "陶瓷马克杯", unitPrice: 5800 }] },
];
const statuses: { label: string; tone: JuListTone }[] = [
    { label: "已完成", tone: "success" },
    { label: "待付款", tone: "warning" },
    { label: "已退款", tone: "neutral" },
    { label: "交易失败", tone: "danger" },
];
const sources = ["门店收银", "微信小程序", "网页商城", "电话下单"];
const salespeople = ["陆之遥", "江晚晴", "姜予晨", "宋亦可", "罗明宇"];

interface DemoOrder {
    orderNo: string;
    customer: string;
    merchant: string;
    product: string;
    unitPrice: number;
    quantity: number;
    tradedAt: number;
    status: typeof statuses[number];
    source: string;
    salesperson: string;
    active: boolean;
}

function pick<T>(values: readonly T[]): T {
    return values[Math.floor(Math.random() * values.length)];
}

function createOrder(sequence: number, now: number): DemoOrder {
    const store = pick(stores);
    const product = pick(store.products);
    const tradedAt = now - Math.floor(Math.random() * 14 * 24 * 60) * 60_000;
    const datePart = new Date(tradedAt).toISOString().slice(0, 10).replaceAll("-", "");

    return {
        orderNo: `ORD-${datePart}-${String(sequence).padStart(4, "0")}`,
        customer: pick(customers),
        merchant: store.name,
        product: product.name,
        unitPrice: product.unitPrice,
        quantity: 1 + Math.floor(Math.random() * 6),
        tradedAt,
        status: pick(statuses),
        source: pick(sources),
        salesperson: pick(salespeople),
        active: sequence % 2 === 1,
    };
}

interface ListScenario {
    title: string;
    description: string;
    hasButtons: boolean;
    hasSearch: boolean;
    hasRowActions: boolean;
}

const scenarios: ListScenario[] = [
    {
        title: "纯列表",
        description: "没有功能按钮、搜索框或操作列，仅显示订单数据。",
        hasButtons: false, hasSearch: false, hasRowActions: false,
    },
    {
        title: "仅功能按钮",
        description: "左侧显示「新增」「移除」，可添加模拟订单或移除末条。",
        hasButtons: true, hasSearch: false, hasRowActions: false,
    },
    {
        title: "仅搜索框",
        description: "搜索框左对齐，按订单号、客户或商户即时筛选。",
        hasButtons: false, hasSearch: true, hasRowActions: false,
    },
    {
        title: "仅操作列",
        description: "没有顶部工具栏，最右侧显示固定的操作列。",
        hasButtons: false, hasSearch: false, hasRowActions: true,
    },
    {
        title: "功能按钮与搜索框",
        description: "「新增」「移除」在左侧，搜索框在右侧。",
        hasButtons: true, hasSearch: true, hasRowActions: false,
    },
    {
        title: "功能按钮与操作列",
        description: "顶部保留列表级操作，行级操作放在固定末列。",
        hasButtons: true, hasSearch: false, hasRowActions: true,
    },
    {
        title: "搜索框与操作列",
        description: "在左侧搜索订单，横向滚动时仍能看到操作列。",
        hasButtons: false, hasSearch: true, hasRowActions: true,
    },
    {
        title: "完整列表",
        description: "同时展示功能按钮、搜索框和操作列。行操作仅展示按钮和菜单样式，不执行订单业务。",
        hasButtons: true, hasSearch: true, hasRowActions: true,
    },
];

const ignoreRowAction = () => undefined;
const actionsColumn: JuListColumn<DemoOrder> = {
    key: "actions", title: "操作", width: 170, fixed: "right",
    render: (order) => <JuListRowActions moreLabel={`更多操作：${order.orderNo}`} moreText="更多" actions={[
        { key: "edit", label: "编辑", onClick: ignoreRowAction },
        { key: "toggle", label: order.active ? "禁用" : "启动", onClick: ignoreRowAction },
    ]} more={[
        { key: "remove", label: "删除", type: "danger", onClick: ignoreRowAction },
        { key: "detail", label: "详情", onClick: ignoreRowAction },
    ]} />,
};

function OrderListExample({ scenario, initialOrders, columns, appearance, width, height, now }: {
    scenario: ListScenario;
    initialOrders: DemoOrder[];
    columns: JuListColumn<DemoOrder>[];
    appearance: "status" | "striped";
    width: number;
    height: number;
    now: number;
}) {
    const [orders, setOrders] = useState(initialOrders);
    const nextSequence = useRef(initialOrders.length + 1);

    function addOrder() {
        const order = createOrder(nextSequence.current++, now);
        setOrders(current => [...current, order]);
    }

    return <ShowcaseExample title={scenario.title} description={scenario.description} wide>
        <JuList
            label={`${scenario.title}订单列表`}
            rows={orders}
            columns={scenario.hasRowActions ? [...columns, actionsColumn] : columns}
            rowKey="orderNo"
            appearance={appearance}
            maxHeight={height}
            maxWidth={width}
            rowTone={row => row.status.tone}
            actions={scenario.hasButtons ? [
                { key: "add", label: "新增", type: "primary", onClick: addOrder },
                { key: "remove", label: "移除", disabled: !orders.length, onClick: () => setOrders(current => current.slice(0, -1)) },
            ] : undefined}
            filter={scenario.hasSearch ? { fields: ["orderNo", "customer", "merchant"], placeholder: "搜索订单号/客户/商户" } : undefined}
        />
    </ShowcaseExample>;
}

export function ListDemo() {
    const time = useTimeContext();
    const now = Date.parse(time.now);
    const [initialOrders] = useState(() => Array.from({ length: 8 }, (_, index) => createOrder(index + 1, now)));
    const [appearance, setAppearance] = useState<"status" | "striped">("striped");
    const [width, setWidth] = useState(1400);
    const [height, setHeight] = useState(340);
    const currency = new Intl.NumberFormat(time.locale, { style: "currency", currency: "CNY" });
    const dateTime = new Intl.DateTimeFormat(time.locale, { timeZone: time.timeZone, dateStyle: "short", timeStyle: "short" });
    const columns: JuListColumn<DemoOrder>[] = [
        { key: "orderNo", title: "订单号", minWidth: 172 },
        { key: "customer", title: "客户", minWidth: 96 },
        { key: "merchant", title: "商户", minWidth: 126 },
        { key: "product", title: "商品", minWidth: 140 },
        { key: "unitPrice", title: "单价", width: 100, align: "right", render: row => currency.format(row.unitPrice / 100) },
        { key: "quantity", title: "数量", width: 70, align: "right" },
        { key: "amount", title: "金额", width: 100, align: "right", render: row => currency.format(row.unitPrice * row.quantity / 100) },
        { key: "tradedAt", title: "交易时间", minWidth: 172, render: row => dateTime.format(row.tradedAt) },
        { key: "status", title: "交易状态", width: 100, render: row => <span className="showcase-list-status" data-tone={row.status.tone}>{row.status.label}</span> },
        { key: "source", title: "交易来源", minWidth: 108 },
        { key: "salesperson", title: "业务员", minWidth: 96 },
    ];

    return <div className="showcase-list-demo">
        <div className="showcase-list-controls">
            <JuSelect label="表格风格" value={appearance}
                options={[{ value: "striped", label: "斑马纹表格" }, { value: "status", label: "状态表格" }]}
                onValueChange={value => setAppearance(value === "status" ? "status" : "striped")} />
            <JuInput label={`组件最大宽度 · ${width}px`} type="range" min={340} max={1400} value={width}
                onChange={event => setWidth(event.currentTarget.valueAsNumber)} />
            <JuInput label={`组件最大高度 · ${height}px`} type="range" min={180} max={650} value={height}
                onChange={event => setHeight(event.currentTarget.valueAsNumber)} />
        </div>
        {scenarios.map(scenario => <OrderListExample key={scenario.title}
            scenario={scenario} initialOrders={initialOrders} columns={columns}
            appearance={appearance} width={width} height={height} now={now} />)}
    </div>;
}
