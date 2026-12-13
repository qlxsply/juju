import type { ReactNode } from "react";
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
    return (
        <TabsRoot className="ju-tabs" defaultValue={tabs[0]?.id} value={value} onValueChange={onValueChange}>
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
            {tabs.map((tab) => (
                <TabsContent
                    className="ju-tab-content"
                    forceMount={keepMounted ? true : undefined}
                    hidden={keepMounted && tab.id !== value ? true : undefined}
                    key={tab.id}
                    value={tab.id}
                >
                    {tab.content}
                </TabsContent>
            ))}
        </TabsRoot>
    );
}
