import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { MouseEvent, PointerEvent, WheelEvent } from 'react';
import {
  Search,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

import type { ContactRecord, Relationship } from '../types/models';

import { ApiError, saveNodePosition } from '../lib/api';
import { graphEdgeColors } from '../lib/visualTheme';
import { dedupeRelationships } from '../lib/relations';
import {
  clampGraphPosition,
  GRAPH_VIEW_HEIGHT,
  GRAPH_VIEW_WIDTH,
} from '../lib/graphBounds';
import InfoModal from '../components/InfoModal';
import { SpatialHash } from './spatialHash';
import {
  repairLayout,
  validateLayout,
} from './layoutValidation';

type P = {
  x: number;
  y: number;
};

type IntroAnimationNode = {
  id: string;
  from: P;
  to: P;
  phase: number;
  orbitWidth: number;
  orbitHeight: number;
};

type Bounds = {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
};

type DragState = {
  id: string;
  offsetX: number;
  offsetY: number;
  startX: number;
  startY: number;
  initialPosition: P;
  moved: boolean;
  position?: P;
};

type PanState = {
  pointerId: number;
  startClientX: number;
  startClientY: number;
  startPoint: P;
  startScreenMatrix: DOMMatrix;
  startViewBox: ViewBox;
  moved: boolean;
};

type ViewBox = {
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
};

type PendingZoom = {
  clientX: number;
  clientY: number;
  factor: number;
};

type PendingDragPoint = {
  clientX: number;
  clientY: number;
};

type ActiveTouchPoint = {
  clientX: number;
  clientY: number;
};

type TouchGestureState = {
  pointers: Map<number, ActiveTouchPoint>;
  mode: 'tap' | 'pan' | 'pinch';
  startClientX: number;
  startClientY: number;
  startPoint: P;
  startScreenMatrix: DOMMatrix;
  startViewBox: ViewBox;
  moved: boolean;
  pinchStartDistance: number;
  pinchStartMidpoint: P;
  pinchAnchor: P;
  pinchStartScreenMatrix?: DOMMatrix;
  pinchStartViewBox?: ViewBox;
};

type ZoomDirection = 'in' | 'out';

const INTRO_MS = 6200;
const INTRO_GROWTH_MS = 2000;
const INTRO_CORE_RADIUS = 4;

const EDGE_CANVAS_MAX_DPR = 2;
const NODE_LABEL_TARGET_PX = 15;
const NODE_LABEL_BASELINE_OFFSET = 15;
const NODE_LABEL_STROKE_PX = 3;
const NODE_LABEL_EMPHASIS_STROKE_PX = 5;

/* Área lógica moderada para que 400–600 nodos grandes entren sin colisiones. */
const VIEW_WIDTH = GRAPH_VIEW_WIDTH;
const VIEW_HEIGHT = GRAPH_VIEW_HEIGHT;

const MIN_ZOOM = 1;
const MAX_ZOOM = 4;

const CX = VIEW_WIDTH / 2;
// El encabezado ocupa una región física separada; centrar la galaxia apenas
// por encima del centro óptico reduce el vacío superior sin invadirlo.
const CY = VIEW_HEIGHT / 2 - 36;

type NavigatorWithUserAgentData = Navigator & {
  userAgentData?: {
    mobile?: boolean;
  };
};

function isLikelyMobilePhone() {
  if (typeof navigator === 'undefined') {
    return false;
  }

  const navigatorWithHints = navigator as NavigatorWithUserAgentData;
  const mobileHint = navigatorWithHints.userAgentData?.mobile;

  if (mobileHint === true) {
    return true;
  }

  if (
    /Android|iPhone|iPad|iPod|Windows Phone|webOS|Mobile/i.test(
      navigator.userAgent
    )
  ) {
    return true;
  }

  // iPadOS can expose a desktop-like Macintosh user agent while retaining
  // touch support. This also keeps desktop touch monitors on the SVG path.
  return (
    /Macintosh/i.test(navigator.userAgent) &&
    navigator.maxTouchPoints > 1
  );
}

const IS_MOBILE_DEVICE = isLikelyMobilePhone();
const USE_CANVAS_EDGES = IS_MOBILE_DEVICE;

function isMobileTouchLayoutViewport() {
  if (typeof window === 'undefined') {
    return false;
  }

  return (
    window.matchMedia('(pointer: coarse)').matches &&
    window.matchMedia('(hover: none)').matches &&
    (window.matchMedia('(max-width: 760px)').matches ||
      window.matchMedia(
        '(orientation: landscape) and (max-height: 500px)'
      ).matches)
  );
}

function useMobileTouchLayout() {
  const [isMobileTouchLayout, setIsMobileTouchLayout] =
    useState(isMobileTouchLayoutViewport);

  useEffect(() => {
    const queries = [
      window.matchMedia('(pointer: coarse)'),
      window.matchMedia('(hover: none)'),
      window.matchMedia('(max-width: 760px)'),
      window.matchMedia(
        '(orientation: landscape) and (max-height: 500px)'
      ),
    ];

    const update = () =>
      setIsMobileTouchLayout(isMobileTouchLayoutViewport());

    update();
    queries.forEach((query) =>
      query.addEventListener('change', update)
    );
    window.addEventListener('resize', update);

    return () => {
      queries.forEach((query) =>
        query.removeEventListener('change', update)
      );
      window.removeEventListener('resize', update);
    };
  }, []);

  return isMobileTouchLayout;
}

/*
 * Separación mínima entre los núcleos visibles. El hover puede ampliar
 * visualmente un núcleo, pero no participa del layout.
 */
const NODE_GAP = 4;
const SPATIAL_CELL_SIZE = 96;
const MIN_NODE_RADIUS = 3.5;
const NODE_RADIUS_STEP = 1.35;
const BASE_MAX_NODE_RADIUS = 16;
const EXTRA_NODE_RADIUS_STEP = 1.35;
const EXTRA_CONNECTIONS_START = 10;
const EXTRA_CONNECTIONS_PER_STEP = 2;
// Safety cap for pathological records; normal high-degree nodes continue
// growing well beyond 10 connections before reaching it.
const MAX_NODE_RADIUS = 28;
// The layout bounds use the same maximum as the visible core.
const MAX_LAYOUT_RADIUS = MAX_NODE_RADIUS;

/*
 * Cantidad de brazos de la galaxia.
 */
const GALAXY_ARMS = 5;

const hash = (s: string) =>
  [...s].reduce(
    (a, c) => ((a << 5) - a + c.charCodeAt(0)) | 0,
    0
  );

/*
 * ============================================================
 * POSICIONES
 * ============================================================
 */
export function positions(
  records: ContactRecord[],
  rels: Relationship[],
  selected?: string,
  indexedNeighbors?: ReadonlyMap<string, Set<string>>
) {
  const map = new Map<string, P>();
  const spatialHash = new SpatialHash(SPATIAL_CELL_SIZE);

  const neighborsByNode =
    indexedNeighbors ?? new Map<string, Set<string>>();

  if (!indexedNeighbors) {
    const mutableNeighbors = neighborsByNode as Map<
      string,
      Set<string>
    >;

    rels.forEach((rel) => {
      const sourceNeighbors =
        mutableNeighbors.get(rel.sourceId) ?? new Set<string>();
      const targetNeighbors =
        mutableNeighbors.get(rel.targetId) ?? new Set<string>();

      sourceNeighbors.add(rel.targetId);
      targetNeighbors.add(rel.sourceId);
      mutableNeighbors.set(rel.sourceId, sourceNeighbors);
      mutableNeighbors.set(rel.targetId, targetNeighbors);
    });
  }

  const radiusByNode = new Map<string, number>();

  neighborsByNode.forEach((neighbors, id) => {
    radiusByNode.set(id, nodeSizes(neighbors.size).core);
  });

  const radiusFor = (id: string) =>
    radiusByNode.get(id) ?? nodeSizes(0).core;

  const registerPosition = (id: string, point: P) => {
    map.set(id, point);
    spatialHash.insert(id, point, radiusFor(id));
  };

  const placeWithoutOverlap = (
    id: string,
    start: P,
    bounds: Bounds
  ): P => {
    const candidateIsAvailable = (candidate: P) => {
      const nearby = spatialHash.nearby(
        candidate,
        radiusFor(id) + MAX_LAYOUT_RADIUS + NODE_GAP
      );

      return nearby.every((existing) => {
        const dx = candidate.x - existing.point.x;
        const dy = candidate.y - existing.point.y;
        const requiredDistance =
          radiusFor(id) +
          existing.radius +
          NODE_GAP;

        return Math.hypot(dx, dy) >= requiredDistance;
      });
    };

    const initial = {
      x: Math.max(bounds.minX, Math.min(bounds.maxX, start.x)),
      y: Math.max(bounds.minY, Math.min(bounds.maxY, start.y)),
    };

    if (candidateIsAvailable(initial)) {
      return initial;
    }

    /*
     * Golden-angle sampling conserva el punto original como primera opción
     * y luego explora posiciones cercanas de forma irregular. A diferencia de
     * empujar el nodo repetidamente, no queda atrapado contra otro nodo o un
     * borde cuando la zona inicial está muy cargada.
     */
    const baseAngle =
      (Math.abs(hash(id)) % 360) * (Math.PI / 180);
    const goldenAngle = Math.PI * (3 - Math.sqrt(5));

    for (let attempt = 1; attempt <= 6000; attempt++) {
      const distance = 7 * Math.sqrt(attempt);
      const angle = baseAngle + attempt * goldenAngle;
      const candidate = {
        x: start.x + Math.cos(angle) * distance,
        y: start.y + Math.sin(angle) * distance * 0.78,
      };

      if (
        candidate.x < bounds.minX ||
        candidate.x > bounds.maxX ||
        candidate.y < bounds.minY ||
        candidate.y > bounds.maxY
      ) {
        continue;
      }

      if (candidateIsAvailable(candidate)) {
        return candidate;
      }
    }

    /*
     * Este es solo el primer intento local. El layout completo se repara y
     * valida después con repairLayout(), que también busca en todo el área.
     */
    return initial;
  };

  const finalizeLayout = () => {
    const radii = new Map(
      [...map.keys()].map((id) => [id, radiusFor(id)])
    );
    const repaired = repairLayout(
      map,
      radii,
      {
        minX: MAX_LAYOUT_RADIUS + NODE_GAP,
        maxX: VIEW_WIDTH - MAX_LAYOUT_RADIUS - NODE_GAP,
        minY: MAX_LAYOUT_RADIUS + NODE_GAP,
        maxY: VIEW_HEIGHT - MAX_LAYOUT_RADIUS - NODE_GAP,
      },
      NODE_GAP
    );
    const validation = validateLayout(
      repaired,
      radii,
      {
        minX: 0,
        maxX: VIEW_WIDTH,
        minY: 0,
        maxY: VIEW_HEIGHT,
      },
      NODE_GAP
    );

    if (!validation.valid) {
      throw new Error(
        `Layout inválido: ${validation.collisions.length} colisiones y ${validation.outOfBounds.length} nodos fuera del viewport.`
      );
    }

    return repaired;
  };

  /*
   * ============================================================
   * CUANDO HAY UN NODO SELECCIONADO
   * ============================================================
   */
  if (selected) {
    registerPosition(selected, {
      x: CX,
      y: CY,
    });

    const neighbors = [
      ...(neighborsByNode.get(selected) ?? []),
    ];

    /*
     * Vecinos directos alrededor del nodo seleccionado.
     */
    const neighborRadiusX = Math.min(
      460,
      Math.max(270, neighbors.length * 28)
    );

    const neighborRadiusY = Math.min(
      330,
      Math.max(205, neighbors.length * 20)
    );

    neighbors.forEach((id, i) => {
      const angle =
        (Math.PI * 2 * i) /
          Math.max(neighbors.length, 1) -
        Math.PI / 2;

      const wobble =
        (Math.abs(hash(id)) % 30) - 15;

      registerPosition(
        id,
        placeWithoutOverlap(
          id,
          {
            x:
              CX +
              Math.cos(angle) *
                (neighborRadiusX + wobble),
            y:
              CY +
              Math.sin(angle) *
                (neighborRadiusY + wobble * 0.5),
          },
          {
            minX: 90,
            maxX: VIEW_WIDTH - 90,
            minY: 110,
            maxY: VIEW_HEIGHT - 110,
          }
        )
      );
    });

    /*
     * Resto de los nodos.
     */
    const rest = records.filter(
      (record) => !map.has(record.id)
    );

    const nodesPerRing = 36;

    rest.forEach((record, i) => {
      const ringIndex = Math.floor(
        i / nodesPerRing
      );

      const indexInRing =
        i % nodesPerRing;

      const remaining =
        rest.length -
        ringIndex * nodesPerRing;

      const countInRing = Math.min(
        nodesPerRing,
        remaining
      );

      const angle =
        (Math.PI * 2 * indexInRing) /
          Math.max(countInRing, 1) -
        Math.PI / 2 +
        ringIndex * 0.15;

      const radiusX =
        470 + ringIndex * 115;

      const radiusY =
        320 + ringIndex * 75;

      const wobble =
        (Math.abs(hash(record.id)) % 24) - 12;

      let x =
        CX +
        Math.cos(angle) *
          (radiusX + wobble);

      let y =
        CY +
        Math.sin(angle) *
          (radiusY + wobble);

      x = Math.max(
        110,
        Math.min(VIEW_WIDTH - 110, x)
      );

      y = Math.max(
        150,
        Math.min(VIEW_HEIGHT - 150, y)
      );

      registerPosition(
        record.id,
        placeWithoutOverlap(
          record.id,
          { x, y },
          {
            minX: 110,
            maxX: VIEW_WIDTH - 110,
            minY: 150,
            maxY: VIEW_HEIGHT - 150,
          }
        )
      );
    });

    return finalizeLayout();
  }

  /*
   * ============================================================
   * VISTA GENERAL — GALAXIA ESPIRAL
   * ============================================================
   */

  const total = records.length;

  if (total === 0) {
    return map;
  }

  /*
   * Límites de seguridad.
   *
   * Dejamos espacio para:
   * - título
   * - leyenda
   * - controles laterales
   */
  const leftLimit = 105;
  const rightLimit = VIEW_WIDTH - 105;

  const topLimit = MAX_LAYOUT_RADIUS + NODE_GAP;
  const bottomLimit = VIEW_HEIGHT - 155;

  /*
   * Tamaño máximo de la galaxia.
   *
   * Es más ancha que alta porque la pantalla
   * tiene formato horizontal.
   */
  const maxRadiusX = (rightLimit - leftLimit) * 0.46;
  const maxRadiusY = (bottomLimit - topLimit) * 0.46;

  /*
   * Separamos los registros en brazos.
   */
  records.forEach((record, i) => {
    const h =
      Math.abs(hash(record.id));

    /*
     * Cada nodo pertenece a uno de los brazos.
     */
    const arm =
      i % GALAXY_ARMS;

    /*
     * Posición dentro de su brazo.
     *
     * 0 = centro
     * 1 = extremo exterior
     */
    const indexInArm =
      Math.floor(
        i / GALAXY_ARMS
      );

    const nodesInThisArm =
      Math.ceil(
        (total - arm) /
          GALAXY_ARMS
      );

    const progress =
      nodesInThisArm <= 1
        ? 0
        : indexInArm /
          (nodesInThisArm - 1);

    /*
     * sqrt hace que el centro tenga densidad,
     * pero evita que todos queden acumulados ahí.
     */
    const radialProgress =
      Math.sqrt(
        Math.max(progress, 0.025)
      );

    /*
     * Cada brazo empieza separado 120 grados.
     */
    const armOffset =
      arm *
      ((Math.PI * 2) /
        GALAXY_ARMS);

    /*
     * Cantidad de giro del brazo.
     *
     * 1.65 vueltas aproximadamente.
     */
    const spiralRotation =
      progress *
      Math.PI *
      3.3;

    /*
     * Ruido angular.
     *
     * Hace que los nodos no formen una línea
     * perfecta dentro del brazo.
     */
    const angleNoise =
      ((h % 101) - 50) /
      155;

    const angle =
      armOffset +
      spiralRotation +
      angleNoise;

    /*
     * Radio.
     *
     * Los primeros nodos empiezan cerca del núcleo
     * y los últimos llegan a la periferia.
     */
    const radiusX =
      45 +
      radialProgress *
        maxRadiusX;

    const radiusY =
      30 +
      radialProgress *
        maxRadiusY;

    /*
     * Dispersión lateral.
     *
     * Fundamental para que parezca una galaxia
     * y no tres líneas espirales.
     */
    const spread =
      20 +
      progress * 48;

    const spreadX =
      (((h >> 2) % 101) - 50) /
      50 *
      spread;

    const spreadY =
      (((h >> 5) % 101) - 50) /
      50 *
      spread *
      0.72;

    /*
     * Pequeña ondulación adicional.
     */
    const waveX =
      Math.sin(
        angle * 2.15
      ) *
      14;

    const waveY =
      Math.cos(
        angle * 1.85
      ) *
      10;

    let x =
      CX +
      Math.cos(angle) *
        radiusX +
      spreadX +
      waveX;

    let y =
      CY +
      Math.sin(angle) *
        radiusY +
      spreadY +
      waveY;

    /*
     * ============================================================
     * LÍMITES INICIALES
     * ============================================================
     */
    x = Math.max(
      leftLimit,
      Math.min(
        rightLimit,
        x
      )
    );

    y = Math.max(
      topLimit,
      Math.min(
        bottomLimit,
        y
      )
    );

    /*
     * ============================================================
     * CONTROL DE COLISIONES
     * ============================================================
     *
     * Si un nodo está demasiado cerca de otro,
     * buscamos otra posición cercana.
     */
    let attempts = 0;

    while (attempts < 220) {
      let collision = false;
      let collisionAngle = angle;
      let collisionDistance = 0;

      const nearby = spatialHash.nearby(
        { x, y },
        radiusFor(record.id) + MAX_LAYOUT_RADIUS + NODE_GAP
      );

      for (const existing of nearby) {
        const dx =
          x - existing.point.x;

        const dy =
          y - existing.point.y;

        const distance =
          Math.sqrt(
            dx * dx +
            dy * dy
          );

        const requiredDistance =
          radiusFor(record.id) +
          existing.radius +
          NODE_GAP;

        if (distance < requiredDistance) {
          collision = true;
          collisionAngle =
            distance > 0.001
              ? Math.atan2(dy, dx)
              : angle;
          collisionDistance =
            requiredDistance - distance + 1;
          break;
        }
      }

      /*
       * Si ya tenemos suficiente separación,
       * terminamos.
       */
      if (!collision) {
        break;
      }

      /*
       * Buscamos otra posición alrededor
       * siguiendo una mini espiral.
       */
      const correctionAngle = collisionAngle;

      const correctionDistance =
        collisionDistance;

      x +=
        Math.cos(
          correctionAngle
        ) *
        correctionDistance;

      y +=
        Math.sin(
          correctionAngle
        ) *
        correctionDistance;

      /*
       * Volvemos a respetar los límites.
       */
      x = Math.max(
        leftLimit,
        Math.min(
          rightLimit,
          x
        )
      );

      y = Math.max(
        topLimit,
        Math.min(
          bottomLimit,
          y
        )
      );

      attempts++;
    }

    registerPosition(
      record.id,
      placeWithoutOverlap(
        record.id,
        { x, y },
        {
          minX: leftLimit,
          maxX: rightLimit,
          minY: topLimit,
          maxY: bottomLimit,
        }
      )
    );
  });

  return finalizeLayout();
}

/*
 * ============================================================
 * POSICIÓN INICIAL DE LA ANIMACIÓN
 * ============================================================
 */
function introStart(
  records: ContactRecord[]
) {
  const map = new Map<string, P>();

  records.forEach((record, i) => {
    const h =
      Math.abs(hash(record.id));

    const arm =
      i % GALAXY_ARMS;

    const armOffset =
      arm *
      ((Math.PI * 2) /
        GALAXY_ARMS);

    const angle =
      armOffset +
      ((h % 360) / 180) *
        Math.PI +
      i * 0.18;

    const ring =
      170 +
      (h % 380);

    let x =
      CX +
      Math.cos(angle) *
        ring;

    let y =
      CY +
      Math.sin(angle) *
        ring *
        0.58;

    x = Math.max(
      100,
      Math.min(
        VIEW_WIDTH - 100,
        x
      )
    );

    y = Math.max(
      120,
      Math.min(
        VIEW_HEIGHT - 120,
        y
      )
    );

    map.set(record.id, {
      x,
      y,
    });
  });

  return map;
}

/*
 * ============================================================
 * TEXTO CORTO
 * ============================================================
 */
const short = (
  s: string
) =>
  s.length > 24
    ? s.slice(0, 23) + '…'
    : s;

/*
 * ============================================================
 * POSICIÓN DE ETIQUETAS DE RELACIONES
 * ============================================================
 */
/*
 * Tamaño visual según la cantidad de nodos conectados.
 * El límite evita que un nodo muy vinculado tape toda la red,
 * pero cada vínculo sigue aumentando su tamaño hasta alcanzarlo.
 */
type GraphEdgeProps = {
  rel: Relationship;
  a: P;
  b: P;
  active: boolean;
  muted: boolean;
  edgeRef: (element: SVGLineElement | null) => void;
};

function areGraphEdgePropsEqual(
  previous: GraphEdgeProps,
  next: GraphEdgeProps
) {
  return (
    previous.rel === next.rel &&
    previous.a === next.a &&
    previous.b === next.b &&
    previous.edgeRef === next.edgeRef
  );
}

const GraphEdge = memo(function GraphEdge({
  rel,
  a,
  b,
  active,
  muted,
  edgeRef,
}: GraphEdgeProps) {
  return (
    <g
      className={`edge ${active ? 'active' : ''} ${muted ? 'muted' : ''}`}
    >
      <line
        ref={edgeRef}
        x1={a.x}
        y1={a.y}
        x2={b.x}
        y2={b.y}
      />

    </g>
  );
}, areGraphEdgePropsEqual);

function appendCanvasRelation(
  context: CanvasRenderingContext2D,
  relationship: Relationship,
  positionsById: ReadonlyMap<string, P>,
  draggedId?: string,
  draggedPosition?: P
) {
  const source =
    relationship.sourceId === draggedId && draggedPosition
      ? draggedPosition
      : positionsById.get(relationship.sourceId);
  const target =
    relationship.targetId === draggedId && draggedPosition
      ? draggedPosition
      : positionsById.get(relationship.targetId);

  if (!source || !target) {
    return false;
  }

  context.moveTo(source.x, source.y);
  context.lineTo(target.x, target.y);
  return true;
}

type GraphNodeProps = {
  record: ContactRecord;
  point: P;
  connectionCount: number;
  coreRadius: number;
  selected: boolean;
  neighbor: boolean;
  dim: boolean;
  interactive: boolean;
  intro: boolean;
  nodeRef: (element: SVGGElement | null) => void;
  onPointerDown: (
    event: PointerEvent<SVGGElement>,
    id: string
  ) => void;
  onHover: (id?: string) => void;
  onClick: (
    event: MouseEvent<SVGGElement>,
    id: string
  ) => void;
  onSelect: (id: string) => void;
};

function getVisualNodeRadius(
  coreRadius: number,
  selected: boolean,
  neighbor: boolean,
  intro: boolean,
  hovered = false
) {
  if (selected) {
    return coreRadius;
  }

  if (hovered) {
    return Math.max(7, coreRadius);
  }

  if (neighbor) {
    return Math.max(5.5, coreRadius);
  }

  if (intro) {
    return 4;
  }

  return coreRadius;
}

function areGraphNodePropsEqual(
  previous: GraphNodeProps,
  next: GraphNodeProps
) {
  return (
    previous.record === next.record &&
    previous.point === next.point &&
    previous.connectionCount === next.connectionCount &&
    previous.coreRadius === next.coreRadius &&
    previous.intro === next.intro &&
    previous.nodeRef === next.nodeRef &&
    previous.onPointerDown === next.onPointerDown &&
    previous.onHover === next.onHover &&
    previous.onClick === next.onClick &&
    previous.onSelect === next.onSelect
  );
}

const GraphNode = memo(function GraphNode({
  record,
  point,
  connectionCount,
  coreRadius,
  selected,
  neighbor,
  dim,
  interactive,
  intro,
  nodeRef,
  onPointerDown,
  onHover,
  onClick,
  onSelect,
}: GraphNodeProps) {
  return (
    <g
      ref={nodeRef}
      className={`node ${record.type} ${selected ? 'selected' : ''} ${
        neighbor ? 'neighbor' : ''
      } ${dim ? 'dim' : ''} ${intro ? 'intro-node' : ''}`}
      transform={`translate(${point.x},${point.y})`}
      role="button"
      tabIndex={intro || !interactive ? -1 : 0}
      onPointerDown={(event) => onPointerDown(event, record.id)}
      aria-label={`${record.name}, ${record.type}, ${connectionCount} ${
        connectionCount === 1 ? 'conexión' : 'conexiones'
      }`}
      onMouseEnter={() => onHover(record.id)}
      onMouseLeave={() => onHover(undefined)}
      onFocus={() => onHover(record.id)}
      onBlur={() => onHover(undefined)}
      onClick={(event) => onClick(event, record.id)}
      onKeyDown={(event) => {
        if (
          (event.key === 'Enter' || event.key === ' ')
        ) {
          onSelect(record.id);
        }
      }}
    >
      <circle
        className="node-core"
        r={getVisualNodeRadius(coreRadius, selected, neighbor, intro)}
      />
    </g>
  );
}, areGraphNodePropsEqual);

type GraphNodeLabelProps = {
  record: ContactRecord;
  point: P;
  coreRadius: number;
  selected: boolean;
  neighbor: boolean;
  dim: boolean;
  intro: boolean;
  desktopPosition: boolean;
  labelRef: (element: SVGGElement | null) => void;
};

const GraphNodeLabel = memo(function GraphNodeLabel({
  record,
  point,
  coreRadius,
  selected,
  neighbor,
  dim,
  intro,
  desktopPosition,
  labelRef,
}: GraphNodeLabelProps) {
  const visualRadius = getVisualNodeRadius(
    coreRadius,
    selected,
    neighbor,
    intro
  );

  return (
    <g
      ref={labelRef}
      className={`node node-label ${record.type} ${selected ? 'selected' : ''} ${
        neighbor ? 'neighbor' : ''
      } ${dim ? 'dim' : ''} ${intro ? 'intro-node' : ''}`}
      transform={`translate(${point.x},${point.y})`}
      data-node-radius={visualRadius}
      pointerEvents="none"
    >
      <text
        className="node-name"
        pointerEvents="none"
        y={
          desktopPosition
            ? -(visualRadius + NODE_LABEL_BASELINE_OFFSET)
            : coreRadius + NODE_LABEL_BASELINE_OFFSET
        }
      >
        {record.name}
      </text>
    </g>
  );
});

function nodeSizes(connectionCount: number) {
  const baseRadius = Math.min(
    MIN_NODE_RADIUS + connectionCount * NODE_RADIUS_STEP,
    BASE_MAX_NODE_RADIUS
  );
  const extraConnectionCount = Math.max(
    0,
    connectionCount - EXTRA_CONNECTIONS_START
  );
  const extraRadius =
    Math.floor(
      extraConnectionCount / EXTRA_CONNECTIONS_PER_STEP
    ) * EXTRA_NODE_RADIUS_STEP;

  return {
    core: Math.min(baseRadius + extraRadius, MAX_NODE_RADIUS),
  };
}

type RelationIndex = {
  neighborsByNode: Map<string, Set<string>>;
  connectionCounts: Map<string, number>;
  relationshipsByNode: Map<string, Relationship[]>;
};

function buildRelationIndex(
  relationships: Relationship[]
): RelationIndex {
  const neighborsByNode = new Map<string, Set<string>>();
  const relationshipsByNode = new Map<string, Relationship[]>();

  dedupeRelationships(relationships).forEach((rel) => {
    const sourceNeighbors =
      neighborsByNode.get(rel.sourceId) ?? new Set<string>();
    const targetNeighbors =
      neighborsByNode.get(rel.targetId) ?? new Set<string>();

    sourceNeighbors.add(rel.targetId);
    targetNeighbors.add(rel.sourceId);
    neighborsByNode.set(rel.sourceId, sourceNeighbors);
    neighborsByNode.set(rel.targetId, targetNeighbors);

    const sourceRelations =
      relationshipsByNode.get(rel.sourceId) ?? [];
    const targetRelations =
      relationshipsByNode.get(rel.targetId) ?? [];

    sourceRelations.push(rel);
    targetRelations.push(rel);
    relationshipsByNode.set(rel.sourceId, sourceRelations);
    relationshipsByNode.set(rel.targetId, targetRelations);
  });

  return {
    neighborsByNode,
    relationshipsByNode,
    connectionCounts: new Map(
      [...neighborsByNode].map(([id, neighbors]) => [
        id,
        neighbors.size,
      ])
    ),
  };
}

const EMPTY_NEIGHBORS = new Set<string>();

function isNodeInteractiveInFocus(
  id: string,
  selectedId: string | undefined,
  neighborsByNode: ReadonlyMap<string, Set<string>>
) {
  if (!selectedId) {
    return true;
  }

  return (
    id === selectedId ||
    neighborsByNode.get(selectedId)?.has(id) === true
  );
}

function distanceToSegment(point: P, a: P, b: P) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSquared = dx * dx + dy * dy;

  if (lengthSquared === 0) {
    return Math.hypot(point.x - a.x, point.y - a.y);
  }

  const projection = Math.max(
    0,
    Math.min(
      1,
      ((point.x - a.x) * dx + (point.y - a.y) * dy) /
        lengthSquared
    )
  );
  const closest = {
    x: a.x + projection * dx,
    y: a.y + projection * dy,
  };

  return Math.hypot(
    point.x - closest.x,
    point.y - closest.y
  );
}

/*
 * ============================================================
 * PROPS
 * ============================================================
 */
type NetworkGraphProps = {
  records: ContactRecord[];
  relationships: Relationship[];
  graphIntroRequest: number;
  selectedId?: string;
  onSelect: (id: string) => void;
  onClear: () => void;
  canEdit: boolean;
  savedPositions: ReadonlyMap<string, P>;
  onPositionChange: (recordId: string, position: P) => void;
  onPositionSaveError: (recordId: string, reason?: string) => void;
};

/*
 * ============================================================
 * COMPONENTE
 * ============================================================
 */
function NetworkGraph({
  records,
  relationships,
  graphIntroRequest,
  selectedId,
  onSelect,
  onClear,
  canEdit,
  savedPositions,
  onPositionChange,
  onPositionSaveError,
}: NetworkGraphProps) {
  const isMobileTouchLayout = useMobileTouchLayout();
  const hoveredIdRef = useRef<string>();

  const [intro, setIntro] = useState(true);

  const svgRef = useRef<SVGSVGElement>(null);
  const edgeCanvasRef = useRef<HTMLCanvasElement>(null);
  const graphWrapRef = useRef<HTMLElement>(null);
  const graphHeaderRef = useRef<HTMLElement>(null);
  const networkLinesRef = useRef<SVGGElement>(null);
  const graphStageRef = useRef<HTMLDivElement>(null);
  const graphCanvasViewportRef = useRef<HTMLDivElement>(null);
  const graphCanvasLayerRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState>();
  const panRef = useRef<PanState>();
  const touchGestureRef = useRef<TouchGestureState>();
  const touchGestureFrame = useRef<number>();
  const dragSpatialHashRef = useRef<SpatialHash>();
  const suppressClickRef = useRef(false);
  const positionSaveChainsRef = useRef<
    Map<string, Promise<unknown>>
  >(new Map());
  const positionSaveVersionsRef = useRef<Map<string, number>>(
    new Map()
  );
  const [zoomMode, setZoomMode] = useState(false);
  const [panReady, setPanReady] = useState(false);
  const [zoomDirection, setZoomDirection] =
    useState<ZoomDirection>('in');
  const [infoOpen, setInfoOpen] = useState(false);
  const viewBoxRef = useRef<ViewBox>({
    x: 0,
    y: 0,
    width: VIEW_WIDTH,
    height: VIEW_HEIGHT,
    scale: 1,
  });

  useEffect(() => {
    const resetTouchGesture = () => {
      touchGestureRef.current = undefined;
      suppressClickRef.current = true;

      if (touchGestureFrame.current !== undefined) {
        cancelAnimationFrame(touchGestureFrame.current);
        touchGestureFrame.current = undefined;
      }
    };

    const orientationQuery = window.matchMedia(
      '(orientation: portrait)'
    );

    window.addEventListener('orientationchange', resetTouchGesture);
    orientationQuery.addEventListener('change', resetTouchGesture);

    return () => {
      window.removeEventListener(
        'orientationchange',
        resetTouchGesture
      );
      orientationQuery.removeEventListener(
        'change',
        resetTouchGesture
      );
    };
  }, []);

  useEffect(() => {
    if (!isMobileTouchLayout || !zoomMode) {
      return;
    }

    setZoomMode(false);
    setPanReady(false);
    setZoomDirection('in');
  }, [isMobileTouchLayout, zoomMode]);

  useLayoutEffect(() => {
    const header = graphHeaderRef.current;
    const appShell = graphWrapRef.current?.closest<HTMLElement>(
      '.app-shell'
    );

    if (!header || !appShell) {
      return;
    }

    let lastHeight = -1;
    const updateHeaderHeight = () => {
      const height = header.getBoundingClientRect().height;

      if (!Number.isFinite(height) || Math.abs(height - lastHeight) < 0.5) {
        return;
      }

      lastHeight = height;
      appShell.style.setProperty(
        '--graph-header-height',
        `${height}px`
      );
    };

    updateHeaderHeight();

    if (typeof ResizeObserver !== 'undefined') {
      const resizeObserver = new ResizeObserver(updateHeaderHeight);
      resizeObserver.observe(header);

      return () => {
        resizeObserver.disconnect();
        appShell.style.removeProperty('--graph-header-height');
      };
    }

    window.addEventListener('resize', updateHeaderHeight);

    return () => {
      window.removeEventListener('resize', updateHeaderHeight);
      appShell.style.removeProperty('--graph-header-height');
    };
  }, []);

  /* La selección solo cambia estilos; no crea un layout nuevo. */
  const relationIndex = useMemo(
    () => buildRelationIndex(relationships),
    [relationships]
  );
  const relationIndexRef = useRef(relationIndex);
  relationIndexRef.current = relationIndex;
  const relationshipsById = useMemo(
    () =>
      new Map(
        relationships.map((relationship) => [
          relationship.id,
          relationship,
        ])
      ),
    [relationships]
  );
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const introRef = useRef(intro);
  introRef.current = intro;

  /*
   * Posiciones finales.
   */
  const finalPos =
    useMemo(
      () =>
        positions(
          records,
          relationships,
          undefined,
          relationIndex.neighborsByNode
        ),
      [
        records,
        relationships,
        relationIndex.neighborsByNode,
      ]
    );

  /*
   * Posiciones iniciales.
   */
  const startPos =
    useMemo(
      () =>
        introStart(
          records
        ),
      [records]
    );

  const frame =
    useRef<number>();
  const edgeCanvasFrame = useRef<number>();
  const edgeCanvasDrawRef = useRef<() => void>(() => {});
  const scheduleEdgeCanvasDrawRef = useRef<() => void>(() => {});
  const zoomFrame = useRef<number>();
  const nodeLabelScaleFrame = useRef<number>();
  const initialNodeLabelGapPx = useRef<number>();
  const pendingZoom = useRef<PendingZoom>();
  const dragMoveFrame = useRef<number>();
  const pendingDragPoint = useRef<PendingDragPoint>();
  const panMoveFrame = useRef<number>();
  const pendingPanPoint = useRef<PendingDragPoint>();
  const introRunRef = useRef(0);
  const lastIntroRequestRef = useRef(`${graphIntroRequest}`);
  const nodeRefs = useRef<Map<string, SVGGElement>>(new Map());
  const nodeLabelRefs = useRef<Map<string, SVGGElement>>(new Map());
  const edgeRefs = useRef<Map<string, SVGLineElement>>(new Map());
  const nodeRefCallbacks = useRef<
    Map<string, (element: SVGGElement | null) => void>
  >(new Map());
  const nodeLabelRefCallbacks = useRef<
    Map<string, (element: SVGGElement | null) => void>
  >(new Map());
  const edgeRefCallbacks = useRef<
    Map<string, (element: SVGLineElement | null) => void>
  >(new Map());
  const introRequestKey = `${graphIntroRequest}`;

  const getNodeRef = (id: string) => {
    const existing = nodeRefCallbacks.current.get(id);

    if (existing) {
      return existing;
    }

    const callback = (element: SVGGElement | null) => {
      if (element) {
        nodeRefs.current.set(id, element);
      } else {
        nodeRefs.current.delete(id);
      }
    };

    nodeRefCallbacks.current.set(id, callback);
    return callback;
  };

  const getNodeLabelRef = (id: string) => {
    const existing = nodeLabelRefCallbacks.current.get(id);

    if (existing) {
      return existing;
    }

    const callback = (element: SVGGElement | null) => {
      if (element) {
        nodeLabelRefs.current.set(id, element);
      } else {
        nodeLabelRefs.current.delete(id);
      }
    };

    nodeLabelRefCallbacks.current.set(id, callback);
    return callback;
  };

  const getEdgeRef = (id: string) => {
    const existing = edgeRefCallbacks.current.get(id);

    if (existing) {
      return existing;
    }

    const callback = (element: SVGLineElement | null) => {
      if (element) {
        edgeRefs.current.set(id, element);
      } else {
        edgeRefs.current.delete(id);
      }
    };

    edgeRefCallbacks.current.set(id, callback);
    return callback;
  };

  const updateNodeLabelPosition = (screenScale: number) => {
    if (isMobileTouchLayout || !Number.isFinite(screenScale) || screenScale <= 0) {
      return;
    }

    const gapPx =
      initialNodeLabelGapPx.current ?? NODE_LABEL_BASELINE_OFFSET * screenScale;
    const gapInSvgUnits = gapPx / screenScale;

    nodeLabelRefs.current.forEach((labelGroup) => {
      const text = labelGroup.querySelector<SVGTextElement>('.node-name');
      const radius = Number(labelGroup.dataset.nodeRadius);

      if (!text || !Number.isFinite(radius)) {
        return;
      }

      text.setAttribute('y', '0');

      let textBox: DOMRect;
      try {
        textBox = text.getBBox();
      } catch {
        return;
      }

      const strokeWidth = Number.parseFloat(
        window.getComputedStyle(text).strokeWidth
      );
      const strokeAllowance = Number.isFinite(strokeWidth)
        ? strokeWidth / 2
        : 0;
      const textBottom = textBox.y + textBox.height + strokeAllowance;
      const nextY = -radius - gapInSvgUnits - textBottom;

      text.setAttribute('y', `${nextY}`);
    });
  };

  const updateNodeLabelScale = () => {
    const svg = svgRef.current;
    const canvasLayer = graphCanvasLayerRef.current;

    if (!svg || !canvasLayer) {
      return;
    }

    const screenMatrix = svg.getScreenCTM();
    const screenScale = screenMatrix
      ? Math.hypot(screenMatrix.a, screenMatrix.b)
      : 0;

    if (!Number.isFinite(screenScale) || screenScale <= 0) {
      return;
    }

    const inverseScale = 1 / screenScale;

    if (!isMobileTouchLayout && initialNodeLabelGapPx.current === undefined) {
      initialNodeLabelGapPx.current =
        NODE_LABEL_BASELINE_OFFSET * screenScale;
    }

    canvasLayer.style.setProperty(
      '--node-label-font-size',
      `${NODE_LABEL_TARGET_PX * inverseScale}px`
    );
    canvasLayer.style.setProperty(
      '--node-label-stroke-width',
      `${NODE_LABEL_STROKE_PX * inverseScale}px`
    );
    canvasLayer.style.setProperty(
      '--node-label-emphasis-stroke-width',
      `${NODE_LABEL_EMPHASIS_STROKE_PX * inverseScale}px`
    );

    updateNodeLabelPosition(screenScale);
  };

  const scheduleNodeLabelScale = () => {
    if (nodeLabelScaleFrame.current !== undefined) {
      return;
    }

    nodeLabelScaleFrame.current = requestAnimationFrame(() => {
      nodeLabelScaleFrame.current = undefined;
      updateNodeLabelScale();
    });
  };

  const renderedPos = useMemo(() => {
    const next = new Map(finalPos);
    const customPositions = new Map(
      [...savedPositions].map(([id, point]) => [
        id,
        clampGraphPosition(point.x, point.y),
      ])
    );
    const priorityIds = new Set<string>();
    let hasCustomPositions = false;

    customPositions.forEach((point, id) => {
      if (next.has(id)) {
        next.set(id, clampGraphPosition(point.x, point.y));
        priorityIds.add(id);
        hasCustomPositions = true;
      }
    });

    if (!hasCustomPositions) {
      return finalPos;
    }

    const radii = new Map(
      [...next.keys()].map((id) => [
        id,
        nodeSizes(
          relationIndex.connectionCounts.get(id) ?? 0
        ).core,
      ])
    );

    const repaired = repairLayout(
      next,
      radii,
      {
        minX: MAX_LAYOUT_RADIUS + NODE_GAP,
        maxX: VIEW_WIDTH - MAX_LAYOUT_RADIUS - NODE_GAP,
        minY: MAX_LAYOUT_RADIUS + NODE_GAP,
        maxY: VIEW_HEIGHT - MAX_LAYOUT_RADIUS - NODE_GAP,
      },
      NODE_GAP,
      priorityIds,
      customPositions
    );

    const validation = validateLayout(
      repaired,
      radii,
      {
        minX: 0,
        maxX: VIEW_WIDTH,
        minY: 0,
        maxY: VIEW_HEIGHT,
      },
      NODE_GAP
    );

    const hasAutomaticLayoutIssue =
      validation.outOfBounds.some(
        (id) => !customPositions.has(id)
      ) ||
      validation.collisions.some(
        ({ firstId, secondId }) =>
          !customPositions.has(firstId) ||
          !customPositions.has(secondId)
      );

    if (!validation.valid && hasAutomaticLayoutIssue) {
      throw new Error(
        `Layout manual inválido: ${validation.collisions.length} colisiones y ${validation.outOfBounds.length} nodos fuera del viewport.`
      );
    }

    return repaired;
  }, [
    finalPos,
    relationIndex,
    savedPositions,
  ]);

  const introAnimationNodes = useMemo<IntroAnimationNode[]>(
    () =>
      records.map((record, i) => {
        const h = Math.abs(hash(record.id));

        return {
          id: record.id,
          from: startPos.get(record.id)!,
          to: renderedPos.get(record.id)!,
          phase: (h % 628) / 100 + i * 0.8,
          orbitWidth: 42 + (h % 55),
          orbitHeight: 30 + (h % 42),
        };
      }),
    [records, renderedPos, startPos]
  );

  useLayoutEffect(() => {
    if (isMobileTouchLayout) {
      return;
    }

    scheduleNodeLabelScale();
  }, [intro, isMobileTouchLayout, records, renderedPos, selectedId]);

  useEffect(
    () => () => {
      if (zoomFrame.current !== undefined) {
        cancelAnimationFrame(zoomFrame.current);
      }

      if (dragMoveFrame.current !== undefined) {
        cancelAnimationFrame(dragMoveFrame.current);
      }

      if (panMoveFrame.current !== undefined) {
        cancelAnimationFrame(panMoveFrame.current);
      }

      if (touchGestureFrame.current !== undefined) {
        cancelAnimationFrame(touchGestureFrame.current);
      }

      if (edgeCanvasFrame.current !== undefined) {
        cancelAnimationFrame(edgeCanvasFrame.current);
      }

      if (nodeLabelScaleFrame.current !== undefined) {
        cancelAnimationFrame(nodeLabelScaleFrame.current);
      }

    },
    []
  );

  useLayoutEffect(() => {
    const stage = graphStageRef.current;
    const canvasViewport = graphCanvasViewportRef.current;
    const canvasLayer = graphCanvasLayerRef.current;

    if (!stage || !canvasViewport || !canvasLayer) {
      return;
    }

    let frameId: number | undefined;
    let unlockFrameId: number | undefined;
    let initial = true;
    let viewportSize: { width: number; height: number } | undefined;

    const invalidateViewportSize = () => {
      viewportSize = undefined;
    };

    const applyViewportTransform = () => {
      frameId = undefined;

      const measuredViewportSize =
        viewportSize ??
        (() => {
          const viewportRect = canvasViewport.getBoundingClientRect();
          return {
            width: viewportRect.width,
            height: viewportRect.height,
          };
        })();

      viewportSize = measuredViewportSize;

      const width = Math.max(measuredViewportSize.width, 1);
      const height = Math.max(measuredViewportSize.height, 1);
      // Los paneles son overlays: nunca participan de la cámara del mapa.
      const availableWidth = width;
      const leftSpace = 0;
      const rightSpace = 0;
      const fullScale = Math.min(
        width / VIEW_WIDTH,
        height / VIEW_HEIGHT
      );
      const targetScale = Math.min(
        availableWidth / VIEW_WIDTH,
        height / VIEW_HEIGHT
      );
      const relativeScale = targetScale / Math.max(fullScale, 0.0001);
      const shiftX = (leftSpace - rightSpace) / 2;

      graphStageRef.current?.style.setProperty(
        '--graph-shift-x',
        `${shiftX}px`
      );
      graphStageRef.current?.style.setProperty(
        '--graph-left-space',
        `${leftSpace}px`
      );
      graphStageRef.current?.style.setProperty(
        '--graph-right-space',
        `${rightSpace}px`
      );
      graphStageRef.current?.style.setProperty(
        '--graph-layout-left',
        `${leftSpace}px`
      );
      graphStageRef.current?.style.setProperty(
        '--graph-layout-right',
        `${rightSpace}px`
      );

      if (initial) {
        canvasLayer.style.transition = 'none';
        canvasViewport.style.transition = 'none';
      } else {
        canvasLayer.style.transition = 'transform .32s ease';
        canvasViewport.style.transition = 'clip-path .32s ease';
      }

      canvasLayer.style.transform =
        `translate3d(${shiftX}px, 0, 0) scale(${relativeScale})`;
      canvasViewport.style.clipPath =
        `inset(0px ${rightSpace}px 0px ${leftSpace}px)`;

      scheduleNodeLabelScale();

      if (initial) {
        initial = false;
        unlockFrameId = requestAnimationFrame(() => {
          unlockFrameId = undefined;
          canvasLayer.style.transition =
            'transform .32s ease';
          canvasViewport.style.transition = 'clip-path .32s ease';
        });
      }
    };

    const scheduleViewportTransform = () => {
      if (frameId !== undefined) {
        return;
      }

      frameId = requestAnimationFrame(applyViewportTransform);
    };

    applyViewportTransform();

    const resizeObserver =
      typeof ResizeObserver === 'undefined'
        ? undefined
        : new ResizeObserver((entries) => {
            const entry = entries[0];

            if (entry) {
              viewportSize = {
                width: entry.contentRect.width,
                height: entry.contentRect.height,
              };
            }

            scheduleViewportTransform();
            scheduleEdgeCanvasDrawRef.current();
            scheduleNodeLabelScale();
          });

    resizeObserver?.observe(canvasViewport);
    const handleWindowResize = () => {
      invalidateViewportSize();
      scheduleViewportTransform();
      scheduleEdgeCanvasDrawRef.current();
      scheduleNodeLabelScale();
    };

    window.addEventListener('resize', handleWindowResize);

    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener('resize', handleWindowResize);

      if (frameId !== undefined) {
        cancelAnimationFrame(frameId);
      }

      if (unlockFrameId !== undefined) {
        cancelAnimationFrame(unlockFrameId);
      }
    };
  }, []);

  /*
   * ============================================================
   * ANIMACIÓN INICIAL
   * ============================================================
   */
  useLayoutEffect(() => {
    if (lastIntroRequestRef.current === introRequestKey) {
      return;
    }

    lastIntroRequestRef.current = introRequestKey;
    graphWrapRef.current?.removeAttribute('data-intro-finished');
    networkLinesRef.current?.style.removeProperty('opacity');
    edgeCanvasRef.current?.style.setProperty('opacity', '0');
    setIntro(true);
  }, [introRequestKey]);

  useEffect(() => {
    const runId = ++introRunRef.current;

    if (frame.current !== undefined) {
      cancelAnimationFrame(frame.current);
      frame.current = undefined;
    }

    const started =
      performance.now();

    const tick = (
      now: number
    ) => {
      if (introRunRef.current !== runId) {
        return;
      }

      const raw =
        Math.min(
          1,
          (now -
            started) /
            INTRO_MS
        );

      const eased =
        1 -
        Math.pow(
          1 - raw,
          4
        );

      const energy = Math.pow(
        1 - raw,
        2.35
      );

      introAnimationNodes.forEach(
        ({
          id,
          from,
          to,
          phase,
          orbitWidth,
          orbitHeight,
        }) => {
          const orbitX =
            Math.sin(
              raw * 18 +
                phase
            ) *
            orbitWidth *
            energy;

          const orbitY =
            Math.cos(
              raw * 15 +
                phase
            ) *
            orbitHeight *
            energy;

          const x =
            from.x +
            (to.x - from.x) *
              eased +
            orbitX;
          const y =
            from.y +
            (to.y - from.y) *
              eased +
            orbitY;
          const element = nodeRefs.current.get(id);

          element?.setAttribute(
            'transform',
            `translate(${x},${y})`
          );
        }
      );

      if (raw < 1) {
        frame.current =
          requestAnimationFrame(
            tick
          );
      } else {
        if (introRunRef.current === runId) {
          frame.current = undefined;
          setIntro(false);
        }
      }
    };

    frame.current =
      requestAnimationFrame(
        tick
      );

    return () => {
      if (frame.current !== undefined) {
        cancelAnimationFrame(
          frame.current
        );
        frame.current = undefined;
      }
    };

    // The animation intentionally starts only when the intro request changes.
    // Its current node data is captured from that render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [introRequestKey]);

  /*
   * El layout final ya contiene el radio real de cada núcleo. Para evitar que
   * aparezca de golpe al terminar la intro, conservamos visualmente el radio
   * inicial y animamos solo un transform del SVG durante 1,5 segundos.
   */
  useLayoutEffect(() => {
    if (intro) {
      return;
    }

    const cores = [...nodeRefs.current.values()]
      .map((node) =>
        node.querySelector<SVGCircleElement>('.node-core')
      )
      .filter((core): core is SVGCircleElement => core !== null);
    let growthFrame: number | undefined;
    let growthEndCore: SVGCircleElement | undefined;
    let growthEndHandler:
      | ((event: TransitionEvent) => void)
      | undefined;

    const revealRelations = () => {
      const networkLines = networkLinesRef.current;
      const edgeCanvas = edgeCanvasRef.current;

      if (!networkLines && !edgeCanvas) {
        return;
      }

      networkLines?.style.setProperty('opacity', '1');
      edgeCanvas?.style.setProperty('opacity', '1');
      scheduleEdgeCanvasDrawRef.current();
      graphWrapRef.current?.setAttribute(
        'data-intro-finished',
        'true'
      );
    };

    cores.forEach((core) => {
      const finalRadius = Number(core.getAttribute('r')) || INTRO_CORE_RADIUS;
      const initialScale = Math.min(
        1,
        INTRO_CORE_RADIUS / finalRadius
      );

      core.style.transition = 'none';
      core.style.transform = `scale(${initialScale})`;
    });

    if (cores.length === 0) {
      revealRelations();
      return;
    }

    // Flush the initial state once for the whole collection instead of
    // forcing a layout read after every individual style write.
    if (cores.length > 0) {
      void cores[0].getBoundingClientRect();
    }

    cores.forEach((core) => {
      core.style.transition = `transform ${INTRO_GROWTH_MS}ms ease-in-out`;
    });

    growthEndCore = cores.find(
      (core) =>
        (Number(core.getAttribute('r')) || INTRO_CORE_RADIUS) >
        INTRO_CORE_RADIUS
    );

    if (growthEndCore) {
      growthEndHandler = (event: TransitionEvent) => {
        if (event.propertyName === 'transform') {
          revealRelations();
        }
      };
      growthEndCore.addEventListener(
        'transitionend',
        growthEndHandler
      );
    }

    growthFrame = requestAnimationFrame(() => {
      growthFrame = undefined;

      cores.forEach((core) => {
        core.style.transform = 'scale(1)';
      });

      // Dejar que el frame de inicio del crecimiento se pinte antes de
      // habilitar la transición de opacidad de toda la capa de relaciones.
      if (!growthEndCore) {
        revealRelations();
      }
    });

    return () => {
      if (growthFrame !== undefined) {
        cancelAnimationFrame(growthFrame);
      }

      if (growthEndCore && growthEndHandler) {
        growthEndCore.removeEventListener(
          'transitionend',
          growthEndHandler
        );
      }

    };
  }, [intro]);

  const pos =
    intro
      ? startPos
      : renderedPos;

  const drawCanvasEdges = () => {
    if (!USE_CANVAS_EDGES) {
      return;
    }

    const canvas = edgeCanvasRef.current;

    if (!canvas) {
      return;
    }

    const edgesRevealed =
      graphWrapRef.current?.getAttribute('data-intro-finished') ===
      'true';

    canvas.style.opacity = edgesRevealed ? '1' : '0';

    if (intro || !edgesRevealed) {
      return;
    }

    const context = canvas.getContext('2d');

    if (!context) {
      return;
    }

    const cssWidth = Math.max(canvas.clientWidth, 1);
    const cssHeight = Math.max(canvas.clientHeight, 1);
    const devicePixelRatio = Math.min(
      window.devicePixelRatio || 1,
      EDGE_CANVAS_MAX_DPR
    );
    const bitmapWidth = Math.max(
      1,
      Math.round(cssWidth * devicePixelRatio)
    );
    const bitmapHeight = Math.max(
      1,
      Math.round(cssHeight * devicePixelRatio)
    );

    if (
      canvas.width !== bitmapWidth ||
      canvas.height !== bitmapHeight
    ) {
      canvas.width = bitmapWidth;
      canvas.height = bitmapHeight;
    }

    const viewBox = viewBoxRef.current;
    const scale = Math.min(
      cssWidth / viewBox.width,
      cssHeight / viewBox.height
    );
    const offsetX =
      (cssWidth - viewBox.width * scale) / 2;
    const offsetY =
      (cssHeight - viewBox.height * scale) / 2;

    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, bitmapWidth, bitmapHeight);
    context.setTransform(
      devicePixelRatio * scale,
      0,
      0,
      devicePixelRatio * scale,
      devicePixelRatio * (offsetX - viewBox.x * scale),
      devicePixelRatio * (offsetY - viewBox.y * scale)
    );
    context.lineCap = 'butt';

    const dragged = dragRef.current;
    const draggedId = dragged?.position ? dragged.id : undefined;
    const draggedPosition = dragged?.position;
    const selectedRelations = selectedId
      ? relationIndex.relationshipsByNode.get(selectedId)
      : undefined;
    const hoveredRelations = hoveredIdRef.current
      ? relationIndex.relationshipsByNode.get(hoveredIdRef.current)
      : undefined;
    const baseEdgeWidth =
      Math.min(1.15, Math.max(0.8, 0.65 / Math.max(scale, 0.01)));
    const hoveredEdgeColor = graphEdgeColors.highlighted;

    const drawRelationships = (
      relations: readonly Relationship[],
      strokeStyle: string,
      lineWidth: number,
      alpha: number,
      predicate?: (relationship: Relationship) => boolean
    ) => {
      context.beginPath();
      context.strokeStyle = strokeStyle;
      context.lineWidth = lineWidth;
      context.globalAlpha = alpha;

      relations.forEach((relationship) => {
        if (predicate && !predicate(relationship)) {
          return;
        }

        appendCanvasRelation(
          context,
          relationship,
          pos,
          draggedId,
          draggedPosition
        );
      });

      context.stroke();
    };

    drawRelationships(
      dedupeRelationships(relationships),
      graphEdgeColors.normal,
      baseEdgeWidth,
      0.42
    );

    if (selectedRelations) {
      drawRelationships(
        selectedRelations,
        graphEdgeColors.active,
        baseEdgeWidth * 1.3,
        0.94
      );
    }

    if (hoveredRelations) {
      const hoveredIsActive = (relationship: Relationship) =>
        !!selectedId &&
        (relationship.sourceId === selectedId ||
          relationship.targetId === selectedId);

      drawRelationships(
        hoveredRelations,
        hoveredEdgeColor,
        baseEdgeWidth * 1.75,
        1,
        (relationship) =>
          hoveredIsActive(relationship) &&
          (relationship.sourceId === selectedId ||
            relationship.targetId === selectedId)
      );
      drawRelationships(
        hoveredRelations,
        hoveredEdgeColor,
        baseEdgeWidth * 1.5,
        0.92,
        (relationship) =>
          !hoveredIsActive(relationship) &&
          (relationship.sourceId === selectedId ||
            relationship.targetId === selectedId)
      );
    }

    context.globalAlpha = 1;

  };

  const scheduleCanvasEdgesDraw = () => {
    if (
      !USE_CANVAS_EDGES ||
      edgeCanvasFrame.current !== undefined
    ) {
      return;
    }

    edgeCanvasFrame.current = requestAnimationFrame(() => {
      edgeCanvasFrame.current = undefined;
      edgeCanvasDrawRef.current();
    });
  };

  edgeCanvasDrawRef.current = drawCanvasEdges;
  scheduleEdgeCanvasDrawRef.current = scheduleCanvasEdgesDraw;

  useLayoutEffect(() => {
    scheduleCanvasEdgesDraw();
  }, [intro, relationships, renderedPos, selectedId]);

  const setHoverNodeVisual = (id: string, active: boolean) => {
    const node = nodeRefs.current.get(id);
    const label = nodeLabelRefs.current.get(id);

    if (!node && !label) {
      return;
    }

    node?.classList.toggle('hovered', active);
    label?.classList.toggle('hovered', active);

    if (!node) {
      return;
    }

    const selected = node.classList.contains('selected');
    const introNode = node.classList.contains('intro-node');
    const sizes = nodeSizes(
      relationIndex.connectionCounts.get(id) ?? 0
    );
    const core = node.querySelector<SVGCircleElement>('.node-core');

    core?.setAttribute(
      'r',
      `${getVisualNodeRadius(
        sizes.core,
        selected,
        node.classList.contains('neighbor'),
        introNode,
        active
      )}`
    );
    label?.setAttribute(
      'data-node-radius',
      `${getVisualNodeRadius(
        sizes.core,
        selected,
        node.classList.contains('neighbor'),
        introNode,
        active
      )}`
    );
    scheduleNodeLabelScale();
  };

  const setHoverEdgeVisual = (rel: Relationship, active: boolean) => {
    edgeRefs.current
      .get(rel.id)
      ?.parentElement
      ?.classList.toggle('hover-active', active);
  };

  const applyHoverVisuals = (id: string, active: boolean) => {
    setHoverNodeVisual(id, active);

    relationIndex.neighborsByNode
      .get(id)
      ?.forEach((neighborId) => {
        nodeRefs.current
          .get(neighborId)
          ?.classList.toggle('hover-neighbor', active);
        nodeLabelRefs.current
          .get(neighborId)
          ?.classList.toggle('hover-neighbor', active);
      });

    relationIndex.relationshipsByNode
      .get(id)
      ?.forEach((rel) => setHoverEdgeVisual(rel, active));
  };

  const setHoveredNode = (nextId?: string) => {
    if (selectedId) {
      const previousId = hoveredIdRef.current;

      if (previousId) {
        applyHoverVisuals(previousId, false);
        hoveredIdRef.current = undefined;
        scheduleEdgeCanvasDrawRef.current();
      }

      return;
    }

    if (
      nextId &&
      !isNodeInteractiveInFocus(
        nextId,
        selectedId,
        relationIndex.neighborsByNode
      )
    ) {
      return;
    }

    const previousId = hoveredIdRef.current;

    if (previousId === nextId) {
      return;
    }

    if (previousId) {
      applyHoverVisuals(previousId, false);
    }

    hoveredIdRef.current = nextId;

    if (nextId) {
      applyHoverVisuals(nextId, true);
    }

    scheduleEdgeCanvasDrawRef.current();
  };

  useEffect(() => {
    const currentId = hoveredIdRef.current;

    if (selectedId) {
      if (currentId) {
        applyHoverVisuals(currentId, false);
        hoveredIdRef.current = undefined;
        scheduleEdgeCanvasDrawRef.current();
      }

      return;
    }

    if (
      currentId &&
      !isNodeInteractiveInFocus(
        currentId,
        selectedId,
        relationIndex.neighborsByNode
      )
    ) {
      setHoveredNode(undefined);
    } else if (currentId) {
      applyHoverVisuals(currentId, true);
    }
  }, [selectedId, relationIndex]);

  const resolveDraggedPoint = (id: string, start: P): P => {
    const occupied = dragSpatialHashRef.current;
    const radius = nodeSizes(
      relationIndex.connectionCounts.get(id) ?? 0
    ).core;
    const maxRadius = MAX_LAYOUT_RADIUS;
    const bounds = {
      minX: maxRadius + NODE_GAP,
      maxX: VIEW_WIDTH - maxRadius - NODE_GAP,
      minY: maxRadius + NODE_GAP,
      maxY: VIEW_HEIGHT - maxRadius - NODE_GAP,
    };
    const candidateIsAvailable = (candidate: P) =>
      occupied
        ?.nearby(candidate, radius + maxRadius + NODE_GAP)
        .every((entry) =>
          Math.hypot(
            candidate.x - entry.point.x,
            candidate.y - entry.point.y
          ) >= radius + entry.radius + NODE_GAP
        ) ?? true;
    const initial = {
      x: Math.max(bounds.minX, Math.min(bounds.maxX, start.x)),
      y: Math.max(bounds.minY, Math.min(bounds.maxY, start.y)),
    };

    if (candidateIsAvailable(initial)) {
      return initial;
    }

    const baseAngle =
      (Math.abs(hash(id)) % 360) * (Math.PI / 180);
    const goldenAngle = Math.PI * (3 - Math.sqrt(5));

    for (let attempt = 1; attempt <= 12000; attempt++) {
      const distance = 7 * Math.sqrt(attempt);
      const angle = baseAngle + attempt * goldenAngle;
      const candidate = {
        x: start.x + Math.cos(angle) * distance,
        y: start.y + Math.sin(angle) * distance * 0.78,
      };

      if (
        candidate.x >= bounds.minX &&
        candidate.x <= bounds.maxX &&
        candidate.y >= bounds.minY &&
        candidate.y <= bounds.maxY &&
        candidateIsAvailable(candidate)
      ) {
        return candidate;
      }
    }

    throw new Error(
      `No hay espacio suficiente para mover el nodo ${id} sin colisiones.`
    );
  };

  const screenToGraphPointWithMatrix = (
    clientX: number,
    clientY: number,
    matrix: DOMMatrix
  ): P | undefined => {
    const svg = svgRef.current;

    if (!svg) {
      return undefined;
    }

    const point = svg.createSVGPoint();
    point.x = clientX;
    point.y = clientY;

    const graphPoint = point.matrixTransform(
      matrix.inverse()
    );

    return {
      x: graphPoint.x,
      y: graphPoint.y,
    };
  };

  const screenToGraphPoint = (
    clientX: number,
    clientY: number
  ): P | undefined => {
    const svg = svgRef.current;
    const screenMatrix = svg?.getScreenCTM();

    if (!svg || !screenMatrix) {
      return undefined;
    }

    const graphPoint = screenToGraphPointWithMatrix(
      clientX,
      clientY,
      screenMatrix
    );

    if (!graphPoint) {
      return undefined;
    }

    return {
      x: Math.max(0, Math.min(VIEW_WIDTH, graphPoint.x)),
      y: Math.max(0, Math.min(VIEW_HEIGHT, graphPoint.y)),
    };
  };

  const zoomAt = (
    clientX: number,
    clientY: number,
    factor: number
  ) => {
    const point = screenToGraphPoint(clientX, clientY);

    if (!point) {
      return;
    }

    const current = viewBoxRef.current;
    const nextScale = Math.max(
      MIN_ZOOM,
      Math.min(MAX_ZOOM, current.scale * factor)
    );
    const nextWidth = VIEW_WIDTH / nextScale;
    const nextHeight = VIEW_HEIGHT / nextScale;
    const relativeX =
      (point.x - current.x) / current.width;
    const relativeY =
      (point.y - current.y) / current.height;
    const next = {
      scale: nextScale,
      width: nextWidth,
      height: nextHeight,
      x: Math.max(
        0,
        Math.min(VIEW_WIDTH - nextWidth, point.x - relativeX * nextWidth)
      ),
      y: Math.max(
        0,
        Math.min(VIEW_HEIGHT - nextHeight, point.y - relativeY * nextHeight)
      ),
    };

    viewBoxRef.current = next;
    svgRef.current?.setAttribute(
      'viewBox',
      `${next.x} ${next.y} ${next.width} ${next.height}`
    );
    scheduleNodeLabelScale();
    scheduleEdgeCanvasDrawRef.current();
  };

  const isMobileTouchPointer = (
    event: PointerEvent<Element>
  ) =>
    isMobileTouchLayout && event.pointerType === 'touch';

  const applyTouchViewBox = (next: ViewBox) => {
    viewBoxRef.current = next;
    svgRef.current?.setAttribute(
      'viewBox',
      `${next.x} ${next.y} ${next.width} ${next.height}`
    );
    scheduleNodeLabelScale();
    scheduleEdgeCanvasDrawRef.current();
  };

  const distanceBetweenTouchPoints = (
    first: ActiveTouchPoint,
    second: ActiveTouchPoint
  ) =>
    Math.hypot(
      second.clientX - first.clientX,
      second.clientY - first.clientY
    );

  const midpointBetweenTouchPoints = (
    first: ActiveTouchPoint,
    second: ActiveTouchPoint
  ): P => ({
    x: (first.clientX + second.clientX) / 2,
    y: (first.clientY + second.clientY) / 2,
  });

  const rebaseSingleTouchPan = (
    gesture: TouchGestureState,
    point: ActiveTouchPoint
  ) => {
    const svg = svgRef.current;
    const screenMatrix = svg?.getScreenCTM();
    const startPoint = screenMatrix
      ? screenToGraphPointWithMatrix(
          point.clientX,
          point.clientY,
          screenMatrix
        )
      : undefined;

    if (!svg || !screenMatrix || !startPoint) {
      return;
    }

    gesture.mode = 'pan';
    gesture.startClientX = point.clientX;
    gesture.startClientY = point.clientY;
    gesture.startPoint = startPoint;
    gesture.startScreenMatrix = screenMatrix;
    gesture.startViewBox = { ...viewBoxRef.current };
    gesture.moved = true;
    suppressClickRef.current = true;
  };

  const beginTouchPinch = (gesture: TouchGestureState) => {
    const [first, second] = [...gesture.pointers.values()];
    const svg = svgRef.current;

    if (!first || !second || !svg) {
      return;
    }

    const screenMatrix = svg.getScreenCTM();
    const midpoint = midpointBetweenTouchPoints(first, second);
    const anchor = screenMatrix
      ? screenToGraphPointWithMatrix(
          midpoint.x,
          midpoint.y,
          screenMatrix
        )
      : undefined;

    if (!screenMatrix || !anchor) {
      return;
    }

    gesture.mode = 'pinch';
    gesture.moved = true;
    gesture.pinchStartDistance = Math.max(
      1,
      distanceBetweenTouchPoints(first, second)
    );
    gesture.pinchStartMidpoint = midpoint;
    gesture.pinchAnchor = anchor;
    gesture.pinchStartScreenMatrix = screenMatrix;
    gesture.pinchStartViewBox = { ...viewBoxRef.current };
    suppressClickRef.current = true;
  };

  const applyTouchPanMove = (
    gesture: TouchGestureState,
    point: ActiveTouchPoint
  ) => {
    const distance = Math.hypot(
      point.clientX - gesture.startClientX,
      point.clientY - gesture.startClientY
    );

    if (!gesture.moved && distance < 8) {
      return;
    }

    gesture.mode = 'pan';
    gesture.moved = true;
    suppressClickRef.current = true;

    const currentPoint = screenToGraphPointWithMatrix(
      point.clientX,
      point.clientY,
      gesture.startScreenMatrix
    );

    if (!currentPoint) {
      return;
    }

    const startViewBox = gesture.startViewBox;
    const next = {
      scale: startViewBox.scale,
      width: startViewBox.width,
      height: startViewBox.height,
      x: Math.max(
        0,
        Math.min(
          VIEW_WIDTH - startViewBox.width,
          startViewBox.x -
            (currentPoint.x - gesture.startPoint.x)
        )
      ),
      y: Math.max(
        0,
        Math.min(
          VIEW_HEIGHT - startViewBox.height,
          startViewBox.y -
            (currentPoint.y - gesture.startPoint.y)
        )
      ),
    };

    applyTouchViewBox(next);
  };

  const applyTouchPinchMove = (gesture: TouchGestureState) => {
    const [first, second] = [...gesture.pointers.values()];
    const startViewBox = gesture.pinchStartViewBox;
    const startScreenMatrix = gesture.pinchStartScreenMatrix;

    if (!first || !second || !startViewBox || !startScreenMatrix) {
      return;
    }

    const midpoint = midpointBetweenTouchPoints(first, second);
    const distance = Math.max(
      1,
      distanceBetweenTouchPoints(first, second)
    );
    const factor = distance / gesture.pinchStartDistance;
    const nextScale = Math.max(
      MIN_ZOOM,
      Math.min(MAX_ZOOM, startViewBox.scale * factor)
    );
    const nextWidth = VIEW_WIDTH / nextScale;
    const nextHeight = VIEW_HEIGHT / nextScale;
    const pointAtCurrentMidpoint =
      screenToGraphPointWithMatrix(
        midpoint.x,
        midpoint.y,
        startScreenMatrix
      );

    if (!pointAtCurrentMidpoint) {
      return;
    }

    const relativeX =
      (pointAtCurrentMidpoint.x - startViewBox.x) /
      startViewBox.width;
    const relativeY =
      (pointAtCurrentMidpoint.y - startViewBox.y) /
      startViewBox.height;
    const next = {
      scale: nextScale,
      width: nextWidth,
      height: nextHeight,
      x: Math.max(
        0,
        Math.min(
          VIEW_WIDTH - nextWidth,
          gesture.pinchAnchor.x - relativeX * nextWidth
        )
      ),
      y: Math.max(
        0,
        Math.min(
          VIEW_HEIGHT - nextHeight,
          gesture.pinchAnchor.y - relativeY * nextHeight
        )
      ),
    };

    applyTouchViewBox(next);
  };

  const scheduleTouchGestureFrame = () => {
    if (touchGestureFrame.current !== undefined) {
      return;
    }

    touchGestureFrame.current = requestAnimationFrame(() => {
      touchGestureFrame.current = undefined;
      const gesture = touchGestureRef.current;

      if (!gesture) {
        return;
      }

      if (gesture.pointers.size >= 2) {
        applyTouchPinchMove(gesture);
        return;
      }

      const [point] = gesture.pointers.values();
      if (point) {
        applyTouchPanMove(gesture, point);
      }
    });
  };

  const handleTouchPointerDown = (
    event: PointerEvent<Element>
  ) => {
    if (intro) {
      return;
    }

    const existing = touchGestureRef.current;

    if (!existing) {
      const svg = svgRef.current;
      const screenMatrix = svg?.getScreenCTM();
      const startPoint = screenMatrix
        ? screenToGraphPointWithMatrix(
            event.clientX,
            event.clientY,
            screenMatrix
          )
        : undefined;

      if (!svg || !screenMatrix || !startPoint) {
        return;
      }

      touchGestureRef.current = {
        pointers: new Map([
          [event.pointerId, {
            clientX: event.clientX,
            clientY: event.clientY,
          }],
        ]),
        mode: 'tap',
        startClientX: event.clientX,
        startClientY: event.clientY,
        startPoint,
        startScreenMatrix: screenMatrix,
        startViewBox: { ...viewBoxRef.current },
        moved: false,
        pinchStartDistance: 1,
        pinchStartMidpoint: {
          x: event.clientX,
          y: event.clientY,
        },
        pinchAnchor: startPoint,
      };
    } else {
      existing.pointers.set(event.pointerId, {
        clientX: event.clientX,
        clientY: event.clientY,
      });

      if (existing.pointers.size === 2) {
        beginTouchPinch(existing);
      }
    }

    event.stopPropagation();
    if (touchGestureRef.current?.pointers.size === 2) {
      event.preventDefault();
    }

    if (event.currentTarget.hasPointerCapture(event.pointerId) === false) {
      event.currentTarget.setPointerCapture(event.pointerId);
    }
  };

  const handleTouchPointerMove = (
    event: PointerEvent<Element>
  ) => {
    const gesture = touchGestureRef.current;
    const point = gesture?.pointers.get(event.pointerId);

    if (!gesture || !point) {
      return;
    }

    point.clientX = event.clientX;
    point.clientY = event.clientY;
    event.preventDefault();
    scheduleTouchGestureFrame();
  };

  const finishTouchPointer = (
    event: PointerEvent<Element>,
    canceled: boolean
  ) => {
    const gesture = touchGestureRef.current;

    if (!gesture?.pointers.has(event.pointerId)) {
      return;
    }

    gesture.pointers.delete(event.pointerId);
    if (canceled) {
      gesture.moved = true;
      suppressClickRef.current = true;
    }

    if (gesture.pointers.size === 1 && !canceled) {
      const [remaining] = gesture.pointers.values();
      if (remaining) {
        rebaseSingleTouchPan(gesture, remaining);
      }
      return;
    }

    if (gesture.pointers.size === 0) {
      touchGestureRef.current = undefined;
      if (touchGestureFrame.current !== undefined) {
        cancelAnimationFrame(touchGestureFrame.current);
        touchGestureFrame.current = undefined;
      }
    }
  };

  const beginMapPan = (
    event: PointerEvent<SVGSVGElement>
  ) => {
    if (isMobileTouchPointer(event)) {
      handleTouchPointerDown(event);
      return;
    }

    if (
      intro ||
      zoomMode ||
      viewBoxRef.current.scale <= MIN_ZOOM
    ) {
      return;
    }

    const target = event.target;

    if (
      target instanceof Element &&
      target.closest('.node')
    ) {
      return;
    }

    const svg = svgRef.current;
    const screenMatrix = svg?.getScreenCTM();

    if (!svg || !screenMatrix) {
      return;
    }

    const startPoint = screenToGraphPointWithMatrix(
      event.clientX,
      event.clientY,
      screenMatrix
    );

    if (!startPoint) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    suppressClickRef.current = false;
    panRef.current = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startPoint,
      startScreenMatrix: screenMatrix,
      startViewBox: { ...viewBoxRef.current },
      moved: false,
    };
    graphStageRef.current?.classList.add('map-panning');
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const applyMapPanMove = (
    clientX: number,
    clientY: number
  ) => {
    const pan = panRef.current;

    if (!pan) {
      return;
    }

    const distance = Math.hypot(
      clientX - pan.startClientX,
      clientY - pan.startClientY
    );

    if (!pan.moved && distance < 3) {
      return;
    }

    pan.moved = true;
    suppressClickRef.current = true;

    const point = screenToGraphPointWithMatrix(
      clientX,
      clientY,
      pan.startScreenMatrix
    );

    if (!point) {
      return;
    }

    const deltaX = point.x - pan.startPoint.x;
    const deltaY = point.y - pan.startPoint.y;
    const nextWidth = pan.startViewBox.width;
    const nextHeight = pan.startViewBox.height;
    const next = {
      scale: pan.startViewBox.scale,
      width: nextWidth,
      height: nextHeight,
      x: Math.max(
        0,
        Math.min(
          VIEW_WIDTH - nextWidth,
          pan.startViewBox.x - deltaX
        )
      ),
      y: Math.max(
        0,
        Math.min(
          VIEW_HEIGHT - nextHeight,
          pan.startViewBox.y - deltaY
        )
      ),
    };

    viewBoxRef.current = next;
    svgRef.current?.setAttribute(
      'viewBox',
      `${next.x} ${next.y} ${next.width} ${next.height}`
    );
    scheduleEdgeCanvasDrawRef.current();
  };

  const flushMapPanMove = () => {
    if (panMoveFrame.current !== undefined) {
      cancelAnimationFrame(panMoveFrame.current);
      panMoveFrame.current = undefined;
    }

    const pending = pendingPanPoint.current;
    pendingPanPoint.current = undefined;

    if (pending) {
      applyMapPanMove(pending.clientX, pending.clientY);
    }
  };

  const scheduleZoomAt = (
    clientX: number,
    clientY: number,
    factor: number
  ) => {
    const current = pendingZoom.current;

    pendingZoom.current = {
      clientX,
      clientY,
      factor: current ? current.factor * factor : factor,
    };

    if (zoomFrame.current !== undefined) {
      return;
    }

    zoomFrame.current = requestAnimationFrame(() => {
      zoomFrame.current = undefined;
      const next = pendingZoom.current;
      pendingZoom.current = undefined;

      if (next) {
        zoomAt(next.clientX, next.clientY, next.factor);
      }
    });
  };

  const handleWheel = (event: WheelEvent<SVGSVGElement>) => {
    if (!zoomMode) {
      return;
    }

    event.preventDefault();
    scheduleZoomAt(
      event.clientX,
      event.clientY,
      event.deltaY < 0 ? 1.18 : 0.85
    );
  };

  const handleZoomClick = (
    event: MouseEvent<SVGSVGElement>
  ) => {
    if (!zoomMode) {
      return;
    }

    const target = event.target;

    if (target instanceof Element && target.closest('.node')) {
      return;
    }

    event.preventDefault();
    zoomAt(
      event.clientX,
      event.clientY,
      zoomDirection === 'in' ? 1.35 : 0.74
    );
  };

  const handlePointerDown = (
    event: PointerEvent<SVGGElement>,
    id: string
  ) => {
    if (isMobileTouchPointer(event)) {
      handleTouchPointerDown(event);
      return;
    }

    if (intro) {
      return;
    }

    if (
      !isNodeInteractiveInFocus(
        id,
        selectedId,
        relationIndex.neighborsByNode
      )
    ) {
      return;
    }

    if (zoomMode) {
      event.preventDefault();
      event.stopPropagation();
      zoomAt(
        event.clientX,
        event.clientY,
        zoomDirection === 'in' ? 1.35 : 0.74
      );
      return;
    }

    if (!canEdit) {
      return;
    }

    const point = screenToGraphPoint(
      event.clientX,
      event.clientY
    );
    const nodePosition = pos.get(id);

    if (!point || !nodePosition) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    suppressClickRef.current = false;
    const dragSpatialHash = new SpatialHash(SPATIAL_CELL_SIZE);

    pos.forEach((otherPoint, otherId) => {
      if (otherId !== id) {
        dragSpatialHash.insert(
          otherId,
          otherPoint,
          nodeSizes(
            relationIndex.connectionCounts.get(otherId) ?? 0
          ).core
        );
      }
    });

    dragSpatialHashRef.current = dragSpatialHash;
    nodeRefs.current.get(id)?.classList.add('dragging');
    dragRef.current = {
      id,
      offsetX: nodePosition.x - point.x,
      offsetY: nodePosition.y - point.y,
      startX: point.x,
      startY: point.y,
      initialPosition: { ...nodePosition },
      moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const commitNodePosition = (id: string, point: P) => {
    onPositionChange(id, point);

    const nextVersion =
      (positionSaveVersionsRef.current.get(id) ?? 0) + 1;
    positionSaveVersionsRef.current.set(id, nextVersion);

    const previousRequest =
      positionSaveChainsRef.current.get(id) ??
      Promise.resolve();
    const request = previousRequest
      .catch(() => undefined)
      .then(() => saveNodePosition(id, point.x, point.y));

    positionSaveChainsRef.current.set(id, request);

    void request
      .catch((error) => {
        if (
          positionSaveVersionsRef.current.get(id) !==
          nextVersion
        ) {
          return;
        }

        const reason =
          error instanceof ApiError
            ? error.message
            : undefined;
        onPositionSaveError(id, reason);
      })
      .finally(() => {
        if (
          positionSaveChainsRef.current.get(id) ===
          request
        ) {
          positionSaveChainsRef.current.delete(id);
        }
      });
  };

  const applyDragMove = (
    clientX: number,
    clientY: number
  ) => {
    const drag = dragRef.current;

    if (!drag) {
      return;
    }

    const point = screenToGraphPoint(clientX, clientY);

    if (!point) {
      return;
    }

    const distance = Math.hypot(
      point.x - drag.startX,
      point.y - drag.startY
    );

    if (!drag.moved && distance < 3) {
      return;
    }

    drag.moved = true;
    suppressClickRef.current = true;

    const nextPoint = resolveDraggedPoint(drag.id, {
      x: point.x + drag.offsetX,
      y: point.y + drag.offsetY,
    });

    drag.position = nextPoint;
    nodeRefs.current
      .get(drag.id)
      ?.setAttribute(
        'transform',
        `translate(${nextPoint.x},${nextPoint.y})`
      );
    nodeLabelRefs.current
      .get(drag.id)
      ?.setAttribute(
        'transform',
        `translate(${nextPoint.x},${nextPoint.y})`
      );

    if (USE_CANVAS_EDGES) {
      scheduleEdgeCanvasDrawRef.current();
    } else {
      relationIndex.relationshipsByNode
        .get(drag.id)
        ?.forEach((rel) => {
          const source =
            rel.sourceId === drag.id
              ? nextPoint
              : pos.get(rel.sourceId);
          const target =
            rel.targetId === drag.id
              ? nextPoint
              : pos.get(rel.targetId);
          const line = edgeRefs.current.get(rel.id);

          if (source && target && line) {
            line.setAttribute('x1', `${source.x}`);
            line.setAttribute('y1', `${source.y}`);
            line.setAttribute('x2', `${target.x}`);
            line.setAttribute('y2', `${target.y}`);
          }
        });
    }
  };

  const flushDragMove = () => {
    if (dragMoveFrame.current !== undefined) {
      cancelAnimationFrame(dragMoveFrame.current);
      dragMoveFrame.current = undefined;
    }

    const pending = pendingDragPoint.current;
    pendingDragPoint.current = undefined;

    if (pending) {
      applyDragMove(pending.clientX, pending.clientY);
    }
  };

  const handlePointerMove = (
    event: PointerEvent<SVGSVGElement>
  ) => {
    if (isMobileTouchPointer(event)) {
      handleTouchPointerMove(event);
      return;
    }

    if (panRef.current) {
      pendingPanPoint.current = {
        clientX: event.clientX,
        clientY: event.clientY,
      };

      if (panMoveFrame.current !== undefined) {
        return;
      }

      panMoveFrame.current = requestAnimationFrame(() => {
        panMoveFrame.current = undefined;
        const pending = pendingPanPoint.current;
        pendingPanPoint.current = undefined;

        if (pending) {
          applyMapPanMove(pending.clientX, pending.clientY);
        }
      });
      return;
    }

    if (!dragRef.current) {
      return;
    }

    pendingDragPoint.current = {
      clientX: event.clientX,
      clientY: event.clientY,
    };

    if (dragMoveFrame.current !== undefined) {
      return;
    }

    dragMoveFrame.current = requestAnimationFrame(() => {
      dragMoveFrame.current = undefined;
      const pending = pendingDragPoint.current;
      pendingDragPoint.current = undefined;

      if (pending) {
        applyDragMove(pending.clientX, pending.clientY);
      }
    });
  };

  const handlePointerUp = (
    event: PointerEvent<SVGSVGElement>
  ) => {
    if (isMobileTouchPointer(event)) {
      finishTouchPointer(event, false);
      return;
    }

    const pan = panRef.current;

    if (pan) {
      flushMapPanMove();
      suppressClickRef.current = pan.moved;
      graphStageRef.current?.classList.remove('map-panning');
      panRef.current = undefined;
      pendingPanPoint.current = undefined;
      return;
    }

    const drag = dragRef.current;

    if (!drag) {
      return;
    }

    flushDragMove();

    if (
      drag.moved &&
      drag.position &&
      (drag.position.x !== drag.initialPosition.x ||
        drag.position.y !== drag.initialPosition.y)
    ) {
      commitNodePosition(drag.id, drag.position);
    }

    suppressClickRef.current = drag.moved;
    nodeRefs.current.get(drag.id)?.classList.remove('dragging');
    dragRef.current = undefined;
    dragSpatialHashRef.current = undefined;
    pendingDragPoint.current = undefined;
  };

  const handlePointerCancel = (
    event: PointerEvent<SVGSVGElement>
  ) => {
    if (isMobileTouchPointer(event)) {
      finishTouchPointer(event, true);
      return;
    }

    handlePointerUp(event);
  };

  const handleLostPointerCapture = (
    event: PointerEvent<SVGSVGElement>
  ) => {
    if (isMobileTouchPointer(event)) {
      finishTouchPointer(event, true);
    }
  };

  const handleNodeClick = (
    event: MouseEvent<SVGGElement>,
    id: string
  ) => {
    event.stopPropagation();

    if (zoomMode) {
      return;
    }

    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }

    if (
      !isNodeInteractiveInFocus(
        id,
        selectedId,
        relationIndex.neighborsByNode
      )
    ) {
      return;
    }

    if (!intro) {
      onSelect(id);
    }
  };

  const pointerDownHandlerRef = useRef(handlePointerDown);
  pointerDownHandlerRef.current = handlePointerDown;

  const hoverHandlerRef = useRef(setHoveredNode);
  hoverHandlerRef.current = setHoveredNode;

  const clickHandlerRef = useRef(handleNodeClick);
  clickHandlerRef.current = handleNodeClick;

  const selectHandlerRef = useRef(onSelect);
  selectHandlerRef.current = onSelect;

  const handleNodePointerDown = useCallback(
    (event: PointerEvent<SVGGElement>, id: string) =>
      pointerDownHandlerRef.current(event, id),
    []
  );

  const handleNodeHover = useCallback(
    (id?: string) => hoverHandlerRef.current(id),
    []
  );

  const handleNodeClickStable = useCallback(
    (event: MouseEvent<SVGGElement>, id: string) =>
      clickHandlerRef.current(event, id),
    []
  );

  const handleNodeSelect = useCallback(
    (id: string) => {
      if (
        introRef.current ||
        !isNodeInteractiveInFocus(
          id,
          selectedIdRef.current,
          relationIndexRef.current.neighborsByNode
        )
      ) {
        return;
      }

      selectHandlerRef.current(id);
    },
    []
  );

  /*
   * Vecinos del nodo seleccionado.
   */
  const related = selectedId
    ? relationIndex.neighborsByNode.get(selectedId) ??
      EMPTY_NEIGHBORS
    : EMPTY_NEIGHBORS;

  useLayoutEffect(() => {
    nodeRefs.current.forEach((node, id) => {
      const selected = !intro && id === selectedId;
      const neighbor = !intro && related.has(id);
      const dim = !intro && !!selectedId && !selected && !neighbor;
      const label = nodeLabelRefs.current.get(id);

      node.classList.toggle('selected', selected);
      node.classList.toggle('neighbor', neighbor);
      node.classList.toggle('dim', dim);
      label?.classList.toggle('selected', selected);
      label?.classList.toggle('neighbor', neighbor);
      label?.classList.toggle('dim', dim);

      const core = node.querySelector<SVGCircleElement>('.node-core');
      if (!core) {
        return;
      }

      const radius = nodeSizes(
        relationIndex.connectionCounts.get(id) ?? 0
      ).core;
      const nextRadius = getVisualNodeRadius(
        radius,
        selected,
        neighbor,
        intro
      );

      if (core.getAttribute('r') !== `${nextRadius}`) {
        core.setAttribute('r', `${nextRadius}`);
      }
      label?.setAttribute('data-node-radius', `${nextRadius}`);
      const interactive =
        !intro &&
        isNodeInteractiveInFocus(
          id,
          selectedId,
          relationIndex.neighborsByNode
        );
      const nextTabIndex = intro || !interactive ? '-1' : '0';

      if (node.getAttribute('tabindex') !== nextTabIndex) {
        node.setAttribute('tabindex', nextTabIndex);
      }
    });

    edgeRefs.current.forEach((line, id) => {
      const relationship = relationshipsById.get(id);
      const group = line.parentElement;

      if (!relationship || !group) {
        return;
      }

      const active =
        !intro &&
        !!selectedId &&
        (relationship.sourceId === selectedId ||
          relationship.targetId === selectedId);
      const muted = !intro && !!selectedId && !active;

      group.classList.toggle('active', active);
      group.classList.toggle('muted', muted);
    });
  }, [
    intro,
    related,
    relationIndex,
    relationshipsById,
    selectedId,
  ]);

  const handleGraphClick = (
    event: MouseEvent<SVGSVGElement>
  ) => {
    if (zoomMode) {
      handleZoomClick(event);
      return;
    }

    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }

    if (!selectedId) {
      return;
    }

    const target = event.target;

    if (
      target instanceof Element &&
      (target.closest('.node') || target.closest('.edge'))
    ) {
      return;
    }

    const point = screenToGraphPoint(
      event.clientX,
      event.clientY
    );
    const visibleRelationships =
      relationIndex.relationshipsByNode.get(selectedId) ?? [];
    const relationTolerance = Math.max(
      8,
      14 / Math.max(viewBoxRef.current.scale, 0.01)
    );
    const clickedVisibleRelationship =
      point &&
      visibleRelationships.some((rel) => {
        const a = pos.get(rel.sourceId);
        const b = pos.get(rel.targetId);

        return (
          !!a &&
          !!b &&
          distanceToSegment(point, a, b) <= relationTolerance
        );
      });

    if (!clickedVisibleRelationship) {
      onClear();
    }
  };

  /*
   * Grado de cada nodo: contamos nodos vecinos únicos, no relaciones
   * repetidas entre el mismo par.
   */
  const { connectionCounts } = relationIndex;

  const introProgressClass =
    intro
      ? 'intro-running'
      : 'intro-geometry-ready';

  /*
   * ============================================================
   * RENDER
   * ============================================================
   */
  return (
    <section
      ref={graphWrapRef}
      className={`graph-wrap ${introProgressClass} ${
        selectedId && !intro ? 'focus-mode' : ''
      } ${panReady ? 'pan-ready' : ''}`}
    >
      <div
        ref={graphStageRef}
        className={`graph-stage ${zoomMode ? 'zoom-mode' : ''} ${
          zoomMode && zoomDirection === 'out'
            ? 'zoom-out-mode'
            : ''
        }`}
      >

        <header ref={graphHeaderRef} className="graph-header">
          {/* TÍTULO */}

          <div className="graph-title">
            <div className="graph-title-lockup">
              <h1 aria-label="UNIVERSO DE VÍNCULOS">
                <span className="graph-title-first-line">
                  <span>UNIVERSO</span>
                  <span className="graph-title-credit">x muyloren</span>
                </span>
                <span>DE VÍNCULOS</span>
              </h1>
            </div>

          </div>

          <button
            className="info-tool"
            type="button"
            aria-label="Mostrar información"
            title="Mostrar información"
            onClick={() => setInfoOpen(true)}
          >
            <img
              className="info-tool-logo"
              src="/logo-contactos.png"
              alt=""
              aria-hidden="true"
            />
          </button>

          <div className="zoom-controls">
            {!isMobileTouchLayout && (
              <button
                className={`zoom-tool zoom-primary ${zoomMode ? 'active' : ''}`}
                type="button"
                aria-label={zoomMode ? 'Volver al cursor normal' : 'Activar lupa'}
                aria-pressed={zoomMode}
                title={zoomMode ? 'Volver al cursor normal' : 'Activar lupa'}
                onClick={() => {
                  const nextValue = !zoomMode;
                  setZoomMode(nextValue);
                  setPanReady(
                    !nextValue &&
                    viewBoxRef.current.scale > MIN_ZOOM
                  );
                  setZoomDirection('in');
                }}
              >
                {zoomMode ? (
                  <svg
                    className="cursor-symbol"
                    viewBox="0 0 32 36"
                    aria-hidden="true"
                    focusable="false"
                  >
                    <path
                      d="M5 2 29 14 18 16 25 29 20 32 13 18 7 25Z"
                      fill="currentColor"
                    />
                  </svg>
                ) : (
                  <Search size={32} strokeWidth={2} aria-hidden="true" />
                )}
              </button>
            )}

            {!isMobileTouchLayout && zoomMode && (
              <button
                className="zoom-tool zoom-direction"
                type="button"
                aria-label={
                  zoomDirection === 'in'
                    ? 'Activar modo alejar'
                    : 'Activar modo acercar'
                }
                title={
                  zoomDirection === 'in'
                    ? 'Cambiar a modo alejar'
                    : 'Cambiar a modo acercar'
                }
                onClick={() =>
                  setZoomDirection((value) =>
                    value === 'in' ? 'out' : 'in'
                  )
                }
              >
                {zoomDirection === 'in' ? (
                  <ZoomOut size={32} strokeWidth={2} />
                ) : (
                  <ZoomIn size={32} strokeWidth={2} />
                )}
              </button>
            )}
          </div>
        </header>

        {/* SVG */}

        <div
          ref={graphCanvasViewportRef}
          className="graph-canvas-viewport"
        >
          <div
            ref={graphCanvasLayerRef}
            className="graph-canvas-layer"
          >
            {USE_CANVAS_EDGES && (
              <canvas
                ref={edgeCanvasRef}
                className="graph-edge-canvas"
                aria-hidden="true"
              />
            )}

            <svg
              ref={svgRef}
              className="graph"
              viewBox={`${viewBoxRef.current.x} ${viewBoxRef.current.y} ${viewBoxRef.current.width} ${viewBoxRef.current.height}`}
              role="img"
              aria-label="Mapa interactivo de relaciones"
              preserveAspectRatio="xMidYMid meet"
              onPointerDown={beginMapPan}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerCancel}
              onLostPointerCapture={handleLostPointerCapture}
              onWheel={handleWheel}
              onClick={handleGraphClick}
            >
          {/* RELACIONES */}

          {!USE_CANVAS_EDGES && (
            <g
              ref={networkLinesRef}
              className="network-lines"
            >
              {dedupeRelationships(relationships).map((rel) => {
                const a = pos.get(rel.sourceId);
                const b = pos.get(rel.targetId);

                if (!a || !b) {
                  return null;
                }

                const active =
                  !intro &&
                  !!selectedId &&
                  (rel.sourceId === selectedId ||
                    rel.targetId === selectedId);
                const muted =
                  !intro && !!selectedId && !active;

                return (
                  <GraphEdge
                    key={rel.id}
                    rel={rel}
                    a={a}
                    b={b}
                    active={active}
                    muted={muted}
                    edgeRef={getEdgeRef(rel.id)}
                  />
                );
              })}
            </g>
          )}

          {/* NODOS */}

          <g className="network-nodes">
            {records.map((record) => {
              const point = pos.get(record.id)!;
              const connectionCount =
                connectionCounts.get(record.id) ?? 0;
              const sizes = nodeSizes(connectionCount);
              const selected =
                !intro && record.id === selectedId;
              const neighbor =
                !intro && related.has(record.id);
              const dim =
                !intro &&
                !!selectedId &&
                !selected &&
                !neighbor;
              const interactive =
                !intro &&
                isNodeInteractiveInFocus(
                  record.id,
                  selectedId,
                  relationIndex.neighborsByNode
                );

              return (
                <GraphNode
                  key={record.id}
                  record={record}
                  point={point}
                  connectionCount={connectionCount}
                  coreRadius={sizes.core}
                  selected={selected}
                  neighbor={neighbor}
                  dim={dim}
                  interactive={interactive}
                  intro={intro}
                  nodeRef={getNodeRef(record.id)}
                  onPointerDown={handleNodePointerDown}
                  onHover={handleNodeHover}
                  onClick={handleNodeClickStable}
                  onSelect={handleNodeSelect}
                />
              );
            })}
          </g>

          <g
            className="network-node-labels"
            pointerEvents="none"
          >
            {records.map((record) => {
              const point = pos.get(record.id)!;
              const connectionCount =
                connectionCounts.get(record.id) ?? 0;
              const sizes = nodeSizes(connectionCount);
              const selected =
                !intro && record.id === selectedId;
              const neighbor =
                !intro && related.has(record.id);
              const dim =
                !intro &&
                !!selectedId &&
                !selected &&
                !neighbor;

              return (
                <GraphNodeLabel
                  key={record.id}
                  record={record}
                  point={point}
                  coreRadius={sizes.core}
                  selected={selected}
                  neighbor={neighbor}
                  dim={dim}
                  intro={intro}
                  desktopPosition={!isMobileTouchLayout}
                  labelRef={getNodeLabelRef(record.id)}
                />
              );
            })}
          </g>
            </svg>
          </div>
        </div>

        {/* LEYENDA */}

        <div className="legend">
          <span>
            <i className="dot person" />
            PERSONA
          </span>

          <span>
            <i className="dot company" />
            ECOSISTEMA
          </span>

          <span>
            <i className="dot institution" />
            ENTIDAD
          </span>
        </div>

        {infoOpen && (
          <InfoModal onClose={() => setInfoOpen(false)} />
        )}
      </div>
    </section>
  );
}

export default memo(NetworkGraph);
