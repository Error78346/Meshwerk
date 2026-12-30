// Your character in the Physics walk: a blocky figure wearing a 64×64 skin (the common skin layout,
// taken from your own launcher by main.js), or Meshwerk's own default look. Built Z-up, in mm.
import * as THREE from 'three';

// Meshwerk's default character: green shirt, dark trousers, a welder's visor
function defaultSkin() {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const x = c.getContext('2d');
  const fill = (color, px, py, w, h) => { x.fillStyle = color; x.fillRect(px, py, w, h); };
  fill('#c9966f', 0, 0, 32, 16); fill('#3b2a20', 0, 0, 32, 10); // head and hair
  fill('#2f3438', 8, 10, 8, 3); fill('#7ee8a2', 9, 11, 6, 1); // visor
  fill('#16a34a', 16, 16, 24, 16); fill('#0f7a37', 22, 20, 4, 6); // shirt
  for (const [u, v] of [[40, 16], [32, 48]]) { fill('#16a34a', u, v, 16, 16); fill('#c9966f', u, v + 10, 16, 6); }
  for (const [u, v] of [[0, 16], [16, 48]]) { fill('#33404f', u, v, 16, 16); fill('#1d1d1f', u, v + 13, 16, 3); }
  return c;
}

// picture → the texture coordinates of each face of a part whose unfolded skin starts at (u, v)
function skinBox(w, h, d, u, v, H, grow = 0) {
  const g = new THREE.BoxGeometry(w + grow, h + grow, d + grow);
  const uv = g.attributes.uv;
  // three's face order: +x, -x, +y, -y, +z (front), -z
  const faces = [[u + d + w, v + d, d, h], [u, v + d, d, h], [u + d, v, w, d], [u + d + w, v, w, d], [u + d, v + d, w, h], [u + d + w + d, v + d, w, h]];
  faces.forEach(([px, py, fw, fh], i) => {
    // pulled in a hair, so an edge never picks up the neighbouring picture
    const e = 0.02, u0 = (px + e) / 64, u1 = (px + fw - e) / 64, t = 1 - (py + e) / H, b = 1 - (py + fh - e) / H;
    [[u0, t], [u1, t], [u0, b], [u1, b]].forEach(([a, c], k) => uv.setXY(i * 4 + k, a, c));
  });
  return g;
}

export function makePlayer(skin, height) {
  let source = defaultSkin(), slim = false;
  if (skin) { source = skin.image; slim = skin.slim; }
  const H = source.height === 32 ? 32 : 64;
  const tex = new THREE.Texture(source);
  tex.magFilter = tex.minFilter = THREE.NearestFilter; tex.generateMipmaps = false;
  tex.colorSpace = THREE.SRGBColorSpace; tex.needsUpdate = true;
  const solid = new THREE.MeshLambertMaterial({ map: tex });
  const outer = new THREE.MeshLambertMaterial({ map: tex, alphaTest: 0.5, side: THREE.DoubleSide });
  const arm = slim ? 3 : 4;

  // a limb hangs from its joint, so swinging it is one rotation
  const part = (w, h, d, at, hang, base, over) => {
    const joint = new THREE.Group(); joint.position.set(...at);
    const add = (uv, mat, grow) => {
      const m = new THREE.Mesh(skinBox(w, h, d, uv[0], uv[1], H, grow), mat);
      m.position.y = hang; joint.add(m);
    };
    add(base, solid, 0);
    if (over && H === 64) add(over, outer, 0.5);
    return joint;
  };
  const body = new THREE.Group();
  const head = part(8, 8, 8, [0, 24, 0], 4, [0, 0], [32, 0]);
  if (H === 32) head.add(Object.assign(new THREE.Mesh(skinBox(8, 8, 8, 32, 0, H, 0.6), outer), { position: new THREE.Vector3(0, 4, 0) }));
  const torso = part(8, 12, 4, [0, 24, 0], -6, [16, 16], [16, 32]);
  const rightArm = part(arm, 12, 4, [-4 - arm / 2, 22, 0], -4, [40, 16], [40, 32]);
  const leftArm = part(arm, 12, 4, [4 + arm / 2, 22, 0], -4, H === 64 ? [32, 48] : [40, 16], [48, 48]);
  const rightLeg = part(4, 12, 4, [-2, 12, 0], -6, [0, 16], [0, 32]);
  const leftLeg = part(4, 12, 4, [2, 12, 0], -6, H === 64 ? [16, 48] : [0, 16], [0, 48]);
  body.add(head, torso, rightArm, leftArm, rightLeg, leftLeg);
  body.rotation.x = Math.PI / 2; // stand up in a Z-up world, facing -Y
  body.scale.setScalar(height / 32);
  const figure = new THREE.Group(); figure.add(body);

  // the arm you see in front of you (placed in the camera's own space)
  const hand = part(arm, 12, 4, [0, 0, 0], -6, [40, 16], [40, 32]);
  // chunky and close, coming in from the bottom right corner
  hand.scale.setScalar(height / 55);
  hand.position.set(height * 0.296, -height * 0.228, -height * 0.181);
  const along = new THREE.Vector3(-0.35, 0.45, -0.82).normalize(); // turned a little so you see two sides
  const rest = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, -1, 0), along).premultiply(new THREE.Quaternion().setFromAxisAngle(along, 0.6));
  const chop = new THREE.Quaternion(), across = new THREE.Vector3(1, 0, 0);
  hand.quaternion.copy(rest);

  return {
    figure, hand,
    // feet at p, facing yaw; swing: walking phase, strike: 0..1 while mining or placing
    pose(p, yaw, pitch, swing, strike) {
      figure.position.copy(p); figure.rotation.z = yaw + Math.PI / 2;
      head.rotation.x = -pitch;
      const s = Math.sin(swing) * 0.7;
      rightLeg.rotation.x = s; leftLeg.rotation.x = -s;
      leftArm.rotation.x = s; rightArm.rotation.x = -s - strike * 1.4;
      hand.quaternion.copy(rest).premultiply(chop.setFromAxisAngle(across, -Math.sin(strike * Math.PI) * 0.6));
    },
    dispose() {
      for (const o of [figure, hand]) o.traverse((m) => m.geometry && m.geometry.dispose());
      solid.dispose(); outer.dispose(); tex.dispose();
    },
  };
}
