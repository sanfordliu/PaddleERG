import { useEffect, useRef, useState } from 'react';
import { PanResponder, Platform, type GestureResponderEvent } from 'react-native';

type RowHost = {
  getBoundingClientRect?: () => DOMRect;
  measureInWindow?: (callback: (x: number, y: number, width: number, height: number) => void) => void;
};

type RowRect = { top: number; bottom: number };

/**
 * Drag-to-reorder for a short list. Web uses pointer events, matching Settings.
 * Native uses a pan responder on the drag handle.
 */
export function useReorderDrag(ids: string[], onReorder: (fromKey: string, toKey: string) => void) {
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const [panHandlers, setPanHandlers] = useState<
    ReturnType<typeof PanResponder.create>['panHandlers'] | null
  >(null);

  const idsRef = useRef(ids);
  const onReorderRef = useRef(onReorder);
  const dragIdRef = useRef<string | null>(null);
  const pendingIdRef = useRef<string | null>(null);
  const rowRefs = useRef<Record<string, RowHost | null>>({});
  const rowRects = useRef<Record<string, RowRect>>({});
  const apiRef = useRef({
    measureRows: () => {},
    moveToY: (_clientY: number) => {},
    clearDrag: () => {},
    startDrag: (_id: string) => {},
  });

  useEffect(() => {
    idsRef.current = ids;
  }, [ids]);

  useEffect(() => {
    onReorderRef.current = onReorder;
  }, [onReorder]);

  useEffect(() => {
    apiRef.current.measureRows = () => {
      for (const id of idsRef.current) {
        const node = rowRefs.current[id];
        const rect = node?.getBoundingClientRect?.();
        if (rect) {
          rowRects.current[id] = { top: rect.top, bottom: rect.bottom };
          continue;
        }
        node?.measureInWindow?.((_x, y, _width, height) => {
          rowRects.current[id] = { top: y, bottom: y + height };
        });
      }
    };

    apiRef.current.moveToY = (clientY: number) => {
      const from = dragIdRef.current;
      if (!from) return;
      let target: string | null = null;
      for (const id of idsRef.current) {
        const live = rowRefs.current[id]?.getBoundingClientRect?.();
        const rect = live ? { top: live.top, bottom: live.bottom } : rowRects.current[id];
        if (rect && clientY >= rect.top && clientY <= rect.bottom) {
          target = id;
          break;
        }
      }
      if (!target || target === from) {
        setOverId(null);
        return;
      }
      setOverId(target);
      onReorderRef.current(from, target);
      apiRef.current.measureRows();
    };

    apiRef.current.clearDrag = () => {
      dragIdRef.current = null;
      pendingIdRef.current = null;
      setDragId(null);
      setOverId(null);
    };

    apiRef.current.startDrag = (id: string) => {
      apiRef.current.measureRows();
      dragIdRef.current = id;
      pendingIdRef.current = id;
      setDragId(id);
      setOverId(null);
    };
  });

  useEffect(() => {
    if (Platform.OS === 'web') return;
    const pan = PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (e: GestureResponderEvent) => {
        const id = pendingIdRef.current;
        if (!id) return;
        apiRef.current.startDrag(id);
        apiRef.current.moveToY(e.nativeEvent.pageY);
      },
      onPanResponderMove: (e: GestureResponderEvent) => {
        apiRef.current.moveToY(e.nativeEvent.pageY);
      },
      onPanResponderRelease: () => apiRef.current.clearDrag(),
      onPanResponderTerminate: () => apiRef.current.clearDrag(),
    });
    setPanHandlers(pan.panHandlers);
  }, []);

  useEffect(() => {
    if (!dragId || Platform.OS !== 'web') return;

    const onMove = (e: PointerEvent) => {
      if (!dragIdRef.current) return;
      e.preventDefault();
      apiRef.current.moveToY(e.clientY);
    };
    const onUp = () => apiRef.current.clearDrag();

    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [dragId]);

  const setRowRef = (id: string) => (node: unknown) => {
    rowRefs.current[id] = (node as RowHost | null) ?? null;
  };

  const handleProps = (id: string) => ({
    onPointerDown: (e: {
      preventDefault?: () => void;
      button?: number;
      nativeEvent: { pointerId?: number };
      currentTarget: unknown;
    }) => {
      if (Platform.OS !== 'web') return;
      if (typeof e.button === 'number' && e.button !== 0) return;
      e.preventDefault?.();
      const target = e.currentTarget as { setPointerCapture?: (pointerId: number) => void };
      if (e.nativeEvent.pointerId != null) target.setPointerCapture?.(e.nativeEvent.pointerId);
      apiRef.current.startDrag(id);
    },
    onTouchStart: () => {
      if (Platform.OS === 'web') return;
      pendingIdRef.current = id;
    },
    ...(Platform.OS === 'web' || panHandlers == null ? null : panHandlers),
  });

  return {
    dragId,
    overId,
    dragging: dragId != null,
    setRowRef,
    handleProps,
  };
}
