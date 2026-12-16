import type AirDatepicker from "air-datepicker";
import { registerOperation } from "../../sdk/operation";

// Air Datepicker's hide() synchronously blurs the input. This focus round-trip
// must neither save a field draft nor immediately reopen the calendar.
const restoring = new WeakSet<HTMLInputElement>();

export function restoringPickerFocus(input: HTMLInputElement) {
    return restoring.has(input);
}

export function registerPicker(picker: AirDatepicker<HTMLInputElement>) {
    return registerOperation(() => {
        const input = picker.$el;
        restoring.add(input);
        try {
            picker.hide();
            input.focus({ preventScroll: true });
        } finally { restoring.delete(input); }
    }, "popup");
}

export function showPicker(picker: AirDatepicker<HTMLInputElement> | null) {
    if (!picker || restoring.has(picker.$el)) return;
    if (picker.visible && !picker.$datepicker.isConnected) {
        (picker as unknown as { visible: boolean }).visible = false;
    }
    if (!picker.visible) picker.show();
    picker.$datepicker.classList.add("-juju-visible-");
}
