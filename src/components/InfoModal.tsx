import { useEffect, useRef, useState } from 'react';
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from 'react';
import Modal from './Modal';

type InfoModalProps = {
  onClose: () => void;
};

type ScrollbarMetrics = {
  visible: boolean;
  thumbSize: number;
  thumbOffset: number;
  scrollTop: number;
  maxScrollTop: number;
};

const INITIAL_SCROLLBAR_METRICS: ScrollbarMetrics = {
  visible: false,
  thumbSize: 100,
  thumbOffset: 0,
  scrollTop: 0,
  maxScrollTop: 0,
};

type ScrollbarGeometry = {
  top: number;
  right: number;
  height: number;
};

function InfoModalScrollbar() {
  const scrollHostRef = useRef<HTMLElement | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const [metrics, setMetrics] = useState(INITIAL_SCROLLBAR_METRICS);
  const [geometry, setGeometry] = useState<ScrollbarGeometry>({
    top: 0,
    right: 0,
    height: 0,
  });

  useEffect(() => {
    const scrollHost = document.querySelector<HTMLElement>(
      '.modal.info-modal'
    );

    if (!scrollHost) {
      return;
    }

    scrollHostRef.current = scrollHost;

    const updateMetrics = () => {
      const modalRect = scrollHost.getBoundingClientRect();
      const verticalInset = Math.max(
        20,
        Math.min(40, window.innerWidth * 0.03)
      );
      const rightInset = Math.max(10, Math.min(24, window.innerWidth * 0.015));

      const nextGeometry = {
        top: modalRect.top + verticalInset,
        right: window.innerWidth - modalRect.right + rightInset,
        height: Math.max(0, modalRect.height - verticalInset * 2),
      };

      setGeometry((current) =>
        Math.abs(current.top - nextGeometry.top) < 0.5 &&
        Math.abs(current.right - nextGeometry.right) < 0.5 &&
        Math.abs(current.height - nextGeometry.height) < 0.5
          ? current
          : nextGeometry
      );

      const viewportHeight = scrollHost.clientHeight;
      const contentHeight = scrollHost.scrollHeight;
      const maxScrollTop = contentHeight - viewportHeight;

      if (maxScrollTop <= 0 || viewportHeight <= 0) {
        setMetrics((current) =>
          current.visible ? INITIAL_SCROLLBAR_METRICS : current
        );
        return;
      }

      const thumbSize = Math.max(
        12,
        Math.min(100, (viewportHeight / contentHeight) * 100)
      );
      const thumbTravel = 100 - thumbSize;
      const thumbOffset = Math.min(
        thumbTravel,
        Math.max(0, (scrollHost.scrollTop / maxScrollTop) * thumbTravel)
      );

      setMetrics((current) => {
        const next = {
          visible: true,
          thumbSize,
          thumbOffset,
          scrollTop: scrollHost.scrollTop,
          maxScrollTop,
        };

        return Math.abs(current.thumbSize - next.thumbSize) < 0.1 &&
          Math.abs(current.thumbOffset - next.thumbOffset) < 0.1 &&
          Math.abs(current.scrollTop - next.scrollTop) < 0.5 &&
          current.visible
          ? current
          : next;
      });
    };

    const handleScroll = () => updateMetrics();
    const resizeObserver = new ResizeObserver(updateMetrics);
    const mutationObserver = new MutationObserver(updateMetrics);

    scrollHost.addEventListener('scroll', handleScroll, { passive: true });
    resizeObserver.observe(scrollHost);
    mutationObserver.observe(scrollHost, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    window.addEventListener('resize', updateMetrics);
    updateMetrics();

    return () => {
      dragCleanupRef.current?.();
      scrollHost.removeEventListener('scroll', handleScroll);
      resizeObserver.disconnect();
      mutationObserver.disconnect();
      window.removeEventListener('resize', updateMetrics);
      scrollHostRef.current = null;
    };
  }, []);

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const scrollHost = scrollHostRef.current;
    const track = event.currentTarget.parentElement;

    if (!scrollHost || !track) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    const startY = event.clientY;
    const startScrollTop = scrollHost.scrollTop;
    const maxScrollTop = scrollHost.scrollHeight - scrollHost.clientHeight;
    const trackHeight = track.clientHeight;
    const thumbHeight = event.currentTarget.offsetHeight;
    const thumbTravel = Math.max(1, trackHeight - thumbHeight);

    const handlePointerMove = (moveEvent: PointerEvent) => {
      const scrollDelta =
        ((moveEvent.clientY - startY) / thumbTravel) * maxScrollTop;
      scrollHost.scrollTop = Math.min(
        maxScrollTop,
        Math.max(0, startScrollTop + scrollDelta)
      );
    };

    const handlePointerUp = () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
      dragCleanupRef.current = null;
    };

    dragCleanupRef.current?.();
    dragCleanupRef.current = handlePointerUp;
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp, { once: true });
    window.addEventListener('pointercancel', handlePointerUp, { once: true });
  };

  const handleThumbKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const scrollHost = scrollHostRef.current;

    if (!scrollHost) {
      return;
    }

    const pageStep = scrollHost.clientHeight * 0.9;
    let nextScrollTop: number | null = null;

    switch (event.key) {
      case 'ArrowDown':
        nextScrollTop = scrollHost.scrollTop + 40;
        break;
      case 'ArrowUp':
        nextScrollTop = scrollHost.scrollTop - 40;
        break;
      case 'PageDown':
        nextScrollTop = scrollHost.scrollTop + pageStep;
        break;
      case 'PageUp':
        nextScrollTop = scrollHost.scrollTop - pageStep;
        break;
      case 'Home':
        nextScrollTop = 0;
        break;
      case 'End':
        nextScrollTop = metrics.maxScrollTop;
        break;
      default:
        return;
    }

    event.preventDefault();
    scrollHost.scrollTop = Math.min(
      metrics.maxScrollTop,
      Math.max(0, nextScrollTop)
    );
  };

  if (!metrics.visible) {
    return null;
  }

  return (
    <div
      className="info-modal-scrollbar"
      style={{
        top: `${geometry.top}px`,
        right: `${geometry.right}px`,
        height: `${geometry.height}px`,
      }}
    >
      <div
        className="info-modal-scrollbar-thumb"
        role="scrollbar"
        tabIndex={0}
        aria-label="Desplazamiento del modal"
        aria-orientation="vertical"
        aria-valuemin={0}
        aria-valuemax={Math.round(metrics.maxScrollTop)}
        aria-valuenow={Math.round(metrics.scrollTop)}
        style={{
          height: `${metrics.thumbSize}%`,
          top: `${metrics.thumbOffset}%`,
        }}
        onPointerDown={handlePointerDown}
        onKeyDown={handleThumbKeyDown}
      />
    </div>
  );
}

export default function InfoModal({ onClose }: InfoModalProps) {
  return (
    <Modal
      title="Crear, alimentar y articular este universo de vínculos* me permite accionar todo lo que quiero hacer HOY."
      onClose={onClose}
      className="info-modal"
    >
      <InfoModalScrollbar />
      <div className="info-modal-content">
        <p className="info-modal-subtitle">
          * personas, entidades y ecosistemas validados.
        </p>
        <p>
          El poder de los vínculos de confianza recrea una trama que permite que las cosas sucedan.
        </p>
        <p>
          Los vínculos maduros se gestionan con respeto y reciprocidad para poder activarlos sin protocolos.
        </p>
        <p>
          No sos valioso por los títulos que tenés en el CV, sos valioso por los vínculos activos que están dispuestos a colaborar.
        </p>
        <p>
          Mi nuevo CV será este universo de vínculos curados para compartir con quien conjugue bien el verbo colaborar para solucionar grandes problemas de los seres humanos.
        </p>
        <p className="info-modal-signature">
          SINERGIA CIRCULAR&nbsp; + &nbsp;SUSTENTAR VALOR&nbsp; + &nbsp;AIRE IBEROAMÉRICA&nbsp; + &nbsp;ACADEMIA&nbsp; + &nbsp;TENIS&nbsp; + &nbsp;MENTORING
        </p>
      </div>
    </Modal>
  );
}
