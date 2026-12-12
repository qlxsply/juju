export type ServiceErrorCode =
    | "invalidInput" | "conflict" | "busy" | "stopped"
    | "timeout" | "outcomeUnknown" | "operationFailed";

interface ErrorDetails {
    code: ServiceErrorCode;
    message: string;
    retryable: boolean;
}

export class ToolServiceError extends Error {
    readonly details: ErrorDetails;

    constructor(details: ErrorDetails) {
        super(details.message);
        this.name = "ToolServiceError";
        this.details = details;
    }
}

export function decodeServiceError(reason: unknown): Error {
    if (reason instanceof Error) return reason;
    if (typeof reason === "object" && reason !== null
        && "code" in reason && typeof reason.code === "string"
        && "message" in reason && typeof reason.message === "string"
        && "retryable" in reason && typeof reason.retryable === "boolean") {
        return new ToolServiceError(reason as ErrorDetails);
    }
    return new Error(String(reason));
}
