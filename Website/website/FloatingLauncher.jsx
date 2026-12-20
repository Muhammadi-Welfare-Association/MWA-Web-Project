import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Minus, ArrowUp } from 'lucide-react';
import KhadimFigure from './KhadimFigure.jsx';
const key = 'mwa-khadim-launcher-v1',
  visitKey = 'mwa-khadim-arrived',
  GREETING_TIME = 9000;
const clamp = (value) => Math.min(1, Math.max(0, value));
export function readLauncherPreference() {
  try {
    const value = JSON.parse(localStorage.getItem(key));
    return {
      collapsed: value?.collapsed === true,
      x: Number.isFinite(value?.x) ? clamp(value.x) : 1,
      y: Number.isFinite(value?.y) ? clamp(value.y) : 1
    };
  } catch {
    return { collapsed: false, x: 1, y: 1 };
  }
}
/** He walks in once per visit. Without storage he cannot remember, so he is simply there. */
function firstPageOfVisit() {
  try {
    if (sessionStorage.getItem(visitKey)) return false;
    sessionStorage.setItem(visitKey, '1');
    return true;
  } catch {
    return false;
  }
}
const prefersStill = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
export default function FloatingLauncher({
  buttonRef,
  open,
  onOpen,
  preference,
  onPreference,
  children
}) {
  const root = useRef(null),
    drag = useRef(null),
    suppressClick = useRef(false),
    holdTimer = useRef(null);
  const [bounds, setBounds] = useState(null),
    [dragging, setDragging] = useState(false),
    [failed, setFailed] = useState(false),
    [greeting, setGreeting] = useState(false),
    [arrived, setArrived] = useState(false),
    // Set in the browser, so that the first page can be told from the others.
    [arrival, setArrival] = useState(null);
  const small = preference.collapsed || failed,
    away = !small && !arrived && arrival?.enter !== false;
  useEffect(() => {
    setArrival({ enter: firstPageOfVisit() && !preference.collapsed, still: prefersStill() });
  }, []);
  useEffect(() => {
    if (!greeting) return undefined;
    const timer = setTimeout(() => setGreeting(false), GREETING_TIME);
    return () => clearTimeout(timer);
  }, [greeting]);
  useEffect(() => {
    if (open) setGreeting(false);
  }, [open]);
  useLayoutEffect(() => {
    const measure = () => {
      const box = root.current?.getBoundingClientRect();
      if (box)
        setBounds({
          width: Math.max(0, document.documentElement.clientWidth - box.width - 24),
          height: Math.max(0, innerHeight - box.height - 24)
        });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root.current);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
      clearTimeout(holdTimer.current);
    };
  }, []);
  useLayoutEffect(() => {
    try {
      localStorage.setItem(
        key,
        JSON.stringify({ x: preference.x, y: preference.y, collapsed: preference.collapsed })
      );
    } catch {}
  }, [preference.x, preference.y, preference.collapsed]);
  const place = (x, y) => onPreference((current) => ({ ...current, x: clamp(x), y: clamp(y) }));
  // Keeps the same point of Khadim under the finger.
  const carry = (active, x, y) =>
    place(
      (x - active.grab.x - 12) / Math.max(1, bounds.width),
      (y - active.grab.y - 12) / Math.max(1, bounds.height)
    );
  function down(event) {
    if (event.button !== 0 || !event.isPrimary || !bounds) return;
    clearTimeout(holdTimer.current);
    suppressClick.current = false;
    const box = root.current.getBoundingClientRect();
    const active = {
      id: event.pointerId,
      grab: { x: event.clientX - box.left, y: event.clientY - box.top },
      x: event.clientX,
      y: event.clientY,
      ready: false,
      cancelled: false
    };
    drag.current = active;
    event.currentTarget.setPointerCapture(event.pointerId);
    holdTimer.current = setTimeout(() => {
      if (drag.current !== active || active.cancelled) return;
      active.ready = true;
      suppressClick.current = true;
      setDragging(true);
      setGreeting(false);
    }, 550);
  }
  function move(event) {
    const active = drag.current;
    if (!active || active.id !== event.pointerId) return;
    if (!active.ready) {
      if (Math.hypot(event.clientX - active.x, event.clientY - active.y) > 10) {
        clearTimeout(holdTimer.current);
        active.cancelled = true;
        suppressClick.current = true;
      }
      return;
    }
    carry(active, event.clientX, event.clientY);
  }
  function end(event) {
    if (drag.current?.id !== event.pointerId) return;
    clearTimeout(holdTimer.current);
    drag.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  }
  function keyboard(event) {
    if (!event.altKey || !bounds) return;
    const step = {
      ArrowLeft: [-24, 0],
      ArrowRight: [24, 0],
      ArrowUp: [0, -24],
      ArrowDown: [0, 24]
    }[event.key];
    if (step) {
      event.preventDefault();
      place(
        preference.x + step[0] / (bounds.width || 1),
        preference.y + step[1] / (bounds.height || 1)
      );
    }
  }
  function activate(event) {
    if (suppressClick.current && event.detail !== 0) {
      suppressClick.current = false;
      return;
    }
    onOpen();
  }
  function resize() {
    setGreeting(false);
    // He walks in only once; brought back, he is simply standing there.
    setArrival((current) => ({ ...current, enter: false }));
    onPreference((current) => ({ ...current, collapsed: !current.collapsed }));
  }
  return (
    <div
      ref={root}
      className={
        'mwa-ai-dock' +
        (small ? ' is-collapsed' : '') +
        (away ? ' is-away' : '') +
        (preference.x < 0.5 ? ' is-left' : '') +
        (dragging ? ' is-dragging' : '')
      }
      style={
        bounds
          ? {
              left: 12 + bounds.width * preference.x,
              top: 12 + bounds.height * preference.y,
              right: 'auto',
              bottom: 'auto'
            }
          : undefined
      }
    >
      <button
        ref={buttonRef}
        className="mwa-ai-launcher"
        aria-label="Ask MWA Khadim for help"
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Tap to ask MWA Khadim. Press and hold to move him, or use Alt + arrow keys."
        onContextMenu={(event) => event.preventDefault()}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
        onLostPointerCapture={end}
        onKeyDown={keyboard}
        onClick={activate}
      >
        {small ? (
          <span className="mwa-ai-avatar">
            <img
              data-cms-photo="photo_khadim"
              src="/images/mwa-ai-helper.jpg"
              alt=""
              draggable="false"
            />
          </span>
        ) : (
          <>
            {greeting && (
              <span className="mwa-khadim-greeting" aria-hidden="true">
                How can I help you?
              </span>
            )}
            {arrival && (
              <KhadimFigure
                {...arrival}
                resting={open || dragging}
                moving={dragging}
                onArrive={(free) => {
                  setArrived(true);
                  setGreeting(free);
                }}
                onFail={() => setFailed(true)}
              />
            )}
            <span className="mwa-khadim-tag">{children}</span>
          </>
        )}
      </button>
      {!failed && (
        <button
          type="button"
          className="mwa-khadim-size"
          aria-label={small ? 'Bring Khadim back to full size' : 'Make Khadim smaller'}
          title={small ? 'Bring Khadim back' : 'Make Khadim smaller'}
          onClick={resize}
        >
          <span>{small ? <ArrowUp size={14} /> : <Minus size={14} />}</span>
        </button>
      )}
    </div>
  );
}
