import { clsx } from "clsx";
import showcase from "./showcase.module.css";
import tokens from "./tokens.module.css";
import type { ReactNode } from "react";

export function ShowcaseExample({ title, description, code, children, wide = false }: {
    title: string;
    description: string;
    code?: string;
    children: ReactNode;
    wide?: boolean;
}) {
    return (
        <article className={clsx(showcase.example, wide && showcase.exampleWide)}>
            <div className={tokens.colorTokenContent}>
                <div className={tokens.tokenDetailHeading}><h2>{title}</h2>{code && <code>{code}</code>}</div>
                <p>{description}</p>
            </div>
            <div className={showcase.examplePreview}>{children}</div>
        </article>
    );
}
