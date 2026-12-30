import { cloneElement, useCallback, useEffect, useId, useRef, useState, type FocusEvent, type PointerEvent, type ReactElement, type Ref } from "react";
import { FloatingPortal, autoUpdate, flip, offset, shift, useFloating, useMergeRefs } from "@floating-ui/react";
import { Kbd } from "./Kbd";
import styles from "./Tooltip.module.css";

type Props = {
  label: string;
  /** Combo string shown as a hint, e.g. "e" or "mod+shift+z". */
  shortcut?: string;
  placement?: "top" | "bottom" | "left" | "right";
  delay?: number;
  children: ReactElement<{
    ref?: Ref<HTMLElement>;
    "aria-describedby"?: string;
    onPointerEnter?: (e: PointerEvent) => void;
    onPointerLeave?: (e: PointerEvent) => void;
    onPointerDown?: (e: PointerEvent) => void;
    onFocus?: (e: FocusEvent) => void;
    onBlur?: (e: FocusEvent) => void;
  } & Record<string, unknown>>;
};

function isFocusVisible(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return true;
  try {
    return target.matches(":focus-visible");
  } catch {
    return true;
  }
}

function FloatingTip({
  id,
  anchor,
  label,
  shortcut,
  placement,
  onClose,
}: {
  id: string;
  anchor: HTMLElement | null;
  label: string;
  shortcut?: string;
  placement: "top" | "bottom" | "left" | "right";
  onClose: () => void;
}) {
  const { refs, floatingStyles } = useFloating({
    open: true,
    placement,
    elements: { reference: anchor },
    whileElementsMounted: autoUpdate,
    middleware: [offset(6), flip(), shift({ padding: 8 })],
  });

  useEffect(() => {
    // Escape closes the tooltip and still reaches the dialog or composer behind it (one press, not two).
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <FloatingPortal>
      <div id={id} role="tooltip" ref={refs.setFloating} style={floatingStyles} className={styles.tip}>
        <span>{label}</span>
        {shortcut ? <Kbd combo={shortcut} /> : null}
      </div>
    </FloatingPortal>
  );
}

/** Keeps the trigger DOM node stable and mounts Floating UI only while the tooltip is open. */
export function Tooltip({ label, shortcut, placement = "bottom", delay = 450, children }: Props) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLElement | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tipId = useId();
  const ref = useMergeRefs([anchorRef, children.props.ref ?? null]);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const close = useCallback(() => {
    clearTimer();
    setOpen(false);
  }, [clearTimer]);

  useEffect(() => clearTimer, [clearTimer]);

  const describedBy = open
    ? (children.props["aria-describedby"] ? `${children.props["aria-describedby"]} ${tipId}` : tipId)
    : children.props["aria-describedby"];

  return (
    <>
      {cloneElement(children, {
        ...children.props,
        ref,
        "aria-describedby": describedBy,
        onPointerEnter: (e: PointerEvent) => {
          children.props.onPointerEnter?.(e);
          clearTimer();
          if (delay <= 0) setOpen(true);
          else timerRef.current = setTimeout(() => { timerRef.current = null; setOpen(true); }, delay);
        },
        onPointerLeave: (e: PointerEvent) => {
          children.props.onPointerLeave?.(e);
          close();
        },
        onPointerDown: (e: PointerEvent) => {
          children.props.onPointerDown?.(e);
          close();
        },
        onFocus: (e: FocusEvent) => {
          children.props.onFocus?.(e);
          if (isFocusVisible(e.target)) {
            clearTimer();
            setOpen(true);
          }
        },
        onBlur: (e: FocusEvent) => {
          children.props.onBlur?.(e);
          close();
        },
      })}
      {open ? <FloatingTip id={tipId} anchor={anchorRef.current} label={label} shortcut={shortcut} placement={placement} onClose={close} /> : null}
    </>
  );
}
