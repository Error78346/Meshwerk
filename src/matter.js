// What an object is made of (Paint › Material): how it looks, what it weighs and how it behaves in Physics.
import * as THREE from 'three';
import { fillScorch, scorchShader, scorchable } from './scorch.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

// density in g/cm³; friction and bounce are used by the physics sim
export const MATTERS = {
  plastic: { name: 'Plastic', color: '#3b82c4', roughness: 0.35, metalness: 0, density: 1.24, friction: 0.5, bounce: 0.3 },
  steel: { name: 'Steel', color: '#b8bec6', roughness: 0.28, metalness: 1, density: 7.85, friction: 0.45, bounce: 0.2 },
  iron: { name: 'Iron', color: '#6e7074', roughness: 0.55, metalness: 0.9, density: 7.87, friction: 0.6, bounce: 0.15 },
  aluminium: { name: 'Aluminium', color: '#d5d8dc', roughness: 0.4, metalness: 1, density: 2.7, friction: 0.45, bounce: 0.2 },
  copper: { name: 'Copper', color: '#c9764a', roughness: 0.3, metalness: 1, density: 8.96, friction: 0.5, bounce: 0.15 },
  gold: { name: 'Gold', color: '#e3b23c', roughness: 0.22, metalness: 1, density: 19.3, friction: 0.45, bounce: 0.1 },
  wood: { name: 'Wood', color: '#b07a45', roughness: 0.75, metalness: 0, density: 0.65, friction: 0.6, bounce: 0.25, grain: true },
  glass: { name: 'Glass', color: '#cfeaf0', roughness: 0.04, metalness: 0, density: 2.5, friction: 0.3, bounce: 0.35, opacity: 0.35 },
  rubber: { name: 'Rubber', color: '#2b2b2e', roughness: 0.95, metalness: 0, density: 1.1, friction: 1.0, bounce: 0.85 },
  stone: { name: 'Stone', color: '#9a958c', roughness: 0.9, metalness: 0, density: 2.6, friction: 0.75, bounce: 0.1 },
  ice: { name: 'Ice', color: '#d8f1fb', roughness: 0.08, metalness: 0, density: 0.92, friction: 0.03, bounce: 0.1, opacity: 0.7 },
  foam: { name: 'Foam', color: '#f2e9b8', roughness: 1, metalness: 0, density: 0.05, friction: 0.7, bounce: 0.45 },
};
export const matterOf = (m) => MATTERS[m.userData.matter] || null;

let env = null;
export function initMatter(renderer) {
  const pm = new THREE.PMREMGenerator(renderer);
  env = pm.fromScene(new RoomEnvironment(), 0.04).texture;
  pm.dispose();
}

// rings and streaks worked out from the point's place in the object, so no texture coordinates are needed
function grain(shader) {
  shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vGrain;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGrain = (modelMatrix * vec4(position, 1.0)).xyz - modelMatrix[3].xyz;');
  shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vGrain;')
    .replace('#include <color_fragment>', `#include <color_fragment>
    float wob = sin(vGrain.x * 0.11) * 1.6 + sin(vGrain.x * 0.37 + vGrain.z * 0.2) * 0.7;
    float ring = fract(length(vec2(vGrain.y + wob, vGrain.z + 7.0 + wob * 0.5)) * 0.42);
    diffuseColor.rgb *= 0.72 + 0.28 * smoothstep(0.0, 0.35, ring) * (1.0 - smoothstep(0.75, 1.0, ring)) + 0.05 * sin(vGrain.y * 9.0 + sin(vGrain.x * 0.6) * 3.0);`);
}

// makes the object's material match what it is (and its sculpted look); cheap to call again and again
// textured objects keep their own materials; they only ever gain scorch marks
function char(m, spots) {
  for (const mt of [].concat(m.material)) {
    if (!charred.has(mt)) {
      charred.add(mt);
      mt.onBeforeCompile = (shader) => scorchShader(mt, shader);
      mt.customProgramCacheKey = () => 'scorch';
      mt.needsUpdate = true;
    }
    fillScorch(mt, spots);
  }
}
const charred = new WeakSet();

export function dress(m) {
  const spots = m.userData.scorch;
  const marks = !!spots || [].concat(m.material).some(scorchable);
  if (m.userData.appearance || Array.isArray(m.material) || !m.material.isMeshStandardMaterial) { if (marks) char(m, spots); return; }
  const key = `${m.userData.matter || ''}|${m.geometry.userData.sculpt ? 1 : 0}${marks ? '|s' : ''}`;
  const mt = m.material;
  if (marks) fillScorch(mt, spots);
  if ((mt.userData.dressed || '|0') === key) return;
  const k = matterOf(m);
  mt.userData.dressed = key;
  mt.roughness = k ? k.roughness : 0.55;
  mt.metalness = k ? k.metalness : 0.05;
  mt.opacity = (k && k.opacity) || 1;
  mt.transparent = !!(k && k.opacity);
  mt.envMap = k && (k.metalness > 0.5 || k.opacity) ? env : null;
  mt.envMapIntensity = 0.9;
  mt.flatShading = !!m.geometry.userData.sculpt;
  const wood = k && k.grain;
  mt.onBeforeCompile = (shader) => { if (wood) grain(shader); if (marks) scorchShader(mt, shader); };
  mt.customProgramCacheKey = () => `${wood ? 'wood' : ''}${marks ? 'scorch' : ''}`;
  mt.needsUpdate = true;
}
