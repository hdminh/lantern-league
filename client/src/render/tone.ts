import * as THREE from 'three';

const STUB = 'vec3 CustomToneMapping( vec3 color ) { return color; }';

/**
 * The Khronos neutral curve without its first step. That step subtracts up to 0.04 from every channel, which is
 * right for a bright shop window but strips the grey out of dark colours, so a dusk scene turns garish. The
 * highlight shoulder is the same, and kit colours below it reach the screen unchanged.
 */
const CURVE = /* glsl */ `
vec3 CustomToneMapping( vec3 color ) {
  const float START = 0.76;
  const float DESATURATION = 0.15;
  color *= toneMappingExposure;
  float peak = max( color.r, max( color.g, color.b ) );
  if ( peak < START ) return color;
  float room = 1.0 - START;
  float newPeak = 1.0 - room * room / ( peak + room - START );
  color *= newPeak / peak;
  return mix( color, vec3( newPeak ), 1.0 - 1.0 / ( DESATURATION * ( peak - newPeak ) + 1.0 ) );
}`;

/** Installs the curve and returns the tone mapping mode to use. Call it before the first frame is drawn. */
export function duskToneMapping(): THREE.ToneMapping {
  const chunks = THREE.ShaderChunk as Record<string, string>;
  const source = chunks.tonemapping_pars_fragment;
  if (source.includes(STUB)) chunks.tonemapping_pars_fragment = source.replace(STUB, () => CURVE);
  // A later three.js may word the stub differently. The stock curve is then the closest match.
  return chunks.tonemapping_pars_fragment.includes(CURVE) ? THREE.CustomToneMapping : THREE.NeutralToneMapping;
}
