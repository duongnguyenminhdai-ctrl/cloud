import { buildStreamUrl } from '../api/client';

const BROADCAST_CHANNEL_NAME = 'foodfast_realtime_sync';
const STORAGE_PULSE_KEY = 'foodfast_realtime_pulse';

let sharedChannel = null;
function getBroadcastChannel() {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return null;
  if (!sharedChannel) {
    try {
      sharedChannel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
    } catch {
      return null;
    }
  }
  return sharedChannel;
}

/**
 * Phát tín hiệu đồng bộ tức thì tới tất cả các tab trình duyệt cùng domain
 */
export function publishRealtimeSignal(channel, payload = {}) {
  const message = {
    channel,
    payload,
    ts: Date.now(),
    nonce: Math.random().toString(36).slice(2, 8)
  };

  try {
    const bc = getBroadcastChannel();
    if (bc) {
      bc.postMessage(message);
    }
  } catch {}

  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_PULSE_KEY, JSON.stringify(message));
    }
  } catch {}
}

/**
 * Phát âm thanh thông báo nhẹ nhàng (dùng Web Audio API, không cần file audio ngoài)
 */
export function playNotificationChime() {
  if (typeof window === 'undefined') return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, now);
    osc.frequency.setValueAtTime(1174.66, now + 0.09);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.08, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.35);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.36);

    setTimeout(() => {
      try {
        ctx.close();
      } catch {}
    }, 500);
  } catch {}
}

/**
 * Đăng ký kết hợp đa tầng Realtime:
 *  1. Server-Sent Events (SSE EventSource) với auto-reconnect backoff
 *  2. Cross-tab BroadcastChannel + localStorage pulse (< 5ms)
 *  3. Window Focus & Document VisibilityChange refresh
 *  4. Smart Silent Polling fallback (tự động bỏ qua khi tab ẩn)
 */
export function subscribeRealtimeStream({
  service = 'restaurant',
  path = '',
  params = {},
  events = [],
  onEvent,
  onPoll,
  onAuthError,
  fallbackIntervalMs = 5000,
  broadcastChannels = [],
  enabled = true
} = {}) {
  if (typeof window === 'undefined' || !enabled) {
    return () => {};
  }

  let closed = false;
  let pollingInFlight = false;
  let abortController = null;
  let reconnectTimer = null;
  let reconnectAttempt = 0;

  const triggerSafePoll = async (reason = 'poll') => {
    if (closed || !onPoll || pollingInFlight) return;
    pollingInFlight = true;
    try {
      await onPoll(reason);
    } catch {
      // Giữ trạng thái hiện tại ở UI khi mạng chập chờn
    } finally {
      pollingInFlight = false;
    }
  };

  // Tầng 1: Authenticated SSE qua fetch stream (tránh lộ JWT trên URL query string)
  const connectSSE = async () => {
    if (closed || !path || typeof fetch === 'undefined') return;
    if (abortController) {
      try {
        abortController.abort();
      } catch {}
    }
    abortController = typeof AbortController !== 'undefined' ? new AbortController() : null;

    const scheduleReconnect = () => {
      if (closed) return;
      reconnectAttempt = Math.min(reconnectAttempt + 1, 5);
      const delayMs = Math.min(30000, 2000 * Math.pow(1.6, reconnectAttempt));
      reconnectTimer = setTimeout(connectSSE, delayMs);
    };

    try {
      const streamUrl = buildStreamUrl(service, path, params);
      const token = typeof localStorage !== 'undefined' ? localStorage.getItem('token') : null;
      const headers = { Accept: 'text/event-stream' };
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }

      const response = await fetch(streamUrl, {
        method: 'GET',
        headers,
        signal: abortController ? abortController.signal : undefined
      });

      if (response.status === 401 || response.status === 403) {
        let errData = {};
        try {
          errData = await response.json();
        } catch {}
        if (typeof onAuthError === 'function') {
          onAuthError({
            status: response.status,
            code: errData?.code || (response.status === 401 ? 'SESSION_REVOKED' : undefined),
            message: errData?.message,
          });
        }
        const isRevokedCode = Boolean(
          errData?.code &&
            ['ACCOUNT_DELETED', 'ACCOUNT_LOCKED', 'ACCOUNT_NOT_FOUND', 'SESSION_REVOKED'].includes(
              errData.code
            )
        );
        if (response.status === 401 || isRevokedCode) {
          closed = true;
          return;
        }
      }

      if (!response.ok || !response.body) {
        scheduleReconnect();
        return;
      }

      reconnectAttempt = 0;
      const reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      const dispatchFrame = (rawFrame) => {
        const lines = rawFrame.split('\n');
        let eventName = 'message';
        const dataLines = [];

        for (const line of lines) {
          if (!line || line.startsWith(':')) continue;
          if (line.startsWith('event:')) {
            eventName = line.slice(6).trim() || 'message';
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trimStart());
          }
        }

        if (dataLines.length === 0) return;
        if (events.length > 0 && eventName !== 'message' && !events.includes(eventName)) {
          return;
        }

        let parsed = {};
        try {
          parsed = JSON.parse(dataLines.join('\n'));
        } catch {}

        if (typeof onEvent === 'function') {
          onEvent(eventName, parsed);
        }
        triggerSafePoll(`sse:${eventName}`);
      };

      while (!closed) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
        let boundaryIdx = buffer.indexOf('\n\n');
        while (boundaryIdx !== -1) {
          const frame = buffer.slice(0, boundaryIdx);
          buffer = buffer.slice(boundaryIdx + 2);
          dispatchFrame(frame);
          boundaryIdx = buffer.indexOf('\n\n');
        }
      }

      scheduleReconnect();
    } catch {
      if (!closed) {
        scheduleReconnect();
      }
    }
  };

  connectSSE();

  // Tầng 2: BroadcastChannel + storage event (đồng bộ tức thì giữa các tab)
  const targetSet = new Set(Array.isArray(broadcastChannels) ? broadcastChannels : []);
  const handleCrossTabMessage = (msg) => {
    if (closed || !msg || !msg.channel) return;
    if (targetSet.size === 0 || targetSet.has(msg.channel)) {
      if (typeof onEvent === 'function') {
        onEvent(`broadcast:${msg.channel}`, msg.payload || {});
      }
      triggerSafePoll(`broadcast:${msg.channel}`);
    }
  };

  const bc = getBroadcastChannel();
  const bcHandler = (e) => handleCrossTabMessage(e?.data);
  if (bc) {
    bc.addEventListener('message', bcHandler);
  }

  const storageHandler = (e) => {
    if (e.key === STORAGE_PULSE_KEY && e.newValue) {
      try {
        handleCrossTabMessage(JSON.parse(e.newValue));
      } catch {}
    }
  };
  window.addEventListener('storage', storageHandler);

  // Tầng 3: Làm mới ngay lập tức khi quay lại tab / focus cửa sổ
  const handleVisibility = () => {
    if (!document.hidden) {
      triggerSafePoll('visibility');
    }
  };
  const handleFocus = () => triggerSafePoll('focus');
  document.addEventListener('visibilitychange', handleVisibility);
  window.addEventListener('focus', handleFocus);

  // Tầng 4: Smart Silent Polling Fallback
  let pollTimer = null;
  if (fallbackIntervalMs > 0 && typeof onPoll === 'function') {
    pollTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      triggerSafePoll('interval');
    }, fallbackIntervalMs);
  }

  return () => {
    closed = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    if (pollTimer) clearInterval(pollTimer);
    if (abortController) {
      try {
        abortController.abort();
      } catch {}
      abortController = null;
    }
    if (bc) {
      bc.removeEventListener('message', bcHandler);
    }
    window.removeEventListener('storage', storageHandler);
    document.removeEventListener('visibilitychange', handleVisibility);
    window.removeEventListener('focus', handleFocus);
  };
}

