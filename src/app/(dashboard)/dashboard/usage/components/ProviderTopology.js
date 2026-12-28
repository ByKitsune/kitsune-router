"use client";

import { createContext, memo, useContext, useMemo, useState, useEffect, useRef } from "react";
import PropTypes from "prop-types";
import Image from "next/image";
import {
  ReactFlow,
  Handle,
  Position,
  Controls,
  BaseEdge,
  getBezierPath,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import "./topology.css";
import ProviderIcon from "@/shared/components/ProviderIcon";
import { buildLayout } from "./providerTopologyLayout";

// React Flow 13 uses pixel units for numeric padding. Preserve the old 0.12
// viewport margin as a percentage (0.12 / (2 * (1 + 0.12)) per side).
const FIT_VIEW_PADDING = "5.357142857%";
const RADIAL_FIT = { padding: FIT_VIEW_PADDING, maxZoom: 1.15 };
const FAN_FIT = { padding: { x: FIT_VIEW_PADDING, top: 48, bottom: 56 }, maxZoom: 1.15 };
const FLOW_STYLE = { colorScheme: "inherit" };
const FLOW_OPTIONS = { hideAttribution: true };
const STATUS = {
  active: "Active provider", error: "Provider error",
  recent: "Last used provider", connected: "Connected provider",
};

// Stream updates repaint the cards and edges, not React Flow's geometry.
const Activity = createContext(null);

function useProviderState(provider) {
  return useContext(Activity).states.get(provider) || "connected";
}

function handles(type) {
  return [Position.Top, Position.Bottom, Position.Left, Position.Right].map(position => (
    <Handle key={position} type={type} position={position} id={position} />
  ));
}
const providerHandles = handles("target");
const routerHandles = handles("source");

function ProviderNode({ data }) {
  const { label, color, imageUrl, textIcon, phase } = data;
  const state = useProviderState(data.provider);
  return <>
    {providerHandles}
    <div
      className="topology-provider nopan flex h-full w-full items-center gap-2.5 rounded-2xl border bg-surface px-3.5 py-2.5"
      data-state={state}
      style={{ "--provider-accent": color, "--topology-phase": `${phase}s` }}
    >
      <div aria-hidden="true" className="topology-provider-icon flex h-7 w-7 shrink-0 items-center justify-center rounded-lg">
        <ProviderIcon key={imageUrl} src={imageUrl} alt="" size={24} className="rounded-sm object-contain" fallbackText={textIcon} fallbackColor={color} />
      </div>
      <span title={label} data-i18n-skip="true" className="pointer-events-auto truncate text-sm font-medium text-text-main">
        {label}
      </span>
      <span className="sr-only">{STATUS[state]}</span>
      <span aria-hidden="true" title={STATUS[state]} className="topology-provider-status pointer-events-auto ml-auto size-1.5 shrink-0 rounded-full" />
    </div>
  </>;
}

ProviderNode.propTypes = {
  data: PropTypes.object.isRequired,
};

// Ambient connection motion stays distinct from actual request activity.
function RouterNode() {
  const { activeCount } = useContext(Activity);
  return <>
    {routerHandles}
    <div
      className="topology-hub nopan relative z-[1] flex h-full w-full items-center justify-center rounded-2xl border px-3 py-3.5"
      data-state={activeCount > 0 ? "active" : "connected"}
    >
      <span aria-hidden="true" className="topology-hub-orbit topology-hub-orbit-outer" />
      <span aria-hidden="true" className="topology-hub-orbit topology-hub-orbit-inner" />

      <Image
        src="/icons/logo.svg"
        alt=""
        width={24}
        height={24}
        className="topology-hub-logo mr-2.5 object-contain"
        loading="lazy"
      />
      <span className="text-xs font-bold text-text-main sm:text-sm">
        Kitsune Router
      </span>
      {activeCount > 0 && (
        <span title="Active providers" className="topology-hub-count ml-2 rounded-full px-1.5 py-0.5 text-xs font-bold text-primary">
          {activeCount}
        </span>
      )}
    </div>
  </>;
}

// One CSS-driven flow layer per edge; React never updates on animation frames.
function TopologyEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
}) {
  const state = useProviderState(data.provider);
  const [edgePath] = useMemo(() => getBezierPath({
    sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition,
  }), [sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition]);
  return (
    <g
      className="topology-connection"
      data-state={state}
      style={{ "--topology-phase": `${data.phase}s` }}
    >
      <BaseEdge id={id} path={edgePath} className="topology-connection-base" />
      <path d={edgePath} className="topology-connection-glow" fill="none" aria-hidden="true" />
      <path d={edgePath} pathLength="1" className="topology-connection-flow" fill="none" aria-hidden="true" />
    </g>
  );
}

TopologyEdge.propTypes = {
  id: PropTypes.string,
  sourceX: PropTypes.number,
  sourceY: PropTypes.number,
  targetX: PropTypes.number,
  targetY: PropTypes.number,
  sourcePosition: PropTypes.string,
  targetPosition: PropTypes.string,
  data: PropTypes.object.isRequired,
};

const nodeTypes = { provider: ProviderNode, router: RouterNode };
const edgeTypes = { topology: TopologyEdge };

export default function ProviderTopology(props) {
  if (!props.providers?.length) {
    return (
      <div className="usage-topology relative flex h-40 w-full min-w-0 items-center justify-center text-sm text-text-muted" role="region" aria-label="Routing map">
        No providers connected
      </div>
    );
  }
  return (
    <Activity.Provider value={props.activity}>
      <RoutingMap providers={props.providers} />
    </Activity.Provider>
  );
}

function TopologyLegend() {
  const { activeCount } = useContext(Activity);
  return (
    <div className="topology-legend pointer-events-none absolute right-3 top-3 z-10 flex items-center gap-3 rounded-full border border-border-subtle px-3 py-1.5 text-[10px] font-medium text-text-muted">
      <span className="flex items-center gap-1.5"><span className="topology-legend-connected size-1.5 rounded-full" aria-hidden="true" />Connected</span>
      {activeCount > 0 && <span className="flex items-center gap-1.5"><span className="size-1.5 rounded-full bg-primary" aria-hidden="true" />Active</span>}
    </div>
  );
}

const RoutingMap = memo(function RoutingMap({ providers }) {
  const [compact, setCompact] = useState(false);
  const { nodes, edges } = useMemo(() => buildLayout(providers, compact), [providers, compact]);
  const [reduceMotion, setReduceMotion] = useState(false);
  const [flow, setFlow] = useState(null);
  const containerRef = useRef(null);
  const fitted = useRef(null);
  const [inView, setInView] = useState(false);
  const [pageVisible, setPageVisible] = useState(true);
  const motionRunning = !reduceMotion && inView && pageVisible;
  const fitOpts = compact ? FAN_FIT : RADIAL_FIT;
  const controlFit = useMemo(() => ({ ...fitOpts, duration: reduceMotion ? 0 : 450 }), [fitOpts, reduceMotion]);

  useEffect(() => {
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const updatePreference = () => setReduceMotion(preference.matches);
    updatePreference();
    preference.addEventListener("change", updatePreference);
    return () => preference.removeEventListener("change", updatePreference);
  }, []);

  // Pause decorative work outside the viewport and in hidden tabs. A single
  // observer/listener controls CSS play state without a per-frame JS loop.
  useEffect(() => {
    const updateVisibility = () => setPageVisible(!document.hidden);
    updateVisibility();
    document.addEventListener("visibilitychange", updateVisibility);
    const observer = new IntersectionObserver(([entry]) => setInView(entry.isIntersecting));
    if (containerRef.current) observer.observe(containerRef.current);
    return () => {
      document.removeEventListener("visibilitychange", updateVisibility);
      observer.disconnect();
    };
  }, []);

  // Observe again on a geometry change. Fit after React Flow has processed
  // the new container dimensions, never for every streamed activity update.
  useEffect(() => {
    if (!flow) return;
    let frame;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      cancelAnimationFrame(frame);
      if (!width || !height) return;
      const narrow = width < 560;
      if (narrow !== compact) {
        setCompact(narrow);
        return;
      }
      // A hidden panel reports 0 × 0, then its previous size. Don't undo a
      // reader's zoom or pan unless the actual geometry changed while hidden.
      const last = fitted.current;
      if (last?.width === width && last.height === height && last.count === providers.length) return;
      frame = requestAnimationFrame(() => {
        fitted.current = { width, height, count: providers.length };
        void flow.fitView(fitOpts);
      });
    });
    observer.observe(containerRef.current);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [flow, compact, fitOpts, providers.length]);

  return (
    <div
      ref={containerRef}
      className="usage-topology relative h-[320px] w-full min-w-0 overflow-hidden sm:h-[380px] lg:h-[420px]"
      data-motion={motionRunning ? "running" : "paused"}
      data-layout={compact ? "fan" : "radial"}
      style={compact ? { height: Math.max(360, Math.ceil(providers.length / 2) * 66 + 142) } : undefined}
      aria-label="Routing map"
      role="region"
    >
      <TopologyLegend />
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        fitView
        fitViewOptions={fitOpts}
        style={FLOW_STYLE}
        minZoom={0.1}
        maxZoom={2}
        onInit={setFlow}
        proOptions={FLOW_OPTIONS}
        panOnDrag
        zoomOnScroll
        zoomOnPinch
        zoomOnDoubleClick
        preventScrolling={false}
        edgesFocusable={false}
        nodesFocusable={false}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
      >
        <Controls showInteractive={false} orientation="horizontal" fitViewOptions={controlFit} className="react-flow-controls-custom" />
      </ReactFlow>
    </div>
  );
}, (a, b) => a.providers === b.providers || (a.providers.length === b.providers.length &&
  a.providers.every((provider, i) => provider === b.providers[i])));

ProviderTopology.propTypes = {
  providers: PropTypes.arrayOf(PropTypes.shape({
    id: PropTypes.string,
    provider: PropTypes.string.isRequired,
    nodeName: PropTypes.string,
    name: PropTypes.string,
    apiType: PropTypes.string,
  })),
  activity: PropTypes.shape({
    states: PropTypes.instanceOf(Map).isRequired,
    activeCount: PropTypes.number.isRequired,
  }).isRequired,
};
