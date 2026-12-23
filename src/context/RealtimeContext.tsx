import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useAuth } from './AuthContext.tsx';

export interface ToastMessage {
  id: string;
  tone: 'info' | 'success' | 'warning' | 'danger';
  title: string;
  detail?: string;
}

export interface TrainingProgress {
  epoch: number;
  totalEpochs: number;
  trainLoss: number;
  valLoss: number;
}

interface RealtimeEvent {
  event: string;
  payload: unknown;
  ts: number;
}

interface RealtimeContextValue {
  connected: boolean;
  streamRunning: boolean;
  setStreamRunning: (running: boolean) => void;
  trainingProgress: TrainingProgress | null;
  lastEvent: RealtimeEvent | null;
  subscribe: (event: string, fn: (payload: unknown) => void) => () => void;
  pushToast: (toast: Omit<ToastMessage, 'id'>) => void;
  toasts: ToastMessage[];
  dismissToast: (id: string) => void;
}

const RealtimeContext = createContext<RealtimeContextValue | null>(null);

export function RealtimeProvider({ children }: { children: React.ReactNode }) {
  const { user, getToken } = useAuth();
  const [connected, setConnected] = useState(false);
  const [streamRunning, setStreamRunning] = useState(false);
  const [trainingProgress, setTrainingProgress] = useState<TrainingProgress | null>(null);
  const [lastEvent, setLastEvent] = useState<RealtimeEvent | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const listenersRef = useRef(new Map<string, Set<(payload: unknown) => void>>());

  const pushToast = useCallback((toast: Omit<ToastMessage, 'id'>) => {
    const id = `t-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-3), { ...toast, id }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const subscribe = useCallback((event: string, fn: (payload: unknown) => void) => {
    const map = listenersRef.current;
    if (!map.has(event)) map.set(event, new Set());
    map.get(event)!.add(fn);
    return () => {
      map.get(event)?.delete(fn);
    };
  }, []);

  useEffect(() => {
    if (!user) {
      setConnected(false);
      return;
    }

    let ws: WebSocket | null = null;
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = async () => {
      if (cancelled) return;
      const token = await getToken();
      if (!token || cancelled) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${window.location.host}/ws?token=${encodeURIComponent(token)}`;
      ws = new WebSocket(url);

      ws.onopen = () => {
        if (!cancelled) setConnected(true);
      };

      ws.onmessage = (msg) => {
        try {
          const parsed = JSON.parse(msg.data) as RealtimeEvent;
          setLastEvent(parsed);

          if (parsed.event === 'connected') {
            const p = parsed.payload as { streamRunning?: boolean };
            if (typeof p.streamRunning === 'boolean') setStreamRunning(p.streamRunning);
          } else if (parsed.event === 'stream:status') {
            const p = parsed.payload as { running?: boolean };
            setStreamRunning(Boolean(p.running));
          } else if (parsed.event === 'training:progress') {
            const p = parsed.payload as TrainingProgress;
            setTrainingProgress(p);
            if (p.epoch >= p.totalEpochs) {
              setTimeout(() => setTrainingProgress(null), 1200);
            }
          } else if (parsed.event === 'drift:detected') {
            const d = parsed.payload as { detector?: string; target?: string; severity?: string };
            pushToast({
              tone: 'warning',
              title: `${d.detector ?? 'Drift'} shift detected`,
              detail: `${d.target ?? 'Monitored stream'} (${d.severity ?? 'Moderate'})`,
            });
          } else if (parsed.event === 'alert:created') {
            const a = parsed.payload as { riskLevel?: string; transactionId?: string; anomalyScore?: number };
            if (a.riskLevel === 'Critical') {
              pushToast({
                tone: 'danger',
                title: `Critical anomaly: ${a.transactionId}`,
                detail: `Score ${Number(a.anomalyScore ?? 0).toFixed(2)}x threshold`,
              });
            }
          }

          const handlers = listenersRef.current.get(parsed.event);
          if (handlers) {
            handlers.forEach((fn) => fn(parsed.payload));
          }
        } catch {
          // Ignore malformed frame
        }
      };

      ws.onclose = () => {
        if (!cancelled) {
          setConnected(false);
          retryTimer = setTimeout(connect, 2500);
        }
      };
    };

    connect();
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
      ws?.close();
    };
  }, [user, getToken, pushToast]);

  return (
    <RealtimeContext.Provider
      value={{
        connected,
        streamRunning,
        setStreamRunning,
        trainingProgress,
        lastEvent,
        subscribe,
        pushToast,
        toasts,
        dismissToast,
      }}
    >
      {children}
    </RealtimeContext.Provider>
  );
}

export function useRealtime() {
  const ctx = useContext(RealtimeContext);
  if (!ctx) throw new Error('useRealtime must be used inside RealtimeProvider');
  return ctx;
}
