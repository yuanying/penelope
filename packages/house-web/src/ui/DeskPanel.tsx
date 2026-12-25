import { useLayerDismissal } from "@astryxdesign/core/Layer";
import { type MouseEvent, type ReactNode, useLayoutEffect, useRef } from "react";

// A pointer press moves focus before click. Remember the editor it came
// from so closing approvals can put the caret back in the draft.
export function useDeskEntry(onOpen: (from: HTMLElement) => void) {
  const previous = useRef<HTMLElement | null>(null);
  return {
    onPointerDown() {
      const field = document.activeElement;
      previous.current = field instanceof HTMLElement && field.isContentEditable ? field : null;
    },
    onClick(event: MouseEvent<HTMLButtonElement>) {
      onOpen(previous.current ?? event.currentTarget);
      previous.current = null;
    },
  };
}

export function DeskPanel({ wide, phone, label, className, close, closeWideOnEscape = true, children }: {
  closeWideOnEscape?: boolean;
  wide: boolean; phone: boolean; label: string; className: string; close: () => void; children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { shouldDismissOnCloseRequest } = useLayerDismissal({
    isActive: !wide, getContainer: () => dialog.current, onDismiss: close,
  });
  useLayoutEffect(() => {
    if (dialog.current && !dialog.current.open) {
      dialog.current.showModal();
      dialog.current.querySelector("h2")?.focus();
    }
  }, [wide]);
  const classes = "side-desk " + className;
  return wide ? (
    <aside className={classes} aria-label={label} onKeyDown={(event) => {
      if (closeWideOnEscape && event.key === "Escape" && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229 && !event.defaultPrevented &&
          !document.querySelector('dialog[open], [aria-modal="true"]')) {
        event.preventDefault();
        close();
      }
    }}>{children}</aside>
  ) : (
    <dialog className={classes + " profile-drawer"} ref={dialog} aria-label={label} closedby={phone ? undefined : "any"}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) event.preventDefault();
      }}
      onCancel={(event) => {
        if (event.currentTarget !== event.target) return;
        event.preventDefault();
        if (shouldDismissOnCloseRequest()) close();
      }}>{children}</dialog>
  );
}
