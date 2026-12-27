"use client";

import type { FocusEvent, ReactNode } from "react";

/** Native Tab order and focused-region arrow scrolling are preserved.
 * The browser's default focus scrolling can leave a cell behind the sticky
 * label or outside the horizontal viewport, especially on wrap from header
 * to footer. Correct horizontal scrolling only inside this table; on mobile
 * also expose a focused control obscured by the existing fixed bottom bar.
 */
function revealFocusedControl(event: FocusEvent<HTMLDivElement>) {
  const viewport = event.currentTarget, target = event.target;
  if (target === viewport || !(target instanceof HTMLElement)) return;
  requestAnimationFrame(() => {
    if (!viewport.isConnected || !viewport.contains(target) || document.activeElement !== target) return;
    const area = viewport.getBoundingClientRect();
    const left = area.left + viewport.clientLeft;
    const right = left + viewport.clientWidth;
    const rowLabel = target.closest("tr")?.firstElementChild;
    const labelRight = rowLabel && getComputedStyle(rowLabel).position === "sticky"
      ? Math.min(right, Math.max(left, rowLabel.getBoundingClientRect().right)) : left;
    const rect = target.getBoundingClientRect();
    // Reserve a small outline margin where there is room. If the column is
    // extremely narrow, prioritize exposing the focused control itself.
    const margin = rect.width + 8 <= right - labelRight ? 4 : 0;
    const visibleLeft = labelRight + margin, visibleRight = right - margin;
    if (rect.left < visibleLeft) viewport.scrollLeft += rect.left - visibleLeft;
    else if (rect.right > visibleRight) viewport.scrollLeft += rect.right - visibleRight;

    // Native focus scrolling also stops at the physical viewport edge, not
    // the fixed mobile bottom navigation. Keep that existing bar unchanged;
    // nudge the document vertically only when this focused control is behind it.
    const bottomNav = document.querySelector<HTMLElement>(".bottom-nav");
    if (bottomNav && getComputedStyle(bottomNav).position === "fixed") {
      const bar = bottomNav.getBoundingClientRect();
      const focused = target.getBoundingClientRect();
      if (bar.height > 0 && bar.top < window.innerHeight && bar.bottom >= window.innerHeight - 1
          && focused.right > bar.left && focused.left < bar.right
          && focused.bottom + 4 > bar.top && focused.top < bar.bottom) {
        window.scrollBy({ top: focused.bottom + 4 - bar.top, left: 0, behavior: "instant" });
      }
    }
  });
}

export function CompareTableViewport({ children }: { children: ReactNode }) {
  return <div className="compare-table-scroll" aria-describedby="compare-scroll-hint"
    tabIndex={0} role="region" aria-label="Таблица сравнения кандидатов" onFocusCapture={revealFocusedControl}>
    {children}
  </div>;
}
