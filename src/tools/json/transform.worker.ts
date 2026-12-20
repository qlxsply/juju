import { inspect, transform, type Request } from "./transform";

self.onmessage = ({ data }: MessageEvent<Request | string>) => {
    try {
        self.postMessage({ value: typeof data === "string" ? inspect(data) : transform(data) });
    } catch (error) {
        self.postMessage({ error: error instanceof Error ? error.message : String(error) });
    }
};
