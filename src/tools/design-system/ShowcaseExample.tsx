import type { ReactNode } from "react";

export function ShowcaseExample({ title, description, code, children, wide = false }: {
    title: string;
    description: string;
    code?: string;
    children: ReactNode;
    wide?: boolean;
}) {
    return (
        <article className={`showcase-example${wide ? " showcase-example-wide" : ""}`}>
            <div className="color-token-content">
                <div className="token-detail-heading"><h2>{title}</h2>{code && <code>{code}</code>}</div>
                <p>{description}</p>
            </div>
            <div className="showcase-example-preview">{children}</div>
        </article>
    );
}
