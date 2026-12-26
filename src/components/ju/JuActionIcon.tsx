import { actionIconDefinitions, type ActionIconName } from "./action-icon-definitions";

export function JuActionIcon({ name, className, color = "currentColor" }: {
    name: ActionIconName;
    className?: string;
    color?: string;
}) {
    return <svg aria-hidden="true" className={className} width="16" height="16" viewBox="-1 -1 22 22"
        fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d={actionIconDefinitions[name].path} />
    </svg>;
}
