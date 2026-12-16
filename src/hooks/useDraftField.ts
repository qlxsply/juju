import { useLayoutEffect, useRef, type FocusEvent } from "react";

type Field = HTMLInputElement | HTMLTextAreaElement;
const edits = new WeakMap<HTMLElement, () => void>();
const cancelling = new WeakSet<Field>();
export function cancelFieldEdit(target: HTMLElement) {
    return edits.get(target);
}

export function beginFieldEdit(field: Field, cancel: () => void) {
    edits.set(field, () => {
        cancelling.add(field);
        try {
            cancel();
            field.blur();
            field.closest<HTMLElement>('[data-juju-layer="dialog"]')?.focus({ preventScroll: true });
        } finally { cancelling.delete(field); }
    });
}

export function endFieldEdit(field: Field) {
    edits.delete(field);
    return !cancelling.has(field);
}

/** A field owns only the draft since focus. Cancellation must not run blur-to-save. */
export function useDraftField<T extends Field>({ onFocus, onBlur, onCancelEdit }: {
    onFocus?: (event: FocusEvent<T>) => void;
    onBlur?: (event: FocusEvent<T>) => void;
    onCancelEdit?: (initial: string) => void;
} = {}) {
    const cancel = useRef(onCancelEdit);
    useLayoutEffect(() => { cancel.current = onCancelEdit; });
    return {
        onFocus(event: FocusEvent<T>) {
            const field = event.currentTarget;
            const initial = field.value;
            if (!field.readOnly) beginFieldEdit(field, () => {
                if (cancel.current) cancel.current(initial);
                else if (field.value !== initial) {
                    // Notify controlled React fields through the same input path as typing.
                    const prototype = field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
                    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(field, initial);
                    field.dispatchEvent(new Event("input", { bubbles: true }));
                }
            });
            onFocus?.(event);
        },
        onBlur(event: FocusEvent<T>) {
            if (endFieldEdit(event.currentTarget)) onBlur?.(event);
        },
    };
}
