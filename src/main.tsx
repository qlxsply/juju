import { mount } from "./mount";
import { App } from "./app/App";

const query = new URLSearchParams(location.search);
if (query.has("builtin") || query.has("tool")) {
    void import("./tool");
} else if (query.get("window") === "settings") {
    void import("./settings");
} else {
    mount(<App />);
}
