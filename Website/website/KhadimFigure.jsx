import React, { useEffect, useLayoutEffect, useRef } from 'react';
// Khadim as a person (#315). The pictures are sheets of frames, ten to a row, cut from the owner's
// videos. They load after the page has finished loading.
export const SHEETS = {
  stand: '/images/khadim/khadim-stand.webp',
  walk: { src: '/images/khadim/khadim-walk.webp', count: 25, rate: 24 },
  // The wave, then four frames of a blink, then standing still.
  act: { src: '/images/khadim/khadim-wave.webp', count: 47, rate: 12, wave: 42, blink: 46 }
};
const COLUMNS = 10,
  HALF_CYCLE = SHEETS.walk.count / SHEETS.walk.rate / 2,
  // Ground covered each second, as a share of his height, so that his feet do not slide.
  PACE = 0.55,
  LONGEST_WALK = 5,
  LONGEST_WAIT = 2500,
  SLOWEST_LOAD = 8000,
  BLINK_EVERY = 8000;
/** Where a frame sits in its sheet. */
export function framePosition(index, count) {
  const rows = Math.ceil(count / COLUMNS),
    column = index % COLUMNS,
    row = Math.floor(index / COLUMNS);
  return `${(column / (COLUMNS - 1)) * 100}% ${rows > 1 ? (row / (rows - 1)) * 100 : 0}%`;
}
/** A walk that covers the distance and ends with his legs together, or null if it is too far. */
export function walkPlan(distance, height) {
  const speed = PACE * height,
    seconds = Math.max(2, Math.ceil(distance / speed / HALF_CYCLE)) * HALF_CYCLE;
  return seconds > LONGEST_WALK ? null : { seconds, from: seconds * speed };
}
// The page comes first, but one slow picture on it must not keep him away.
const pageLoaded = () =>
  document.readyState === 'complete'
    ? Promise.resolve()
    : new Promise((done) => {
        window.addEventListener('load', done, { once: true });
        setTimeout(done, LONGEST_WAIT);
      });
const picture = (src) => {
  const image = new Image();
  image.src = src;
  return image.decode();
};
export default function KhadimFigure({ enter, still, resting, moving, onArrive, onFail }) {
  const root = useRef(null),
    walk = useRef(null),
    act = useRef(null),
    stop = useRef(() => {}),
    busy = useRef(resting);
  busy.current = resting;
  useLayoutEffect(() => {
    if (enter) root.current.dataset.show = 'none';
  }, []);
  useEffect(() => {
    const box = root.current,
      show = (name) => (box.dataset.show = name);
    let live = true,
      raf = 0,
      timer = 0,
      arrived = !enter,
      settle = () => {};
    const arrive = () => {
      if (arrived) return;
      arrived = true;
      box.style.transform = '';
      show('stand');
      onArrive(!busy.current);
    };
    // Runs until the time is up, then settles.
    const play = (seconds, draw) =>
      new Promise((done) => {
        let start;
        settle = done;
        const step = (now) => {
          if (!live) return;
          start ??= now;
          const time = (now - start) / 1000;
          if (time >= seconds) return done();
          draw(time);
          raf = requestAnimationFrame(step);
        };
        raf = requestAnimationFrame(step);
      });
    const acting = async (from, to) => {
      const { count, rate } = SHEETS.act;
      const draw = (time) => {
        act.current.style.backgroundPosition = framePosition(
          Math.min(to - 1, from + Math.floor(time * rate)),
          count
        );
      };
      draw(0);
      show('act');
      await play((to - from) / rate, draw);
      show('stand');
    };
    stop.current = () => {
      cancelAnimationFrame(raf);
      arrive();
      show('stand');
      settle();
    };
    (async () => {
      const late = setTimeout(arrive, SLOWEST_LOAD);
      try {
        await pageLoaded();
        await picture(SHEETS.stand);
        if (!live) return;
        if (still) return arrive();
        await Promise.all([picture(SHEETS.walk.src), picture(SHEETS.act.src)]);
        if (!live) return;
        clearTimeout(late);
        if (!arrived && !busy.current) {
          const place = box.getBoundingClientRect(),
            plan = walkPlan(document.documentElement.clientWidth - place.left, place.height);
          if (plan) {
            const draw = (time) => {
              box.style.transform = `translateX(${plan.from * (1 - time / plan.seconds)}px)`;
              walk.current.style.backgroundPosition = framePosition(
                Math.floor(time * SHEETS.walk.rate) % SHEETS.walk.count,
                SHEETS.walk.count
              );
            };
            draw(0);
            show('walk');
            await play(plan.seconds, draw);
          }
          arrive();
          if (live && !busy.current) await acting(0, SHEETS.act.wave);
        }
        arrive();
        const blink = async () => {
          if (!live) return;
          if (!document.hidden && !busy.current) await acting(SHEETS.act.wave, SHEETS.act.blink);
          timer = setTimeout(blink, BLINK_EVERY);
        };
        timer = setTimeout(blink, BLINK_EVERY);
      } catch {
        // Without the moving pictures he stands still; without any picture the round face is used.
        if (!live) return;
        picture(SHEETS.stand).then(arrive, onFail);
      } finally {
        clearTimeout(late);
      }
    })();
    return () => {
      live = false;
      cancelAnimationFrame(raf);
      clearTimeout(timer);
    };
  }, []);
  // Opening the chat or picking him up ends whatever he was doing.
  useEffect(() => {
    if (resting) stop.current();
  }, [resting]);
  return (
    <span
      ref={root}
      className={'mwa-khadim-figure' + (moving ? ' is-lifted' : '')}
      data-show="stand"
      aria-hidden="true"
    >
      <img className="is-stand" src={SHEETS.stand} alt="" draggable="false" onError={onFail} />
      {!still && (
        <>
          <span ref={walk} className="is-walk" />
          <span ref={act} className="is-act" />
        </>
      )}
    </span>
  );
}
