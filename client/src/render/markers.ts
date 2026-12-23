import * as THREE from 'three';

/*
 * Markers use the lantern motif. The player you control has a lit lantern overhead and a ring at
 * the feet. The player that a switch would pick has a small unlit one in a cool colour.
 */

const RING_SIZE = 2.3;
const EDGE = 34; // pixels between the screen edge and the pointer

export interface MarkerInput {
  /** Feet of the active player, or null when there is nothing to mark. */
  active: THREE.Vector3 | null;
  activeHead: number;
  heading: number;
  /** Ball position. The ring opens where the ball is, so nothing hides it. */
  ball: THREE.Vector3;
  next: THREE.Vector3 | null;
  nextHead: number;
  /** Kick charge 0..1, or -1 when no key is held. */
  charge: number;
  time: number;
  camera: THREE.PerspectiveCamera;
}

export interface Markers {
  group: THREE.Group;
  /** Drawn over the finished frame in pixel units, origin in the middle. */
  overlay: THREE.Scene;
  update(input: MarkerInput): void;
  hide(): void;
  resize(width: number, height: number): void;
  dispose(): void;
}

const ringShader = {
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv * 2.0 - 1.0;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    uniform float uCharge;
    uniform float uHeading;
    uniform float uPulse;
    uniform float uBall;
    uniform float uGap;
    varying vec2 vUv;
    const float PI = 3.14159265;

    float band(float r, float from, float to) {
      float w = fwidth(r) * 1.2;
      return smoothstep(from - w, from + w, r) * (1.0 - smoothstep(to - w, to + w, r));
    }

    void main() {
      float r = length(vUv);
      // Zero at the edge nearest the camera, growing clockwise on screen.
      float a = fract(atan(-vUv.x, -vUv.y) / (2.0 * PI) + 1.0);
      bool charging = uCharge >= 0.0;
      // Linear values, converted to sRGB at the end.
      vec3 cream = vec3(1.0, 0.84, 0.55);
      vec3 amber = vec3(1.0, 0.42, 0.02);
      vec3 coral = vec3(1.0, 0.05, 0.02);

      vec3 color = amber;
      float alpha = band(r, 0.58, 0.75) * (charging ? 0.5 : 1.0);
      // Dark edge, so the ring holds up on light mowing bands.
      float rim = band(r, 0.52, 0.81) * 0.42;

      if (charging) {
        float gauge = band(r, 0.66, 0.96);
        float fill = 1.0 - smoothstep(uCharge - 0.006, uCharge + 0.006, a);
        vec3 hot = mix(cream, amber, smoothstep(0.25, 0.7, uCharge));
        hot = mix(hot, coral, smoothstep(0.8, 0.92, uCharge));
        hot = mix(hot, cream, uPulse * 0.4 * smoothstep(0.92, 0.98, uCharge));
        color = mix(color, mix(vec3(0.03, 0.08, 0.09), hot, fill), gauge);
        alpha = max(alpha, gauge * mix(0.6, 1.0, fill));
      } else {
        // Notch that shows which way the player faces.
        float turn = abs(mod(a * 2.0 * PI - uHeading + PI, 2.0 * PI) - PI);
        float notch = (1.0 - smoothstep(0.10, 0.20, turn + (r - 0.8) * 0.9)) * band(r, 0.78, 0.98);
        alpha = max(alpha, notch);
      }
      // Leave the turf clear around the ball.
      float off = abs(mod(a * 2.0 * PI - uBall + PI, 2.0 * PI) - PI);
      float open = 1.0 - uGap * (1.0 - smoothstep(0.3, 0.5, off));
      alpha *= open;
      rim *= open;
      vec3 result = mix(vec3(0.02, 0.07, 0.08), color, clamp(alpha / max(alpha + rim, 0.001), 0.0, 1.0));
      gl_FragColor = vec4(result, max(alpha, rim));
      if (gl_FragColor.a < 0.01) discard;
      #include <colorspace_fragment>
    }`,
};

function draw(size: number, paint: (c: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const c = canvas.getContext('2d');
  if (c) paint(c);
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function lanternBody(c: CanvasRenderingContext2D, cx: number, cy: number, rx: number, ry: number): void {
  c.beginPath();
  c.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
}

function litLantern(): THREE.CanvasTexture {
  return draw(128, (c) => {
    const glow = c.createRadialGradient(64, 54, 6, 64, 54, 62);
    glow.addColorStop(0, 'rgba(255,190,80,0.55)');
    glow.addColorStop(1, 'rgba(255,170,60,0)');
    c.fillStyle = glow;
    c.fillRect(0, 0, 128, 128);
    c.fillStyle = '#3a1a08';
    c.fillRect(48, 18, 32, 10);
    c.fillRect(48, 80, 32, 10);
    // The tail points down at the player.
    c.beginPath();
    c.moveTo(50, 90);
    c.lineTo(78, 90);
    c.lineTo(64, 116);
    c.fill();
    lanternBody(c, 64, 54, 36, 29);
    c.fillStyle = '#ffb02e';
    c.fill();
    c.lineWidth = 6;
    c.strokeStyle = '#3a1a08';
    c.stroke();
    c.lineWidth = 3;
    c.strokeStyle = 'rgba(120,52,8,0.75)';
    for (const rx of [12, 24]) {
      lanternBody(c, 64, 54, rx, 28);
      c.stroke();
    }
  });
}

function unlitLantern(): THREE.CanvasTexture {
  return draw(128, (c) => {
    lanternBody(c, 64, 64, 30, 40);
    c.fillStyle = 'rgba(6,26,34,0.55)';
    c.fill();
    c.lineWidth = 17;
    c.strokeStyle = '#06202a';
    c.stroke();
    c.lineWidth = 9;
    c.strokeStyle = '#8fe6ee';
    c.stroke();
    c.fillStyle = '#8fe6ee';
    c.beginPath();
    c.arc(64, 64, 9, 0, Math.PI * 2);
    c.fill();
  });
}

function pointerTexture(): THREE.CanvasTexture {
  return draw(96, (c) => {
    c.beginPath();
    c.moveTo(88, 48);
    c.lineTo(36, 18);
    c.quadraticCurveTo(48, 48, 36, 78);
    c.closePath();
    c.lineJoin = 'round';
    c.lineWidth = 14;
    c.strokeStyle = '#06202a';
    c.stroke();
    c.fillStyle = '#ffb02e';
    c.fill();
  });
}

/** A ground direction as a clockwise angle from the bottom of the screen. toCam is the bearing of the camera. */
function screenAngle(x: number, z: number, toCam: number): number {
  const right = x * Math.cos(toCam) - z * Math.sin(toCam);
  const near = x * Math.sin(toCam) + z * Math.cos(toCam);
  return (Math.atan2(-right, near) + Math.PI * 2) % (Math.PI * 2);
}

export function createMarkers(): Markers {
  const group = new THREE.Group();
  const overlay = new THREE.Scene();
  const uniforms = { uCharge: { value: -1 }, uHeading: { value: 0 }, uPulse: { value: 0 }, uBall: { value: 0 }, uGap: { value: 0 } };
  const ringMat = new THREE.ShaderMaterial({
    ...ringShader,
    uniforms,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  });
  const ring = new THREE.Mesh(new THREE.PlaneGeometry(RING_SIZE, RING_SIZE).rotateX(-Math.PI / 2), ringMat);
  ring.renderOrder = 2;

  const sprite = (map: THREE.Texture) => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map, transparent: true, depthWrite: false, toneMapped: false, fog: false }));
    s.renderOrder = 5;
    return s;
  };
  const lit = sprite(litLantern());
  const unlit = sprite(unlitLantern());
  const pointer = sprite(pointerTexture());
  pointer.material.depthTest = false;
  pointer.scale.setScalar(40);
  group.add(ring, lit, unlit);
  overlay.add(pointer);

  let halfW = 640;
  let halfH = 360;
  const v = new THREE.Vector3();

  /** Keeps a lantern about the same size on screen whatever the camera does. */
  const float = (s: THREE.Sprite, feet: THREE.Vector3, head: number, camera: THREE.PerspectiveCamera, size: number) => {
    s.position.set(feet.x, 0, feet.z);
    const far = camera.position.distanceTo(s.position) * Math.tan((camera.fov * Math.PI) / 360);
    const k = Math.min(1.1, Math.max(0.3, far * size));
    s.scale.setScalar(k);
    s.position.y = head + k * 0.5 + 0.04;
  };

  function hide(): void {
    ring.visible = lit.visible = unlit.visible = pointer.visible = false;
  }
  hide();

  return {
    group,
    overlay,
    hide,
    update({ active, activeHead, heading, ball, next, nextHead, charge, time, camera }) {
      hide();
      if (next) {
        unlit.visible = true;
        float(unlit, next, nextHead, camera, 0.052);
      }
      if (!active) return;
      ring.visible = lit.visible = true;
      ring.position.set(active.x, 0.03, active.z);
      // Turn the ring with the camera, so the gauge always starts at the bottom of the screen.
      const toCam = Math.atan2(camera.position.x - active.x, camera.position.z - active.z);
      ring.rotation.y = toCam;
      uniforms.uCharge.value = charge;
      uniforms.uPulse.value = 0.5 + 0.5 * Math.sin(time * 22);
      uniforms.uHeading.value = screenAngle(Math.cos(heading), Math.sin(heading), toCam);
      const bx = ball.x - active.x;
      const bz = ball.z - active.z;
      const reach = Math.hypot(bx, bz);
      const { smoothstep } = THREE.MathUtils;
      uniforms.uBall.value = screenAngle(bx, bz, toCam);
      // Only for a ball on or near the ring. The charge gauge stays whole, because it has to be read.
      uniforms.uGap.value =
        charge >= 0 ? 0 : smoothstep(reach, 0.3, 0.5) * (1 - smoothstep(reach, 1.35, 1.7)) * (1 - smoothstep(ball.y, 0.5, 1));
      float(lit, active, activeHead, camera, 0.07);

      v.set(active.x, 1, active.z).applyMatrix4(camera.matrixWorldInverse);
      const behind = v.z > 0;
      v.applyMatrix4(camera.projectionMatrix);
      if (behind) v.multiplyScalar(-1);
      if (!behind && Math.abs(v.x) < 1 && Math.abs(v.y) < 1) return;
      pointer.visible = true;
      const px = v.x * halfW;
      const py = v.y * halfH;
      const fit = Math.min((halfW - EDGE) / Math.max(Math.abs(px), 1), (halfH - EDGE) / Math.max(Math.abs(py), 1));
      pointer.position.set(px * fit, py * fit, 0);
      pointer.material.rotation = Math.atan2(py, px);
    },
    resize(width, height) {
      halfW = width / 2;
      halfH = height / 2;
    },
    dispose() {
      ring.geometry.dispose();
      ringMat.dispose();
      for (const s of [lit, unlit, pointer]) {
        s.material.map?.dispose();
        s.material.dispose();
      }
      group.removeFromParent();
    },
  };
}
