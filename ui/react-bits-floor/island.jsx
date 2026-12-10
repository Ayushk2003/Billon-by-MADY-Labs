import { createRoot } from 'react-dom/client';
import TiltedCard, { TiltedCardLayer } from './TiltedCard.jsx';
import './floor.css';

const tables = [
  { label: 'T1', state: 'seated' },
  { label: 'T2', state: 'available' },
  { label: 'T3', state: 'available' },
  { label: 'T4', state: 'ready' },
  { label: 'T5', state: 'available' },
  { label: 'T6', state: 'seated' },
  { label: 'T7', state: 'available' },
  { label: 'T8', state: 'available' },
];

function FloorPlan() {
  return (
    <TiltedCard
      className="billon-floor-card"
      containerHeight="100%"
      imageHeight="100%"
      imageWidth="100%"
      rotateAmplitude={7}
      scaleOnHover={1}
      radius={20}
      glare={0.28}
      shadow={0.25}
      gyroscope={false}
      intro={false}
      showTooltip={false}
    >
      <div className="billon-floor-face" role="img" aria-label="Sample floor plan with eight tables. T1 and T6 are seated, and T4 has an order ready.">
        <div className="billon-floor-top">
          <span>Billon floor plan</span>
          <span>Illustrative view</span>
        </div>
        <div className="billon-floor-layout">
          <div className="billon-floor-pass">Kitchen pass</div>
          <div className="billon-floor-seats">
            {tables.map(({ label, state }) => (
              <div className={`billon-floor-seat billon-floor-seat--${state}`} key={label}><span>{label}</span><span aria-hidden="true">{state}</span></div>
            ))}
          </div>
        </div>
        <div className="billon-floor-key">
          <span>Available</span><span>Seated</span><span>Ready</span>
        </div>
      </div>
      <TiltedCardLayer depth={13} className="billon-floor-depth" />
    </TiltedCard>
  );
}

export function mountReactBitsFloor(element) {
  if (!element) return;
  const preference = matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)');
  const enable = () => {
    const fallback = [...element.childNodes];
    const mount = document.createElement('div');
    mount.className = 'billon-floor-mount';
    element.replaceChildren(mount);
    const root = createRoot(mount);
    root.render(<FloorPlan />);
    return () => {
      root.unmount();
      element.replaceChildren(...fallback);
    };
  };

  let reset;
  const sync = () => {
    if (preference.matches && !reset) reset = enable();
    if (!preference.matches && reset) {
      reset();
      reset = undefined;
    }
  };
  sync();
  preference.addEventListener('change', sync);
  return () => {
    preference.removeEventListener('change', sync);
    reset?.();
  };
}
