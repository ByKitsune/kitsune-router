"use client";

import { useEffect, useLayoutEffect, useRef, useState, ViewTransition } from "react";
import "./dashboard-transitions.css";

/** Let React's router transition animate snapshots, keeping the live tree intact. */
export default function DashboardPageTransition({ children, pathname, isChat }) {
  const content = useRef(null);
  const [animatedPathname, setAnimatedPathname] = useState(pathname);
  const previousPath = useRef(pathname);
  const positions = useRef(null);
  const restorePath = useRef(null);

  useEffect(() => {
    // A query-only or fragment-only traversal does not rerun the pathname
    // effect. It must not turn the next ordinary link into a restoration.
    const markHistoryNavigation = () => { restorePath.current = window.location.pathname; };
    window.addEventListener("popstate", markHistoryNavigation);
    return () => window.removeEventListener("popstate", markHistoryNavigation);
  }, []);

  useLayoutEffect(() => {
    const main = content.current?.closest("main");
    if (!main) return;
    const saved = positions.current ??= new Map();
    let animation;
    if (previousPath.current !== pathname) {
      // Preserve deep links into a different page; a blanket reset would undo
      // the router's anchor scroll (for example /dashboard/pxpipe#logs).
      let anchorId = window.location.hash.slice(1);
      try { anchorId = decodeURIComponent(anchorId); } catch { /* An invalid fragment is not a route error. */ }
      const anchor = anchorId ? document.getElementById(anchorId) : null;
      if (anchor && main.contains(anchor)) anchor.scrollIntoView({ block: "start", behavior: "instant" });
      else main.scrollTo({ top: restorePath.current === pathname ? saved.get(pathname) || 0 : 0, behavior: "instant" });
      // Route commits move keyboard focus to the new content, never on a filter,
      // query-string update or a live data refresh within the same route.
      main.focus({ preventScroll: true });

      // CSS owns initial entry. Only animate subsequent commits here when
      // React cannot use a native snapshot; never replay entry on hydration.
      if (typeof document.startViewTransition !== "function"
          && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        animation = content.current.animate?.([
          { opacity: 0, transform: "translateY(6px)" },
          { opacity: 1, transform: "none" },
        ], { duration: 220, easing: "cubic-bezier(.22, 1, .36, 1)" });
      }
    }
    previousPath.current = pathname;
    restorePath.current = null;
    const recordScroll = () => saved.set(pathname, main.scrollTop);
    main.addEventListener("scroll", recordScroll, { passive: true });
    return () => {
      main.removeEventListener("scroll", recordScroll);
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
