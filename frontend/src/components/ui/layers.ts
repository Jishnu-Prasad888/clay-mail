import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

/** Viewport rectangle of whatever opened a popover. */
export type Anchor = {
  top: number;
  left: number;
  width: number;
  height: number;
};

export function anchorOf(element: Element): Anchor {
  const rect = element.getBoundingClientRect();
  return {
    top: rect.top,
    left: rect.left,
    width: rect.width,
    height: rect.height,
  };
}

export type Placement = 'side' | 'below';

const MARGIN = 12;
const GAP = 8;

/**
 * Places a box beside the anchor (preferring the right, like Google
 * Calendar's event cards), or below it, kept inside the viewport.
 */
export function place(
  anchor: Anchor,
  size: { width: number; height: number },
  placement: Placement,
): { top: number; left: number; origin: string } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let top: number;
  let left: number;
  let originX = 'left';
  let originY = 'top';
  if (placement === 'below') {
    left = anchor.left;
    top = anchor.top + anchor.height + 4;
    if (top + size.height > vh - MARGIN) {
      top = Math.max(MARGIN, anchor.top - size.height - 4);
      originY = 'bottom';
    }
    if (left + size.width > vw - MARGIN) {
      left = Math.max(MARGIN, anchor.left + anchor.width - size.width);
      originX = 'right';
    }
  } else {
    const right = anchor.left + anchor.width + GAP;
    const leftSide = anchor.left - GAP - size.width;
    if (right + size.width <= vw - MARGIN) {
      left = right;
    } else if (leftSide >= MARGIN) {
      left = leftSide;
      originX = 'right';
    } else {
      // Not enough room on either side: centre over the anchor.
      left = Math.min(
        vw - MARGIN - size.width,
        Math.max(MARGIN, anchor.left + anchor.width / 2 - size.width / 2),
      );
      originX = 'center';
    }
    top = anchor.top + Math.min(anchor.height, 40) / 2 - 40;
  }
  top = Math.min(
    Math.max(MARGIN, top),
    Math.max(MARGIN, vh - MARGIN - size.height),
  );
  left = Math.min(
    Math.max(MARGIN, left),
    Math.max(MARGIN, vw - MARGIN - size.width),
  );
  return { top, left, origin: `${originY} ${originX}` };
}

type Layer = {
  ref: RefObject<HTMLElement | null>;
  close: RefObject<() => void>;
  escape: boolean;
  outside: boolean;
  ignore?: string;
};

// Open popovers, menus and dialogs, newest last: only the top one reacts to
// Escape or an outside click, so a menu inside a dialog closes on its own.
const layers: Layer[] = [];

function onLayerKey(event: KeyboardEvent) {
  const top = layers.at(-1);
  if (!top?.escape || event.key !== 'Escape' || event.defaultPrevented) return;
  event.preventDefault();
  event.stopPropagation();
  top.close.current();
}

function onLayerPointer(event: PointerEvent) {
  const top = layers.at(-1);
  const target = event.target;
  if (!top?.outside || !(target instanceof Node) || !top.ref.current) return;
  if (top.ref.current.contains(target)) return;
  if (top.ignore && target instanceof Element && target.closest(top.ignore))
    return;
  top.close.current();
}

/** Closes on Escape and on pointer-down outside the element. */
export function useDismiss(
  ref: RefObject<HTMLElement | null>,
  onClose: () => void,
  options: { escape?: boolean; outside?: boolean; ignore?: string } = {},
) {
  const { escape = true, outside = true, ignore } = options;
  const close = useRef(onClose);
  useLayoutEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const layer: Layer = { ref, close, escape, outside, ignore };
    if (layers.length === 0) {
      window.addEventListener('keydown', onLayerKey, true);
      window.addEventListener('pointerdown', onLayerPointer, true);
    }
    layers.push(layer);
    return () => {
      layers.splice(layers.indexOf(layer), 1);
      if (layers.length === 0) {
        window.removeEventListener('keydown', onLayerKey, true);
        window.removeEventListener('pointerdown', onLayerPointer, true);
      }
    };
  }, [escape, outside, ref, ignore]);
}

/** True while any popover, menu or dialog is open. */
export function hasOpenLayer(): boolean {
  return layers.length > 0;
}
