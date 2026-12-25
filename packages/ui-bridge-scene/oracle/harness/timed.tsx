/** A one-box world on a clock the time control drives (SB-C9, SB-C10). */
import { useFrame } from '@react-three/fiber';
import { enableDevControls } from '@qontinui/ui-bridge';
import type { Mesh } from 'three';
import { SceneBridge, useSceneEntity } from '../../src/index';
import { enableSceneTimeControl, type SceneTimeClock } from '../../src/dev/index';
import { mountScene, type Mounted } from './real-bridge';

const SCENE = 'timed';

/** Ticks once a rendered frame until it is frozen; `ticks` may be set from outside. */
export class TickClock implements SceneTimeClock {
  ticks = 0;
  private frozen = false;
  tick = (): number => this.ticks;
  sunPosition = (): [number, number, number] => [this.ticks, 50, 0];
  freeze = (): void => void (this.frozen = true);
  resume = (): void => void (this.frozen = false);
  step = (): void => void this.ticks++;
  setTime = (t: number): void => void (this.ticks = t);
  onFrame = (): void => {
    if (!this.frozen) this.ticks++;
  };
}

function Box() {
  const ref = useSceneEntity<Mesh>({ id: 'box', kind: 'box', label: 'Box' });
  return (
    <mesh ref={ref}>
      <boxGeometry args={[1, 1, 1]} />
      <meshBasicMaterial />
    </mesh>
  );
}

function Ticker({ clock }: { clock: TickClock }) {
  useFrame(() => clock.onFrame());
  return null;
}

export interface TimedScene extends Mounted {
  clock: TickClock;
  close(): Promise<void>;
}

export async function openTimed(): Promise<TimedScene> {
  enableDevControls('explicit');
  const clock = new TickClock();
  const control = enableSceneTimeControl(SCENE, clock);
  if (!control.enabled) throw new Error(`the time control is off: ${control.reason}`);
  const mounted = await mountScene(
    SCENE,
    { width: 800, height: 600, dpr: 1, left: 0, top: 0 },
    (registry) => (
      <SceneBridge id={SCENE} registry={registry} world={clock}>
        <Ticker clock={clock} />
        <Box />
      </SceneBridge>
    )
  );
  return {
    ...mounted,
    clock,
    async close() {
      control.dispose();
      await mounted.unmount();
    },
  };
}
