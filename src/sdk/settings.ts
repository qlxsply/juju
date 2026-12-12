export interface ToolSettingsProps {
    refresh: number;
    reportError: (error: string) => void;
    globalShortcutConflict?: (candidate: string) => string | null;
}
