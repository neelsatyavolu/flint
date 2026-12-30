import type { JSX, ReactNode, RefObject } from "react";
import { FloatingFocusManager, FloatingPortal, useDismiss, useFloating, useInteractions, useRole } from "@floating-ui/react";
import { leaveRef } from "../../lib/motion";
import styles from "./CommandPalette.module.css";

type Props = { label: string; initialFocus: RefObject<HTMLElement | null>; onDismiss: () => void; onKeyDown: (e: React.KeyboardEvent) => void; children: ReactNode };

/** The palette's own dialog shell: drops in on a spring, sinks out, Escape left to the palette so it can step back first. */
export function PaletteFrame({ label, initialFocus, onDismiss, onKeyDown, children }: Props): JSX.Element {
  const { refs, context } = useFloating({ open: true, onOpenChange: (o) => !o && onDismiss() });
  const { getFloatingProps } = useInteractions([useDismiss(context, { escapeKey: false, outsidePressEvent: "mousedown" }), useRole(context, { role: "dialog" })]);
  return (
    <FloatingPortal>
      <div ref={leaveRef("veil")} className={styles.overlay}>
        <FloatingFocusManager context={context} initialFocus={initialFocus} returnFocus>
          <div ref={refs.setFloating} data-panel="" aria-label={label} className={styles.panel} {...getFloatingProps({ onKeyDown })}>
            {children}
          </div>
        </FloatingFocusManager>
      </div>
    </FloatingPortal>
  );
}
