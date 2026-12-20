import "./JuTabs.css";
import { useState, type ReactNode } from "react";
import { TabsContent, TabsList, TabsRoot, TabsTrigger } from "../ui/tabs";

export interface JuTab {
    id: string;
    label: string;
    content: ReactNode;
}

export function JuTabs({ label, tabs, value, onValueChange, keepMounted }: {
    label: string; tabs: JuTab[]; value?: string;
    onValueChange?: (value: string) => void; keepMounted?: boolean;
}) {
    const [current, setCurrent] = useState<string>();
    const selected = value ?? (tabs.some(tab => tab.id === current) ? current : tabs[0]?.id);
    return (
        <TabsRoot className="ju-tabs" value={selected} onValueChange={id => {
            if (value === undefined) setCurrent(id);
            onValueChange?.(id);
        }}>
            <TabsList aria-label={label} className="ju-tabs-list">
                {tabs.map((tab) => (
                    <TabsTrigger
                        className="ju-tab-trigger"
                        key={tab.id}
                        value={tab.id}
                    >
                        {tab.label}
                    </TabsTrigger>
                ))}
            </TabsList>
            {tabs.filter(tab => keepMounted || tab.id === selected).map((tab) => (
                <TabsContent
                    className="ju-tab-content"
                    forceMount={keepMounted ? true : undefined}
                    hidden={tab.id !== selected}
                    key={tab.id}
                    value={tab.id}
                >
                    {tab.content}
                </TabsContent>
            ))}
        </TabsRoot>
    );
}
