export const GRAPH_VIEW_WIDTH = 2_000;
export const GRAPH_VIEW_HEIGHT = 1_250;

// MAX_NODE_RADIUS (28) + NODE_GAP (4) in NetworkGraph.
export const GRAPH_POSITION_MARGIN = 32;

export const GRAPH_POSITION_BOUNDS = {
  minX: GRAPH_POSITION_MARGIN,
  maxX: GRAPH_VIEW_WIDTH - GRAPH_POSITION_MARGIN,
  minY: GRAPH_POSITION_MARGIN,
  maxY: GRAPH_VIEW_HEIGHT - GRAPH_POSITION_MARGIN,
} as const;

export function isWithinGraphPositionBounds(x: number, y: number) {
  return (
    x >= GRAPH_POSITION_BOUNDS.minX &&
    x <= GRAPH_POSITION_BOUNDS.maxX &&
    y >= GRAPH_POSITION_BOUNDS.minY &&
    y <= GRAPH_POSITION_BOUNDS.maxY
  );
}

export function clampGraphPosition(x: number, y: number) {
  return {
    x: Math.max(
      GRAPH_POSITION_BOUNDS.minX,
      Math.min(GRAPH_POSITION_BOUNDS.maxX, x)
    ),
    y: Math.max(
      GRAPH_POSITION_BOUNDS.minY,
      Math.min(GRAPH_POSITION_BOUNDS.maxY, y)
    ),
  };
}
