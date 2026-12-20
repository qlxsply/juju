import "./JuRevealText.css";
import { useState } from "react";

export function JuRevealText({ label, value }: { label: string; value: string }) {
    const [revealed, setRevealed] = useState<string>();
    if (revealed === value) return <span className="ju-revealed-text">{value || "—"}</span>;
    return <button type="button" className="ju-reveal-text" aria-label={`显示${label}`}
        title={`点击显示${label}`} onClick={() => setRevealed(value)}>******</button>;
}
