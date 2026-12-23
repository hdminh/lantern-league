import * as THREE from 'three';
import { GOAL_H, GOAL_HALF } from '../../../shared/constants.ts';
import { createPitch } from './pitch.ts';
import { createSky } from './sky.ts';
import { createBoards } from './stadium-boards.ts';
import { canvasTexture, glowTexture, noiseCanvas } from './stadium-canvas.ts';
import { createCrowd } from './stadium-crowd.ts';
import { createGoals } from './stadium-goals.ts';
import { createHarbour } from './stadium-harbour.ts';
import { createLanterns } from './stadium-lanterns.ts';
import { lanternRig, standSpecs } from './stadium-layout.ts';
import type { SharedUniforms } from './stadium-layout.ts';
import { Mesher } from './stadium-mesher.ts';
import { buildMasts, buildPoles, buildStand } from './stadium-stands.ts';

/* ------------------------------ Tunables ------------------------------ */

/** Seconds the crowd keeps jumping after a goal, and how fast it settles afterwards. */
const CHEER_HOLD = 3.2;
const CHEER_FADE = 1.3;
/** Seconds to rise to full excitement. */
const CHEER_RISE = 0.22;
/** Brightness range of the grain on walls, paving and timber. */
const GRAIN_MID = 222;
const GRAIN_SPREAD = 22;

/* ---------------------------------------------------------------------- */

export interface Stadium {
  group: THREE.Group;
  update(dt: number, time: number): void;
  /** Push the net of the goal at x = goalSign * HX. A hit inside the frame also makes the crowd jump. */
  ripple(goalSign: 1 | -1, y: number, z: number, power: number): void;
  /** Make the crowd jump without touching a net. power is 0..1. */
  cheer(power: number): void;
  setQuality(q: 'low' | 'high'): void;
  dispose(): void;
}

export function createStadium(scene: THREE.Scene): Stadium {
  const group = new THREE.Group();
  group.name = 'stadium';
  const uniforms: SharedUniforms = { uTime: { value: 0 }, uCheer: { value: 0 } };
  const specs = standSpecs();
  const rig = lanternRig(specs);

  const sky = createSky(scene);
  const pitch = createPitch();
  const goals = createGoals();
  const crowd = createCrowd(specs, uniforms);
  const glow = glowTexture();
  const lanterns = createLanterns(rig.strings, uniforms, glow);

  // All fixed scenery ends up in two meshes: one lit by the scene lights, one that shines by itself.
  const scenery = new Mesher();
  const shining = new Mesher();
  for (const s of specs) buildStand(scenery, shining, s);
  buildPoles(scenery, rig.poles);
  buildMasts(scenery, shining);
  const boards = createBoards(scenery);
  const harbour = createHarbour(scenery, shining, glow);

  const grain = canvasTexture(noiseCanvas(256, 8, GRAIN_MID, GRAIN_SPREAD), { repeat: true });
  const sceneryMesh = new THREE.Mesh(scenery.build(), new THREE.MeshLambertMaterial({ vertexColors: true, map: grain }));
  sceneryMesh.name = 'scenery';
  const shiningMesh = new THREE.Mesh(shining.build(), new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }));
  shiningMesh.name = 'lit windows and lamps';

  group.add(pitch.mesh, ...goals.objects, ...crowd.meshes, ...lanterns.objects, boards.mesh, ...harbour.objects, sceneryMesh, shiningMesh);
  scene.add(group);

  let cheerLeft = 0;
  let cheerPeak = 0;

  function cheer(power: number): void {
    if (!Number.isFinite(power)) return;
    cheerPeak = Math.max(cheerLeft > 0 ? cheerPeak : 0, 0.55 + 0.45 * THREE.MathUtils.clamp(power, 0, 1));
    cheerLeft = CHEER_HOLD;
  }

  function updateCheer(dt: number): void {
    const level = uniforms.uCheer;
    cheerLeft = Math.max(0, cheerLeft - dt);
    if (cheerLeft > 0) level.value += (cheerPeak - level.value) * (1 - Math.exp(-dt / CHEER_RISE));
    else level.value = level.value < 0.004 ? 0 : level.value * Math.exp(-dt / CHEER_FADE);
  }

  function setQuality(q: 'low' | 'high'): void {
    sky.setQuality(q);
    pitch.setQuality(q);
    crowd.setQuality(q);
    lanterns.setQuality(q);
  }
  setQuality('high');

  return {
    group,
    update(dt, time) {
      const step = Math.max(0, dt);
      uniforms.uTime.value = time;
      updateCheer(step);
      goals.update(step);
      harbour.update(time);
      sky.update(time);
    },
    ripple(goalSign, y, z, power) {
      goals.nets[goalSign].hit(y, z, power);
      if (Math.abs(z) <= GOAL_HALF && y <= GOAL_H) cheer(power);
    },
    cheer,
    setQuality,
    dispose() {
      scene.remove(group);
      sky.dispose();
      for (const part of [pitch, goals, crowd, lanterns, boards, harbour]) part.dispose();
      for (const mesh of [sceneryMesh, shiningMesh]) {
        mesh.geometry.dispose();
        mesh.material.dispose();
      }
      grain.dispose();
      glow.dispose();
    },
  };
}
