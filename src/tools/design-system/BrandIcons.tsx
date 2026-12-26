import { useState } from "react";
import { JuRadioGroup, JuSwitch } from "../../components/ju";
import { builtins } from "../builtins";
import metrics from "../../assets/icons/metrics.json";
import juju from "../../assets/icons/juju.png";
import jujuDev from "../../../src-tauri/icons/dev/64x64.png";
import jujuLarge from "../../../src-tauri/icons/128x128.png";
import jujuDevLarge from "../../../src-tauri/icons/dev/128x128.png";
import styles from "./brand-icons.module.css";

const toolImages = import.meta.glob<string>("/src/assets/icons/*/{64x64,128x128}.png", {
    eager: true, query: "?url", import: "default",
});
const sizes = [16, 20, 24, 32, 40, 64, 128];
const backgrounds = [
    { value: "light", label: "浅色" },
    { value: "dark", label: "深色" },
    { value: "selected", label: "选中" },
    { value: "transparent", label: "透明棋盘格" },
];

const icons = [
    { id: "juju", name: "JuJu", small: juju, large: jujuLarge, bounds: metrics.juju },
    { id: "juju-dev", name: "JuJu 开发版", small: jujuDev, large: jujuDevLarge, bounds: metrics["juju-dev"] },
    ...Object.entries(metrics).filter(([id]) => id !== "juju" && id !== "juju-dev").map(([id, bounds]) => {
        const iconPath = `/src/assets/icons/${id}/64x64.png`;
        const small = toolImages[iconPath];
        const large = toolImages[`/src/assets/icons/${id}/128x128.png`];
        const owners = builtins.filter(tool => tool.iconPath === iconPath);
        const name = owners.map(tool => tool.title).join("、") || id;
        return { id, name, order: owners[0]?.order ?? Infinity, small, large, bounds };
    }).sort((a, b) => a.order - b.order),
];

function CompositionGuides({ bounds }: { bounds: typeof metrics.juju }) {
    return <svg className={styles.guides} aria-hidden="true" viewBox="0 0 1024 1024" fill="none">
        <rect x={bounds.left} y={bounds.top} width={bounds.width} height={bounds.height}
            stroke="#f97316" vectorEffect="non-scaling-stroke" />
        <path d="M512 0V1024M0 512H1024" stroke="#0891b2" strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
        <path d="M1024 1024L0 0" stroke="#e11d48" vectorEffect="non-scaling-stroke" />
    </svg>;
}

export function BrandIcons() {
    const [background, setBackground] = useState("transparent");
    const [guides, setGuides] = useState(false);
    return <section className={styles.gallery}>
        <h2>应用与工具图标</h2>
        <p>原稿为 1024 × 1024 px 透明 PNG。主体四边各留 0～4 px，有方向的图形朝左上方约 45°，对称图形保持自然构图。</p>
        <div className={styles.controls}>
            <JuRadioGroup label="预览背景" options={backgrounds} value={background} onValueChange={setBackground} />
            <JuSwitch label="构图辅助线" checked={guides} onCheckedChange={setGuides} />
        </div>
        <p>名称下方为原稿有效宽高与像素占比（Alpha ≥ 128）。{guides && "蓝色为画布边界，橙色为图案外框，虚线为中心轴，红线为 45° 参考线。"}</p>
        <div className={styles.comparison}>
            <table aria-label="应用与工具图标尺寸对照" data-background={background}>
                <thead><tr>
                    <th scope="col">原稿数据</th>
                    {sizes.map(size => <th key={size} scope="col">{size} px</th>)}
                </tr></thead>
                <tbody>{icons.map(({ id, name, small, large, bounds }) => <tr key={id}>
                    <th scope="row">{name}
                        <span>{bounds.width} × {bounds.height} px</span>
                        <span>{(bounds.coverage * 100).toFixed(1)}%</span>
                    </th>
                    {sizes.map(size => <td key={size}>
                        <div className={styles.canvas}>
                            <img src={size > 64 ? large : small} width={size} height={size} alt="" />
                            {guides && <CompositionGuides bounds={bounds} />}
                        </div>
                    </td>)}
                </tr>)}</tbody>
            </table>
        </div>
    </section>;
}
