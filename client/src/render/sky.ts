import * as THREE from 'three';
import { HX, HZ } from '../../../shared/constants.ts';
import type { Quality } from './stadium-layout.ts';

/* ------------------------------ Tunables ------------------------------ */

/** Haze colour. The sky below the horizon uses it too, so far water and land melt into the backdrop. */
export const HAZE = '#466a6e';
/** Fog starts beyond the far corner of the pitch, so play is never hazy. */
export const FOG_NEAR = 170;
export const FOG_FAR = 620;

/** Sky away from the sunset, from the horizon up. */
const SKY = { low: '#4f7678', middle: '#1f4c5a', high: '#0a2430' };
/** The last light over the harbour: a narrow amber band, coral above it, then dusty rose. */
const SUNSET = { amber: '#ffc06a', coral: '#e2764f', rose: '#7d5a66' };
const CLOUD = { dark: '#1b3f4c', lit: '#f0936a' };
const HILLS = { far: '#4b6a70', near: '#2f5058' };
const MOON = '#fbeecb';

/**
 * The key light stands over the end opposite the harbour and has no sideways lean, and the two fills mirror each
 * other. Kits therefore look the same from the normal and the flipped camera.
 */
const KEY = { color: '#fff1d6', intensity: 1.9, position: [-30, 72, 0] as const };
const FILL = { color: '#ffe2bd', intensity: 1.4, position: [6, 26, 66] as const };
const AMBIENT = { sky: '#cfe6ea', ground: '#6f7a5c', intensity: 1.35 };

/** Longer side of the shadow map. The other side follows the shape of the pitch. */
const SHADOW_SIZE: Record<Quality, number> = { high: 3072, low: 1536 };
/** Tallest caster, and the margin around the pitch that still gets shadows. */
const SHADOW_HEIGHT = 3.4;
const SHADOW_MARGIN = 3;

/* ---------------------------------------------------------------------- */

/**
 * Drawn in a shader, not as a picture, so hills and stars stay sharp at any screen size. The sunset looks along +x,
 * out over the harbour. The dome stops just below the horizon, where the plain haze colour takes over, so the match
 * cameras, which look down, never pay for it.
 */
const VERTEX = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = position;
    // Turns with the camera but never moves, and sits on the far plane.
    gl_Position = (projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0)).xyww;
  }`;

const FRAGMENT = /* glsl */ `
  uniform float uTime;
  uniform vec3 uHaze, uLow, uMiddle, uHigh, uAmber, uCoral, uRose, uCloudDark, uCloudLit, uHillFar, uHillNear, uMoon;
  varying vec3 vDir;

  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
  }
  float fbm(vec2 p) {
    float sum = 0.0, amp = 0.5;
    for (int i = 0; i < 4; i++) {
      sum += amp * noise(p);
      p = p * 2.03 + 17.3;
      amp *= 0.5;
    }
    return sum;
  }
  /** Skyline of a range of hills: height above the horizon for a direction round the compass. */
  float ridge(float a, float seed) {
    return 1.2 + sin(a * 3.0 + seed) + 0.55 * sin(a * 7.0 + seed * 2.3) + 0.22 * sin(a * 19.0 + seed) + 0.1 * sin(a * 43.0);
  }

  void main() {
    vec3 dir = normalize(vDir);
    float up = dir.y;
    vec2 flatDir = normalize(dir.xz + vec2(1e-5, 0.0));
    // 1 towards the sunset, 0 away from it.
    float sun = pow(max(0.5 + 0.5 * flatDir.x, 0.0), 2.6);
    float around = atan(flatDir.y, flatDir.x);

    vec3 color = mix(uLow, uMiddle, smoothstep(0.0, 0.3, up));
    color = mix(color, uHigh, smoothstep(0.22, 0.85, up));
    color = mix(color, uRose, 0.75 * sun * smoothstep(0.62, 0.12, up));
    color = mix(color, uCoral, 0.85 * sun * smoothstep(0.3, 0.02, up));
    color = mix(color, uAmber, sun * sun * smoothstep(0.17, 0.0, up));

    // Long streaks of cloud on a flat layer overhead, lit from below near the sunset.
    vec2 layer = dir.xz / (max(up, 0.0) + 0.16);
    layer = vec2(layer.x * 0.85, layer.y * 0.42) + uTime * vec2(0.0022, 0.0008);
    float cloud = smoothstep(0.47, 0.74, fbm(layer * 1.9)) * smoothstep(0.02, 0.12, up) * smoothstep(0.75, 0.3, up);
    color = mix(color, mix(uCloudDark, uCloudLit, sun * smoothstep(0.5, 0.05, up)), cloud * mix(0.5, 0.72, sun));

    // Stars, one in some of the cells of a grid round the compass and up.
    vec2 grid = vec2(around * 26.0, up * 40.0);
    vec2 cell = floor(grid);
    vec2 spot = vec2(hash(cell + 3.1), hash(cell + 7.7)) * 0.7 + 0.15;
    float size = 0.035 + 0.05 * hash(cell + 1.3);
    // Cells narrow towards the zenith, so stretch them back.
    vec2 offset = (fract(grid) - spot) * vec2(sqrt(max(1.0 - up * up, 0.0)) * 1.54, 1.0);
    float twinkle = 0.75 + 0.25 * sin(uTime * (0.6 + hash(cell)) + hash(cell + 5.0) * 6.28);
    float star = smoothstep(size, size * 0.35, length(offset)) * step(0.66, hash(cell + 9.2)) * twinkle;
    color += vec3(0.75, 0.86, 0.84) * star * 0.7 * smoothstep(0.28, 0.6, up + 0.12 - 0.3 * sun) * (1.0 - cloud);

    // A thin moon, lit from the side of the sunset.
    vec3 moonAt = normalize(vec3(0.62, 0.42, -0.66));
    float disc = acos(clamp(dot(dir, moonAt), -1.0, 1.0));
    float bite = acos(clamp(dot(dir, normalize(moonAt + vec3(-0.0125, 0.0095, -0.009))), -1.0, 1.0));
    float edge = max(fwidth(disc), 0.0006);
    float crescent = (1.0 - smoothstep(0.03 - edge, 0.03 + edge, disc)) * smoothstep(0.03 - edge, 0.03 + edge, bite);
    color += uMoon * (0.09 * exp(-disc * 16.0));
    color = mix(color, uMoon, crescent);

    // Hills, with the light of the sky behind them in the haze.
    vec3 veil = mix(uHaze, mix(uCoral, uAmber, 0.3), 0.5 * sun * sun);
    float w = max(fwidth(up), 0.0004);
    float far = 0.022 * max(ridge(around, 0.4), 0.0) + 0.006;
    color = mix(color, mix(uHillFar, veil, 0.45), 1.0 - smoothstep(far - w, far + w, up));
    float near = 0.012 * max(ridge(around, 3.7), 0.0) + 0.002;
    color = mix(color, mix(uHillNear, veil, 0.22), 1.0 - smoothstep(near - w, near + w, up));
    // Melt into the haze that the ground fades to.
    color = mix(uHaze, color, smoothstep(-0.004, 0.012, up));

    // One step of noise hides the bands of an 8 bit screen.
    color += (hash(gl_FragCoord.xy) - 0.5) / 400.0;
    gl_FragColor = vec4(color, 1.0);
    #include <colorspace_fragment>
  }`;

function createDome(): THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> {
  const paint = (hex: string) => ({ value: new THREE.Color(hex) });
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uHaze: paint(HAZE),
      uLow: paint(SKY.low),
      uMiddle: paint(SKY.middle),
      uHigh: paint(SKY.high),
      uAmber: paint(SUNSET.amber),
      uCoral: paint(SUNSET.coral),
      uRose: paint(SUNSET.rose),
      uCloudDark: paint(CLOUD.dark),
      uCloudLit: paint(CLOUD.lit),
      uHillFar: paint(HILLS.far),
      uHillNear: paint(HILLS.near),
      uMoon: paint(MOON),
    },
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    side: THREE.BackSide,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 16, 0, Math.PI * 2, 0, Math.PI / 2 + 0.02), material);
  mesh.name = 'sky';
  mesh.frustumCulled = false;
  // Before the water, which writes no depth.
  mesh.renderOrder = -2;
  return mesh;
}

/** Fit the shadow camera to the pitch by looking at the corners of its box from the light. */
function fitShadow(light: THREE.DirectionalLight, longSide: number): void {
  const view = new THREE.Matrix4()
    .lookAt(light.position, light.target.position, light.shadow.camera.up)
    .setPosition(light.position)
    .invert();
  const box = new THREE.Box3();
  const p = new THREE.Vector3();
  for (const x of [-HX - SHADOW_MARGIN, HX + SHADOW_MARGIN]) {
    for (const y of [0, SHADOW_HEIGHT]) {
      for (const z of [-HZ - SHADOW_MARGIN, HZ + SHADOW_MARGIN]) box.expandByPoint(p.set(x, y, z).applyMatrix4(view));
    }
  }
  const cam = light.shadow.camera;
  cam.left = box.min.x;
  cam.right = box.max.x;
  cam.bottom = box.min.y;
  cam.top = box.max.y;
  cam.near = Math.max(0.5, -box.max.z - 1);
  cam.far = -box.min.z + 1;
  cam.updateProjectionMatrix();

  const w = box.max.x - box.min.x;
  const h = box.max.y - box.min.y;
  const side = (length: number) => Math.round((longSide * length) / Math.max(w, h) / 64) * 64;
  light.shadow.mapSize.set(side(w), side(h));
}

export interface Sky {
  /** Lights and their targets. Add it to the scene. */
  lights: THREE.Group;
  /** Drifts the clouds. */
  update(time: number): void;
  setQuality(q: Quality): void;
  dispose(): void;
}

export function createSky(scene: THREE.Scene): Sky {
  const dome = createDome();
  const previous = { background: scene.background, fog: scene.fog };
  scene.background = new THREE.Color(HAZE);
  scene.fog = new THREE.Fog(HAZE, FOG_NEAR, FOG_FAR);

  const lights = new THREE.Group();
  lights.name = 'lights';
  lights.add(new THREE.HemisphereLight(AMBIENT.sky, AMBIENT.ground, AMBIENT.intensity));

  const key = new THREE.DirectionalLight(KEY.color, KEY.intensity);
  key.position.set(...KEY.position);
  key.castShadow = true;
  key.shadow.bias = -0.0006;
  key.shadow.normalBias = 0.03;
  key.shadow.radius = 2.5;
  fitShadow(key, SHADOW_SIZE.high);
  lights.add(key, key.target);

  for (const side of [-1, 1]) {
    const fill = new THREE.DirectionalLight(FILL.color, FILL.intensity);
    fill.position.set(FILL.position[0], FILL.position[1], side * FILL.position[2]);
    lights.add(fill, fill.target);
  }
  scene.add(dome, lights);

  return {
    lights,
    update(time) {
      dome.material.uniforms.uTime.value = time;
    },
    setQuality(q) {
      fitShadow(key, SHADOW_SIZE[q]);
      // The renderer makes a new map of the right size when there is none.
      key.shadow.map?.dispose();
      key.shadow.map = null;
    },
    dispose() {
      scene.remove(dome, lights);
      scene.background = previous.background;
      scene.fog = previous.fog;
      dome.geometry.dispose();
      dome.material.dispose();
      key.dispose();
    },
  };
}
