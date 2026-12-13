import { useRef, useState } from "react";
import { JuButton, JuDialog, JuInput, JuList, JuListRowActions, JuSelect, type JuListColumn, type JuListTone } from "../../components/ju";

interface DemoConnection {
    id: number;
    name: string;
    host: string;
    port: number;
    user: string;
    database: string;
    tone: JuListTone;
}

const initial: DemoConnection[] = [
    { id: 1, name: "127.0.0.1", host: "127.0.0.1", port: 3306, user: "root", database: "demo", tone: "success" },
    { id: 2, name: "本地环回", host: "127.0.0.1", port: 3306, user: "root", database: "", tone: "neutral" },
    { id: 3, name: "localhost", host: "localhost", port: 3306, user: "demo", database: "sample", tone: "danger" },
];
const states: Record<JuListTone, string> = { neutral: "未测试", success: "连接成功", danger: "连接失败", warning: "警告" };
const tones: JuListTone[] = ["neutral", "success", "danger", "warning"];

export function ListDemo() {
    const [rows, setRows] = useState(initial);
    const [appearance, setAppearance] = useState<"status" | "striped">("status");
    const [width, setWidth] = useState(1400);
    const [height, setHeight] = useState(340);
    const [detail, setDetail] = useState<DemoConnection | null>(null);
    const [editing, setEditing] = useState<DemoConnection | null>(null);
    const next = useRef(3);
    const add = () => {
        const id = ++next.current;
        setRows(current => [...current, { id, name: `模拟连接 ${id}`, host: `192.168.1.${id % 250 + 1}`,
            port: 3306, user: "demo", database: `demo_${id}`, tone: tones[id % tones.length] }]);
    };
    const columns: JuListColumn<DemoConnection>[] = [
        { key: "name", title: "连接名称", minWidth: 150 },
        { key: "host", title: "主机", minWidth: 150 },
        { key: "port", title: "端口", width: 80, align: "center" },
        { key: "user", title: "用户名", minWidth: 94 },
        { key: "database", title: "默认数据库", minWidth: 130, render: row => row.database || "—" },
        { key: "status", title: "状态", minWidth: 118, render: row => <span className="showcase-list-status" data-tone={row.tone}>{states[row.tone]}</span> },
        { key: "actions", title: "操作", width: 146, fixed: "right", render: row =>
            <JuListRowActions moreLabel={`更多操作：${row.name}`} actions={[
                { key: "test", label: "测试", onClick: () => setRows(current => current.map(item => item.id === row.id
                    ? { ...item, tone: item.tone === "success" ? "danger" : "success" } : item)) },
                { key: "edit", label: "编辑", onClick: () => setEditing(row) },
            ]} more={[{ key: "detail", label: "详情", onClick: () => setDetail(row) }]} /> },
    ];
    return <div className="showcase-list-demo">
        <div className="showcase-list-controls">
            <JuSelect label="表格风格" value={appearance}
                options={[{ value: "status", label: "状态表格" }, { value: "striped", label: "斑马纹表格" }]}
                onValueChange={value => setAppearance(value === "striped" ? "striped" : "status")} />
            <JuInput label={`组件最大宽度 · ${width}px`} type="range" min={340} max={1400} value={width}
                onChange={event => setWidth(event.currentTarget.valueAsNumber)} />
            <JuInput label={`组件最大高度 · ${height}px`} type="range" min={180} max={650} value={height}
                onChange={event => setHeight(event.currentTarget.valueAsNumber)} />
        </div>
        <JuList label="通用列表演示" rows={rows} columns={columns} rowKey="id" appearance={appearance}
            maxHeight={height} maxWidth={width} rowTone={row => row.tone}
            actions={[
                { key: "add", label: "新增", type: "primary", onClick: add },
                { key: "remove", label: "删除末条", disabled: !rows.length, onClick: () => setRows(current => current.slice(0, -1)) },
            ]} filter={{ fields: ["name", "host"], placeholder: "搜索连接名称或主机" }} />
        <JuDialog title="模拟连接详情" open={detail !== null} onOpenChange={open => { if (!open) setDetail(null); }}
            footer={<JuButton onClick={() => setDetail(null)}>关闭</JuButton>}>
            {detail && <p>{detail.name} · {detail.host}:{detail.port} · {states[detail.tone]}</p>}
        </JuDialog>
        <JuDialog title="编辑模拟连接" open={editing !== null} onOpenChange={open => { if (!open) setEditing(null); }}
            footer={<JuButton disabled={!editing?.name.trim()} onClick={() => {
                if (!editing) return;
                setRows(current => current.map(row => row.id === editing.id ? { ...editing, name: editing.name.trim() } : row));
                setEditing(null);
            }}>保存</JuButton>}>
            {editing && <JuInput label="连接名称" required value={editing.name}
                onChange={event => setEditing({ ...editing, name: event.currentTarget.value })} />}
        </JuDialog>
    </div>;
}
