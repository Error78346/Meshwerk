// Scorch marks: blackened spots painted onto an object by its shader, so the mesh is not changed.
// They live in userData.scorch as [x, y, z, radius] in the object's own coordinates.
import * as THREE from 'three';

export const MAX_SPOTS = 1024;
const holders = new WeakMap(); // material -> its uniforms
const NONE = [];
// once a material can show scorch marks it keeps that shader: swapping back and forth would leave
// three.js holding the wrong uniforms
export const scorchable = (material) => holders.has(material);

function holder(material) {
  let h = holders.get(material);
  if (!h) {
    const map = new THREE.DataTexture(new Float32Array(MAX_SPOTS * 8), MAX_SPOTS, 2, THREE.RGBAFormat, THREE.FloatType);
    holders.set(material, h = { scorchMap: { value: map }, scorchCount: { value: 0 }, shown: null });
    material.addEventListener('dispose', () => map.dispose());
  }
  return h;
}

// copies the object's spots into a material's uniforms (cheap when nothing changed)
export function fillScorch(material, spots = NONE) {
  const h = holder(material);
  if (h.shown === spots) return;
  h.shown = spots;
  const data = h.scorchMap.value.image.data;
  spots.forEach((s, i) => { data.set(s.slice(0, 4), i * 4); data[(MAX_SPOTS + i) * 4] = s[4] ?? 1; });
  h.scorchCount.value = spots.length;
  h.scorchMap.value.needsUpdate = true;
}

export function scorchShader(material, shader) {
  const h = holder(material);
  shader.uniforms.scorchMap = h.scorchMap;
  shader.uniforms.scorchCount = h.scorchCount;
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vScorchAt;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvScorchAt = position;');
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vScorchAt;\nuniform highp sampler2D scorchMap;\nuniform int scorchCount;')
    .replace('#include <color_fragment>', `#include <color_fragment>
      float burnt = 0.0;
      for (int i = 0; i < ${MAX_SPOTS}; i++) {
        if (i >= scorchCount) break;
        vec4 spot = texelFetch(scorchMap, ivec2(i, 0), 0);
        burnt = max(burnt, texelFetch(scorchMap, ivec2(i, 1), 0).r * (1.0 - smoothstep(0.3, 1.0, distance(vScorchAt, spot.xyz) / spot.w)));
      }
      // a brown edge going to char black in the middle
      vec3 char_ = mix(vec3(0.09, 0.035, 0.012), vec3(0.006, 0.004, 0.003), smoothstep(0.25, 0.75, burnt));
      diffuseColor.rgb = mix(diffuseColor.rgb, char_, smoothstep(0.0, 0.6, burnt) * 0.97);
      diffuseColor.a = mix(diffuseColor.a, 1.0, burnt);`)
    .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 1.0, burnt);')
    .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = mix(metalnessFactor, 0.0, burnt);');
}
