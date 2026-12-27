import { useExitGuard } from "./useExitGuard.ts";
import { useLayoutEffect, useRef, useState } from "react";
import { useConfirmation } from "./ConfirmationDialog.tsx";

/** Remember only the in-memory form baseline, including values changed by custom selects. */
export function useEditorGuard(label: string, fields: unknown, busy: boolean) {
	const { confirm, confirmation } = useConfirmation();
	const value = JSON.stringify(fields);
	const [baseline, setBaseline] = useState(value);
	const resetting = useRef(false);
	useLayoutEffect(() => {
		if (resetting.current) {
			resetting.current = false;
			setBaseline(value);
		}
	});
	const dirty = baseline !== value;
	useExitGuard(dirty || busy);
	const reset = () => { resetting.current = true; };
	const leave = async (next: () => void) => {
		if (busy) return;
		if (dirty && !await confirm({
			title: "放弃未保存的" + label + "更改？",
			message: "取消可继续编辑。放弃后，未保存的内容将无法恢复。",
			confirmLabel: "放弃更改", destructive: true,
		})) return;
		reset();
		next();
	};
	return { dirty, leave, reset, confirm, confirmation };
}

export function editorErrorMessage(cause: unknown): string {
	const text = cause instanceof Error ? cause.message : String(cause);
	return text.replace(/^Error invoking remote method .*?: Error: /, "");
}

export function focusInvalid(form: Element, name: string) {
	const input = form.querySelector<HTMLElement>('[name="' + name + '"]');
	input?.focus({ preventScroll: true });
	input?.scrollIntoView({ block: "center" });
}
