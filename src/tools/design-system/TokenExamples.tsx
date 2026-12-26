import { clsx } from "clsx";
import tokens from "./tokens.module.css";
import { useEffect, useState, type CSSProperties } from "react";
import { Plus } from "lucide-react";
import { colorTokenDetails, designTokens, layerGroups, layoutTokenDetails, type TokenCategory } from "../../design-system/tokens";

export function TokenExamples({ category }: { category: TokenCategory }) {
    return (
        <div className={tokens.colorTokenGrid}>
            {category === "层级" && <div className={tokens.colorTokenContent}>
                <p>局部层级在组件内比较，窗口浮层在所属页面或对话框中比较。每个对话框独立管理内部浮层，后打开的对话框连同遮罩一起覆盖上一层。</p>
                <p>交互示例：<a href="#list">固定表头与操作列</a> · <a href="#dialog">嵌套浮层与焦点恢复</a></p>
            </div>}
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
        <div className={tokens.tokenCard}>
            <span
                aria-hidden="true"
                className={tokens.tokenPreview} data-example={sample}
                style={{ "--design-token": `var(${variable})` } as CSSProperties}
            />
            <span className={tokens.tokenName}>{name}</span>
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
            if (!resolvedColor.startsWith("rgb")) {
                setColor(resolvedColor);
                return;
            }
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
        <article className={tokens.colorToken} data-token={variable} style={{
            "--design-token": `var(${variable})`,
            "--example-foreground": variable.startsWith("--window-close-") ? "var(--window-close-foreground)"
                : variable === "--destructive" ? "var(--destructive-foreground)" : "var(--primary-foreground)",
        } as CSSProperties}>
            <span className={tokens.colorTokenSwatch} aria-hidden="true" />
            <div className={tokens.colorTokenContent}>
                <div className={tokens.tokenDetailHeading}><h2>{name}</h2><code>{variable}</code><code>{color || "读取颜色中…"}</code></div>
                <p>{detail.usage}</p>
            </div>
            <div className={tokens.colorTokenExample} data-example={detail.example} aria-label={`${name}使用示例`}>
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
        <article className={clsx(tokens.colorToken, tokens.layoutToken)} data-token={variable} style={{ "--design-token": `var(${variable})` } as CSSProperties}>
            <span aria-hidden="true" className={tokens.tokenPreview} data-example={sample} />
            <div className={tokens.colorTokenContent}>
                <div className={tokens.tokenDetailHeading}><h2>{name}</h2><code>{variable}</code><code>{value}</code></div>
                <p>{detail.usage}</p>
            </div>
            {detail.example === "motion" ? <MotionTokenExample variable={variable} label={name} /> : detail.example === "layer" ? <LayerTokenExample variable={variable} label={name} /> : (
                <div className={tokens.layoutTokenExample} data-example={detail.example} aria-label={`${name}使用示例`}>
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
            className={tokens.motionTokenExample}
            data-active={active}
            style={{
                "--example-duration": isEasing ? "var(--duration-normal)" : `var(${variable})`,
                "--example-easing": isEasing ? `var(${variable})` : "var(--ease-standard)",
            } as CSSProperties}
        >
            <button type="button" className={tokens.motionTokenTrigger} aria-label={`${label}使用示例`} aria-pressed={active} onClick={() => setActive((current) => !current)}>
                {active ? "反向播放" : "播放示例"}
            </button>
            <div className={tokens.motionTokenLane}><span>原速</span><span className={tokens.motionTokenTrack}><span className={tokens.motionTokenThumb} /></span></div>
            <div className={tokens.motionTokenLane}><span>慢放（时长×5）</span><span className={clsx(tokens.motionTokenTrack, tokens.isSlow)}><span className={tokens.motionTokenThumb} /></span></div>
            {isEasing && <div className={tokens.motionTokenLane}><span>线性对照（时长×5）</span><span className={clsx(tokens.motionTokenTrack, tokens.isSlow, tokens.isLinear)}><span className={tokens.motionTokenThumb} /></span></div>}
        </div>
    );
}

function LayerTokenExample({ variable, label }: { variable: string; label: string }) {
    const group = layerGroups.find(group => group.layers.some(layer => layer.variable === variable));
    if (!group) return null;
    const index = group.layers.findIndex(layer => layer.variable === variable);
    const start = Math.max(0, Math.min(index - 1, group.layers.length - 4));
    const layerExamples = group.layers.slice(start, start + 4).reverse();
    return (
        <div className={tokens.layerTokenExample} role="img" aria-label={`${group.name}，${label}附近的层级，从高到低：${layerExamples.map(layer => layer.label).join("、")}`}>
            {layerExamples.map((layer, index) => (
                <span
                    key={layer.variable}
                    className={clsx(tokens.layerTokenItem, layer.variable === variable && tokens.isCurrent)} data-index={index}
                    style={{ zIndex: `var(${layer.variable})` }}
                >
                    {layer.label}
                </span>
            ))}
        </div>
    );
}
