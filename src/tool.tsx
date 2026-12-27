import "air-datepicker/air-datepicker.css";
import { Suspense, useEffect, useState, type ComponentType, type ReactNode } from "react";
import { mount } from "./mount";
import { WindowSession } from "./app/App";
import { builtinRoute } from "./tools/builtins";
import { TimeContextProvider } from "./components/date-time/time-context-provider";
import { WindowFrame } from "./components/shell/WindowFrame";
import { JuLoading } from "./components/ju/JuLoading";
import { windowReadiness } from "./sdk/windows/window-readiness";

const route = builtinRoute(location.search);
const start = performance.now();
const loaded = route?.tool.loadView().then(
    module => {
        performance.mark("tool-module", { detail: Math.round(performance.now() - start) });
        return { View: module.default };
    },
    (error: unknown) => ({ error }),
);

function Content({ children }: { children: ReactNode }) {
    useEffect(() => windowReadiness.mark("builtin-content"), []);
    return children;
}

export function ToolWindow() {
    const [View, setView] = useState<ComponentType<{ view: string }> | null>(null);
    useEffect(() => {
        let active = true;
        void loaded?.then(result => {
            if (!active) return;
            if ("error" in result) setView(() => { throw result.error; });
            else setView(() => result.View);
        });
        return () => { active = false; };
    }, []);
    if (!route) return <p role="alert">工具入口不存在</p>;
    return <WindowSession builtin={route}>{({ requestClose }) => <TimeContextProvider>
        <WindowFrame spec={route.window} icon={route.tool.icon} onClose={requestClose}>
            <Suspense fallback={<JuLoading label="正在加载工具" />}>
                {View ? <Content><View view={route.view} /></Content> : <JuLoading label="正在加载工具" />}
            </Suspense>
        </WindowFrame>
    </TimeContextProvider>}</WindowSession>;
}

mount(<ToolWindow />);
