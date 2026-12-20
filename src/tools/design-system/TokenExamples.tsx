import "./tokens.css";
import { useEffect, useState, type CSSProperties } from "react";
import { Plus } from "lucide-react";
import { colorTokenDetails, designTokens, layoutTokenDetails, type TokenCategory } from "../../design-system/tokens";

export function TokenExamples({ category }: { category: TokenCategory }) {
    return (
        <div className="color-token-grid">
            {designTokens.filter((token) => token.category === category).map((token) => (
                category === "颜色"
                    ? <ColorToken key={token.variable} {...token} />
                    : layoutTokenDetails[token.variable]
                        ? <LayoutToken key={token.variable} {...token} />
                        : <TokenSwatch key={token.variable} {...token} />
            ))}
        </div>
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
                <div className="token-detail-heading"><h2>{name}</h2><code>{variable}</code><code>{color || "读取颜色中…"}</code></div>
                <p>{detail.usage}</p>
            </div>
            <div className={`color-token-example is-${detail.example}`} aria-label={`${name}使用示例`}>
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
                <div className="token-detail-heading"><h2>{name}</h2><code>{variable}</code><code>{value}</code></div>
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
