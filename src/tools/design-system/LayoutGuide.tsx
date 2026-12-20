import showcase from "./showcase.module.css";
import { useState } from "react";
import { JuButton, JuInput, JuList, JuSelect } from "../../components/ju";
import { ShowcaseExample } from "./ShowcaseExample";

const phi = (1 + Math.sqrt(5)) / 2;
const snap = (value: number) => Math.round(value / 4) * 4;
const rows = [
    { name: "紧凑按钮", height: 28, line: 16 },
    { name: "标准表单控件", height: 36, line: 20 },
    { name: "默认列表行", height: 40, line: 20 },
    { name: "窗口标题栏", height: 48, line: 20 },
];

export function LayoutGuide() {
    const [input, setInput] = useState("1200");
    const [side, setSide] = useState("long");
    const [keys, setKeys] = useState<Set<string | number>>(new Set());
    const size = snap(Number(input));
    const long = side === "long" ? size : snap(size * phi);
    const short = side === "short" ? size : snap(size / phi);
    return <>
        <ShowcaseExample title="窗口尺寸与黄金比例" wide
            description="先确定主尺寸，再将另一边取到最近的 4px 网格点。横向窗口以长边为宽，纵向窗口以长边为高。可用工作区和最小内容尺寸优先。">
            <JuSelect label="已知尺寸" value={side} onValueChange={setSide}
                options={[{ value: "long", label: "长边" }, { value: "short", label: "短边" }]} />
            <JuInput label="逻辑像素（px）" type="number" min={4} step={4} value={input}
                onChange={event => setInput(event.target.value)} />
            <output aria-live="polite">{Number(input) >= 4 && Number.isSafeInteger(long)
                ? `长边 ${long}px · 短边 ${short}px · 比例 ${(long / short).toFixed(4)}（目标 ${phi.toFixed(4)}）`
                : "请输入至少 4px 的尺寸"}</output>
        </ShowcaseExample>
        <ShowcaseExample title="按钮高度与间距网格" wide
            description="页面按 8px 排布，组件按 4px 排布，局部可用 2px 微调。固定控件用整数行高，悬停和聚焦时保持尺寸不变。">
            <div className={showcase.focusActions}>
                <JuButton size="compact">紧凑 28</JuButton>
                <JuButton>标准 36</JuButton>
                <JuButton size="large">大型 40</JuButton>
            </div>
        </ShowcaseExample>
        <ShowcaseExample title="列表行高与内容对齐" wide
            description="分隔线不占行高。移动鼠标或勾选时，复选框、文字和行底边应保持对齐。">
            <JuList label="固定区域尺寸" rows={rows} rowKey="name"
                selection={{ keys, onChange: setKeys, label: row => `选择${row.name}` }}
                columns={[
                    { key: "name", title: "区域" },
                    { key: "height", title: "高度（px）" },
                    { key: "line", title: "文字行高（px）" },
                ]} />
        </ShowcaseExample>
    </>;
}
