import { PlaceholderWindow } from "../../components/shell/PlaceholderWindow";
import manifest from "./manifest.json";

export default function EchoWindow() {
    return <PlaceholderWindow title={manifest.title} />;
}
