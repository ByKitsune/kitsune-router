"use client";

import { useEffect, useLayoutEffect, useRef, useState, ViewTransition } from "react";
import "./dashboard-transitions.css";

const MAX_SAVED_POSITIONS = 64;

// A loading skeleton may clamp the old offset. Wait only while the page is
// growing and the user hasn't taken over, never through another navigation.
function restoreOffset(main, content, top) {
  main.scrollTo({ top, behavior: "instant" });
  if (!top || main.scrollTop >= top - 1) return;
  let applied = main.scrollTop;
  const controller = new AbortController();
  const stop = () => {
    observer.disconnect();
    controller.abort();
    clearTimeout(timer);
  };
  const observer = new ResizeObserver(() => {
    if (Math.abs(main.scrollTop - applied) > 1) return stop();
    main.scrollTo({ top, behavior: "instant" });
    applied = main.scrollTop;
    if (applied >= top - 1) stop();
  });
  const timer = setTimeout(stop, 10000);
  for (const type of ["wheel", "touchstart", "pointerdown", "keydown", "focusin"]) {
    main.addEventListener(type, stop, { capture: true, passive: true, signal: controller.signal });
  }
  observer.observe(main);
  observer.observe(content);
  return stop;
}

/** Let React's router transition animate snapshots, keeping the live tree intact. */
export default function DashboardPageTransition({ children, pathname, isChat, reduceMotion }) {
  const content = useRef(null);
  const [animatedPathname, setAnimatedPathname] = useState(pathname);
  const previousPath = useRef(pathname);
  const positions = useRef(null);
  const restorePath = useRef(null);

  // Skipped transitions have no onUpdate callback. Do not animate the last
  // reduced-motion visit if the preference subsequently changes in place.
  if (reduceMotion && animatedPathname !== pathname) setAnimatedPathname(pathname);

  useEffect(() => {
    // A query-only or fragment-only traversal does not rerun the pathname
    // effect. It must not turn the next ordinary link into a restoration.
    const markHistoryNavigation = () => {
      const next = window.location.pathname;
      restorePath.current = next === previousPath.current ? null : next;
    };
    window.addEventListener("popstate", markHistoryNavigation);
    return () => window.removeEventListener("popstate", markHistoryNavigation);
  }, []);

  useLayoutEffect(() => {
    const main = content.current?.closest("main");
    if (!main) return;
    const saved = positions.current ??= new Map();
    // Native entry keys distinguish A → B → A without writing to the router's
    // history.state. Older browsers retain pathname-based Back/Forward.
    const navigation = window.navigation;
    let entryKey = navigation?.currentEntry?.key ?? pathname;
    let animation;
    let stopRestoration;
    if (previousPath.current !== pathname) {
      // Preserve deep links into a different page; a blanket reset would undo
      // the router's anchor scroll (for example /dashboard/pxpipe#logs).
      let anchorId = window.location.hash.slice(1);
      try { anchorId = decodeURIComponent(anchorId); } catch { /* An invalid fragment is not a route error. */ }
      const anchor = anchorId ? document.getElementById(anchorId) : null;
      // Route commits move keyboard focus to the new content, never on a filter,
      // query-string update or a live data refresh within the same route.
      main.focus({ preventScroll: true });
      if (anchor && main.contains(anchor)) anchor.scrollIntoView({ block: "start", behavior: "instant" });
      else {
        const top = restorePath.current === pathname ? saved.get(entryKey) ?? 0 : 0;
        stopRestoration = restoreOffset(main, content.current, top);
      }

      // CSS owns initial entry. Only animate subsequent commits here when
      // React cannot use a native snapshot; never replay entry on hydration.
      if (typeof document.startViewTransition !== "function"
          && !main.closest("[data-reduced-effects]")
          && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        animation = content.current.animate?.([
          { opacity: 0, transform: "translateY(6px)" },
          { opacity: 1, transform: "none" },
        ], { duration: 220, easing: "cubic-bezier(.22, 1, .36, 1)" });
      }
    }
    previousPath.current = pathname;
    restorePath.current = null;
    const recordScroll = () => {
      if (entryKey === null) return;
      saved.set(entryKey, main.scrollTop);
      if (saved.size > MAX_SAVED_POSITIONS) saved.delete(saved.keys().next().value);
    };
    const changeEntry = event => {
      // Same-URL router state replacements do not interrupt a delayed restore.
      const next = window.location.pathname === pathname ? navigation.currentEntry?.key ?? pathname : null;
      if (next === entryKey && event.from?.url === window.location.href) return;
      stopRestoration?.();
      entryKey = next;
      recordScroll();
    };
    recordScroll();
    main.addEventListener("scroll", recordScroll, { passive: true });
    navigation?.addEventListener("currententrychange", changeEntry);
    return () => {
      main.removeEventListener("scroll", recordScroll);
      navigation?.removeEventListener("currententrychange", changeEntry);
      stopRestoration?.();
      animation?.cancel();
    };
  }, [pathname]);

  // Once this route's snapshot is ready, later Suspense/data/filter updates
  // must stay local instead of starting another full-content animation.
  return (
    <ViewTransition
      name="dashboard-page-content"
      default="none"
      update={animatedPathname === pathname ? "none" : "dashboard-route"}
      onUpdate={() => setAnimatedPathname(pathname)}
    >
      <div
        ref={content}
        data-dashboard-page={pathname}
        className={isChat
          ? "dashboard-route-content dashboard-chat workspace-enter flex h-full w-full min-w-0 flex-1 flex-col"
          : "dashboard-route-content dashboard-page workspace-enter mx-auto w-full min-w-0 max-w-[1440px]"}
      >
        {children}
      </div>
    </ViewTransition>
  );
}
