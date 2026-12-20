import "./toto.css";
import { TotoToolWindow } from "./TotoToolWindow";
import { TotoHistoryWindow } from "./TotoHistoryWindow";
import { TotoReminderWindow } from "./TotoReminderWindow";
import { TotoDailyReviewWindow } from "./TotoDailyReviewWindow";

export default function TotoWindow({ view }: { view: string }) {
    switch (view) {
        case "main": return <TotoToolWindow />;
        case "history": return <TotoHistoryWindow />;
        case "reminder": return <TotoReminderWindow />;
        case "daily-review": return <TotoDailyReviewWindow />;
        default: return null;
    }
}
