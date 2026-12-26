import showcase from "./showcase.module.css";
import { useRef, useState } from "react";
import {
    filterListRows, JuInput, JuList, JuListPanel, JuListRowActions, JuListToolbar, JuSelect, JuSlider,
    type JuListColumn, type JuListTone,
} from "../../components/ju";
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
    };
}

const ignoreRowAction = () => undefined;
const actionsColumn: JuListColumn<DemoOrder> = {
    key: "actions", title: "操作", width: 146, fixed: "right",
    render: (order) => <JuListRowActions moreLabel={`更多操作：${order.orderNo}`} actions={[
        { key: "edit", label: "编辑", onClick: ignoreRowAction },
        { key: "detail", label: "详情", onClick: ignoreRowAction },
        { key: "cancel", label: "取消订单", tone: "warning", onClick: ignoreRowAction },
        { key: "remove", label: "删除", tone: "danger", onClick: ignoreRowAction },
    ]} />,
};

function useOrderDemo() {
    const time = useTimeContext();
    const now = Date.parse(time.now);
    const [orders, setOrders] = useState(() => Array.from({ length: 8 }, (_, index) => createOrder(index + 1, now)));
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
        { key: "status", title: "交易状态", width: 100, render: row => <span className={showcase.listStatus} data-tone={row.status.tone}>{row.status.label}</span> },
        { key: "source", title: "交易来源", minWidth: 108 },
        { key: "salesperson", title: "业务员", minWidth: 96 },
    ];

    return { now, orders, setOrders, columns };
}

export function ListDemo() {
    const { orders, columns } = useOrderDemo();
    const [keys, setKeys] = useState(new Set<string | number>());
    const [appearance, setAppearance] = useState<"status" | "striped">("striped");
    const [width, setWidth] = useState(1400);
    const [height, setHeight] = useState(340);

    return <div className={showcase.listDemo}>
        <div className={showcase.listControls}>
            <JuSelect label="表格风格" value={appearance}
                options={[{ value: "striped", label: "斑马纹表格" }, { value: "status", label: "状态表格" }]}
                onValueChange={value => setAppearance(value === "status" ? "status" : "striped")} />
            <JuSlider label="表格最大宽度" min={340} max={1400} value={width}
                formatValue={value => `${value} px`} onValueChange={setWidth} />
            <JuSlider label="表格最大高度" min={180} max={650} value={height}
                formatValue={value => `${value} px`} onValueChange={setHeight} />
        </div>
        <ShowcaseExample title="纯列表" description="直接展示订单。调整表格风格和最大尺寸，观察表头与滚动区域。" wide>
            <JuList label="订单列表" rows={orders} columns={columns} rowKey="orderNo" appearance={appearance}
                maxWidth={width} maxHeight={height} rowTone={row => row.status.tone} />
        </ShowcaseExample>
        <ShowcaseExample title="多选列表与固定列" description="勾选表头可全选或取消全选。调低表格高度后双向滚动，观察固定表头和最右操作列的交叉区域。" wide>
            <JuList label="多选订单" rowKey="orderNo" columns={[...columns, actionsColumn]} maxHeight={height} maxWidth={width}
                rows={orders} appearance={appearance} rowTone={row => row.status.tone}
                selection={{ keys, onChange: setKeys, label: row => `选择订单 ${row.orderNo}` }} />
        </ShowcaseExample>
    </div>;
}

export function ListPanelExamples() {
    const { now, orders, setOrders, columns } = useOrderDemo();
    const [keys, setKeys] = useState(new Set<string | number>());
    const [search, setSearch] = useState("");
    const nextSequence = useRef(orders.length + 1);
    const searchLabel = "搜索订单号/客户/商户";
    const visibleOrders = filterListRows(orders, search, ["orderNo", "customer", "merchant"]);

    function addOrder() {
        const order = createOrder(nextSequence.current++, now);
        setOrders(current => [...current, order]);
    }

    return <ShowcaseExample title="工具栏与多选列表" description="通过工具栏新增、移除或筛选订单。表头仅切换当前筛选结果，隐藏的订单保留选择。" wide>
        <JuListPanel>
            <JuListToolbar
                actions={[
                    { key: "add", label: "新增", variant: "primary", onClick: addOrder },
                    { key: "remove", label: "移除末条", disabled: !orders.length,
                        onClick: () => {
                            const last = orders.at(-1);
                            if (!last) return;
                            const next = new Set(keys);
                            next.delete(last.orderNo);
                            setKeys(next);
                            setOrders(current => current.slice(0, -1));
                        } },
                ]}
                filters={<JuInput label={searchLabel} labelHidden type="search" placeholder={searchLabel}
                    value={search} onChange={event => setSearch(event.currentTarget.value)} />} />
            <JuList label="订单管理列表" rows={visibleOrders} columns={[...columns, actionsColumn]} rowKey="orderNo"
                selection={{ keys, onChange: setKeys, label: row => `选择订单 ${row.orderNo}` }}
                maxHeight={340} emptyMessage={orders.length ? "暂无匹配记录" : "暂无数据"} />
        </JuListPanel>
    </ShowcaseExample>;
}
