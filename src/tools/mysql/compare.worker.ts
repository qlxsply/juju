import { compareSnapshots } from "./compare";

self.onmessage = (event: MessageEvent<Parameters<typeof compareSnapshots>>) => {
    try {
        self.postMessage({ result: compareSnapshots(...event.data) });
    } catch (error) {
        self.postMessage({ error: error instanceof Error ? error.message : String(error) });
    }
};
