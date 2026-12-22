"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";

import { cn } from "@/lib/utils";

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;
export const DialogTitle = DialogPrimitive.Title;
export const DialogDescription = DialogPrimitive.Description;

/**
 * Put focus back where it came from when the dialog closes.
 *
 * Radix's modal content does not use FocusScope's own restore. It always
 * calls `event.preventDefault()` on close-auto-focus and focuses
 * `context.triggerRef.current` instead — and that ref is populated only
 * by `<DialogTrigger>`. Every dialog in this app is opened from state
 * (a hamburger button's onClick, a Filters button, ⌘K), so the ref is
 * null, Radix focuses nothing, and focus falls to `<body>`.
 *
 * The visible cost is to keyboard and screen-reader users: open the
 * mobile menu, press Escape, and you are returned to the top of the
 * document with every header control to tab through again. Verified in
 * a real browser — the focus trail after Escape was `focusout` from the
 * close button and then no `focusin` at all.
 *
 * So the opener is captured here instead, in `onOpenAutoFocus`. That is
 * the one moment it can be read: FocusScope dispatches that event before
 * it moves focus into the panel, so `document.activeElement` is still
 * the control the user activated. A mount effect is too late — and a
 * mount effect on this component would be wrong anyway, since callers
 * render `<SheetContent>` unconditionally inside `<Dialog>` and it is
 * the portal underneath that mounts and unmounts with `open`.
 *
 * Restoring then has to prevent default and focus the element itself:
 * standing aside would just let Radix's handler run and blank the focus.
 *
 * Callers can still pass their own handlers; Radix composes theirs ahead
 * of these and skips these if the caller prevents default.
 */
function useRestoreFocusOnClose() {
  const opener = React.useRef<HTMLElement | null>(null);

  const onOpenAutoFocus = React.useCallback(() => {
    opener.current =
      document.activeElement instanceof HTMLElement &&
      document.activeElement !== document.body
        ? document.activeElement
        : null;
  }, []);

  const onCloseAutoFocus = React.useCallback((event: Event) => {
    const element = opener.current;
    opener.current = null;
    /*
     * A trigger that unmounted while the dialog was open — a route
     * change, a conditional header — leaves nothing sensible to return
     * to, and so does a dialog opened with no focused control at all
     * (⌘K from a bare page). Radix's fallback is then the honest
     * outcome; inventing a focus target would be worse than none.
     */
    if (!element?.isConnected) return;
    event.preventDefault();
    element.focus({ preventScroll: true });
  }, []);

  return { onOpenAutoFocus, onCloseAutoFocus };
}

function Overlay({ className }: { className?: string }) {
  return (
    <DialogPrimitive.Overlay
      className={cn(
        "fixed inset-0 z-[95] bg-black/60 backdrop-blur-sm data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0",
        className,
      )}
    />
  );
}

/** Centred modal. */
export const DialogContent = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
    showClose?: boolean;
  }
>(({ className, children, showClose = true, onOpenAutoFocus, onCloseAutoFocus, ...props }, ref) => {
  const restore = useRestoreFocusOnClose();
  return (
  <DialogPrimitive.Portal>
    <Overlay />
    <DialogPrimitive.Content
      ref={ref}
      className={cn(
        "fixed left-1/2 top-[12vh] z-[96] w-[min(640px,calc(100vw-2rem))] -translate-x-1/2 rounded-2xl border border-line-strong bg-surface-2/95 shadow-[0_40px_100px_-28px_rgb(0_0_0/0.75)] backdrop-blur-xl",
        "data-[state=open]:animate-pop",
        className,
      )}
      onOpenAutoFocus={onOpenAutoFocus ?? restore.onOpenAutoFocus}
      onCloseAutoFocus={onCloseAutoFocus ?? restore.onCloseAutoFocus}
      {...props}
    >
      {children}
      {showClose && (
        <DialogPrimitive.Close
          aria-label="Close"
          className="absolute right-3.5 top-3.5 rounded-md p-1.5 text-muted-2 transition-colors hover:text-foreground"
        >
          <X className="size-4" />
        </DialogPrimitive.Close>
      )}
    </DialogPrimitive.Content>
  </DialogPrimitive.Portal>
  );
});
DialogContent.displayName = "DialogContent";

/** Edge-anchored panel, used for mobile nav and the filter drawer. */
export const SheetContent = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
    side?: "left" | "right" | "bottom";
  }
>(({ className, children, side = "left", onOpenAutoFocus, onCloseAutoFocus, ...props }, ref) => {
  const restore = useRestoreFocusOnClose();
  return (
  <DialogPrimitive.Portal>
    <Overlay />
    <DialogPrimitive.Content
      ref={ref}
      className={cn(
        "fixed z-[96] flex flex-col border-line-strong bg-background shadow-[0_40px_100px_-28px_rgb(0_0_0/0.75)]",
        side === "left" &&
          "inset-y-0 left-0 w-[min(320px,85vw)] border-r data-[state=open]:animate-in data-[state=open]:slide-in-from-left data-[state=closed]:animate-out data-[state=closed]:slide-out-to-left",
        side === "right" &&
          "inset-y-0 right-0 w-[min(400px,90vw)] border-l data-[state=open]:animate-in data-[state=open]:slide-in-from-right data-[state=closed]:animate-out data-[state=closed]:slide-out-to-right",
        side === "bottom" &&
          "inset-x-0 bottom-0 max-h-[85vh] rounded-t-2xl border-t data-[state=open]:animate-in data-[state=open]:slide-in-from-bottom data-[state=closed]:animate-out data-[state=closed]:slide-out-to-bottom",
        className,
      )}
      onOpenAutoFocus={onOpenAutoFocus ?? restore.onOpenAutoFocus}
      onCloseAutoFocus={onCloseAutoFocus ?? restore.onCloseAutoFocus}
      {...props}
    >
      {children}
      <DialogPrimitive.Close
        aria-label="Close"
        className="absolute right-3.5 top-3.5 rounded-md p-1.5 text-muted-2 transition-colors hover:text-foreground"
      >
        <X className="size-4" />
      </DialogPrimitive.Close>
    </DialogPrimitive.Content>
  </DialogPrimitive.Portal>
  );
});
SheetContent.displayName = "SheetContent";
