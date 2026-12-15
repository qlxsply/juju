import { useEffect, useState } from "react";
import { Temporal } from "@js-temporal/polyfill";
import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { JuDateTimePicker, JuScrollArea, JuSelect } from "../../components/ju";
import { TimeContextStore, useTimeContext } from "../../components/date-time/time-context";
import { useThemeStore } from "../../design-system/theme-store";
import { tokenCategories } from "../../design-system/tokens";
import { useWindowEscape } from "../../hooks/useWindowEscape";
import { configDefault } from "../../sdk/config-defaults";
import { closeCurrentToolWindow } from "../../services/desktop";
import { componentPageGroups, listPage, type ShowcasePage } from "./component-pages";
import { TokenExamples } from "./TokenExamples";
import declarations from "./config-declarations.json";

const tokenPages: ShowcasePage[] = tokenCategories.map((category) => ({
    id: `token-${category}`,
    title: category,
    content: <TokenExamples category={category} />,
}));

const pageGroups: { title: string; pages: ShowcasePage[] }[] = [
    {
        title: "设计令牌",
        pages: tokenPages,
    },
    ...componentPageGroups,
];

const pageLinks = new Map<string, ShowcasePage>(pageGroups.flatMap((group) =>
    group.pages.map((page) => [`#${encodeURIComponent(page.id)}`, page] as const)));

function locationPage() {
    return pageLinks.get(window.location.hash) ??
        (new URLSearchParams(window.location.search).get("demo") === "list" ? listPage : tokenPages[0]);
}

function openPreviewClock() {
    const instant = Temporal.Now.instant();
    return { openedAt: instant.toString(), now: instant.toString({ smallestUnit: "minute" }) };
}

export default function DesignSystemShowcase() {
    useWindowEscape(() => { void closeCurrentToolWindow().catch((error: unknown) => console.error("无法关闭设计系统工作台：", error)); },
        configDefault(declarations, "closeShowcase", "string", "shortcut"));
    const appTime = useTimeContext();
    const [page, setPage] = useState(locationPage);
    const { componentGuide } = page;
    const [timeZone, setTimeZone] = useState(appTime.timeZone);
    const [locale, setLocale] = useState(appTime.locale);
    const [preview, setPreview] = useState(openPreviewClock);
    const mode = useThemeStore((state) => state.mode);
    const setMode = useThemeStore((state) => state.setMode);
    const previewTime = { now: preview.now, timeZone, locale };
    const zones = [...new Set([appTime.timeZone, "Asia/Shanghai", "America/New_York", "UTC"])];
    const locales = new Map([
        [appTime.locale, appTime.locale],
        ["zh-CN", "中文（中国） · zh-CN"],
        ["en-US", "英语（美国） · en-US"],
    ]);

    useEffect(() => {
        const updatePage = () => setPage(locationPage());
        window.addEventListener("hashchange", updatePage);
        return () => window.removeEventListener("hashchange", updatePage);
    }, []);

    useEffect(() => {
        if (!isTauri()) return;
        let disposed = false;
        let unlisten: (() => void) | undefined;
        void listen("app:tool-window-reopened", () => {
            if (!disposed) setPreview(openPreviewClock());
        }).then((stop) => {
            if (disposed) stop();
            else unlisten = stop;
        }).catch((error: unknown) => console.error("无法监听工作台重开：", error));
        return () => {
            disposed = true;
            unlisten?.();
        };
    }, []);

    return (
        <div className="design-system-workbench">
            <div className="showcase-body">
                <JuScrollArea as="aside" className="showcase-sidebar">
                    <nav aria-label="设计系统导航">
                        {pageGroups.map((group) => (
                            <details key={group.title} open={group.pages.includes(page)}>
                                <summary>{group.title}</summary>
                                <div className="showcase-nav-children">
                                    {group.pages.map((item) => (
                                        <a key={item.id} className="showcase-nav-link" href={`#${encodeURIComponent(item.id)}`}
                                            aria-current={item === page ? "page" : undefined}>
                                            {item.title}
                                        </a>
                                    ))}
                                </div>
                            </details>
                        ))}
                    </nav>
                </JuScrollArea>
                <main className="showcase-main">
                    <JuScrollArea key={page.id} className="showcase-page-scroll" label={page.title}>
                        <div className="showcase-content">
                            {componentGuide && <section className="showcase-environment" aria-labelledby="showcase-environment-title">
                                <h2 className="showcase-region-title" id="showcase-environment-title">演示环境</h2>
                                <div className="showcase-environment-controls">
                                    <JuSelect label="应用主题" value={mode} onValueChange={(value) => setMode(value as typeof mode)}
                                        options={[
                                            { value: "system", label: "跟随系统" },
                                            { value: "light", label: "浅色" },
                                            { value: "dark", label: "深色" },
                                        ]} />
                                    <JuSelect label="预览时区" value={timeZone} onValueChange={setTimeZone}
                                        options={zones.map((zone) => ({ value: zone, label: zone }))} />
                                    <JuSelect label="语言地区" value={locale} onValueChange={setLocale}
                                        options={[...locales].map(([value, label]) => ({ value, label }))} />
                                    <JuDateTimePicker key={`${preview.openedAt}:${timeZone}:${locale}`} {...previewTime}
                                        label="预览时间" value={preview.now} required disambiguation="reject"
                                        hint={`示例共用的当前时间（UTC）：${preview.now}`}
                                        onChange={(value) => {
                                            if (!value) return;
                                            const now = Temporal.Instant.from(value).toString({ smallestUnit: "minute" });
                                            setPreview((current) => ({ ...current, now }));
                                        }} />
                                </div>
                            </section>}
                            {componentGuide && <section className="showcase-component-guide" aria-labelledby="showcase-guide-title">
                                <h2 className="showcase-region-title" id="showcase-guide-title">组件说明</h2>
                                <dl className="showcase-component-details">
                                    <dt>组件名称</dt>
                                    <dd><code>{componentGuide.name}</code></dd>
                                    <dt>代码文件</dt>
                                    <dd><code>{componentGuide.source}</code></dd>
                                    {componentGuide.implementation && <>
                                        <dt>共用实现</dt>
                                        <dd><code>{componentGuide.implementation}</code></dd>
                                    </>}
                                    <dt>提供的能力</dt>
                                    <dd>
                                        <ul>
                                            {componentGuide.capabilities.map((capability) => <li key={capability}>{capability}</li>)}
                                        </ul>
                                    </dd>
                                </dl>
                            </section>}
                            <TimeContextStore.Provider value={previewTime}>
                                <div className="showcase-example-list component-examples"
                                    role={componentGuide ? "region" : undefined}
                                    aria-labelledby={componentGuide ? "showcase-examples-title" : undefined}>
                                    {componentGuide && <p className="showcase-region-title" id="showcase-examples-title">使用样例</p>}
                                    {page.content}
                                </div>
                            </TimeContextStore.Provider>
                        </div>
                    </JuScrollArea>
                </main>
            </div>
        </div>
    );
}
