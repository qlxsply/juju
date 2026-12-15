import type { ReactNode } from "react";
import "./JuExplorer.css";

export function JuDescriptions({ title, items }: {
    title: string;
    items: readonly { label: string; value: ReactNode; wide?: boolean }[];
}) {
    return <section className="ju-descriptions">
        <h3>{title}</h3>
        <dl>{items.map(({ label, value, wide }) => <div key={label} data-wide={wide || undefined}>
            <dt>{label}</dt><dd>{value === "" || value == null ? "—" : value}</dd>
        </div>)}</dl>
    </section>;
}
