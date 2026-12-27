import {
  AdditiveBlending, BackSide, BoxGeometry, FrontSide, MeshBasicMaterial, NeutralToneMapping, NormalBlending, PlaneGeometry, RingGeometry, ShaderMaterial, TorusGeometry, CanvasTexture, CircleGeometry, Color, CubicBezierCurve3, DirectionalLight, Group, InstancedMesh, MathUtils, Matrix4, Mesh, MeshPhysicalMaterial,
  MeshStandardMaterial, PCFShadowMap, PerspectiveCamera, PMREMGenerator, PointLight, Scene, SRGBColorSpace, TubeGeometry, Vector3, WebGLRenderer, type BufferGeometry, type Material,
} from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { ASPECT, CAMERA, FOV, INBOUND, LABEL_ANCHORS, LEDGER, MERCHANT, NODES, ORBIT, placeLabel, REVIEW, SPINE, TARGET, TO_MERCHANT, TO_REVIEW, type Curve, type Vec } from "./geometry";
import { STAGE_MS, type Story } from "./story";

export interface EcosystemScene { show(story: Story, active: number): void; setMoving(moving: boolean): void; dispose(): void }
interface Options { labels: readonly (HTMLElement | null)[]; detailed: boolean; still: boolean; onReady(): void; onLost(): void }

const vector = ([x, y, z]: Vec) => new Vector3(x, y, z);
const curveOf = ([a, b, c, d]: Curve) => new CubicBezierCurve3(vector(a), vector(b), vector(c), vector(d));
/** Below about 20 frames a second for this many frames in a row, the flat drawing is the better experience. */
const MAX_SLOW_FRAMES = 40;
const easeOut = (t: number) => 1 - (1 - MathUtils.clamp(t, 0, 1)) ** 4;
const easeInOut = (t: number) => MathUtils.smootherstep(t, 0, 1);

/** Reads the page's own colour tokens. The browser resolves the mix, and a canvas turns it into the RGB that three.js understands. */
function tokenReader(host: HTMLElement) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  const probe = document.createElement("i");
  // Under reduced motion every element has a tiny transition, which would hand back the previous colour.
  probe.style.transitionProperty = "none";
  host.append(probe);
  const read = (name: string) => {
    probe.style.color = `var(--${name})`;
    context.fillStyle = getComputedStyle(probe).color;
    context.fillRect(0, 0, 1, 1);
    const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
    return new Color().setRGB(r! / 255, g! / 255, b! / 255, SRGBColorSpace);
  };
  return { read, done: () => probe.remove() };
}

function radialTexture(stops: ReadonlyArray<readonly [number, string]>) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const context = canvas.getContext("2d")!;
  const gradient = context.createRadialGradient(128, 128, 0, 128, 128, 128);
  for (const [at, color] of stops) gradient.addColorStop(at, color);
  context.fillStyle = gradient;
  context.fillRect(0, 0, 256, 256);
  return new CanvasTexture(canvas);
}

/** What the metal reflects: a dark forest studio, one wide ivory softbox overhead and a champagne strip behind. Nothing else, so no other hue gets in. */
function studio(colors: { shade: Color; lit: Color; signal: Color }) {
  const room = new Scene();
  const panel = (color: Color, power: number, size: Vec, at: Vec) => {
    const mesh = new Mesh(new BoxGeometry(...size), new MeshBasicMaterial({ color: color.clone().multiplyScalar(power), side: BackSide }));
    if (at.some(Boolean)) mesh.material.side = FrontSide;
    mesh.position.set(...at);
    mesh.lookAt(0, 0, 0);
    room.add(mesh);
  };
  panel(colors.shade, 1.6, [24, 24, 24], [0, 0, 0]);
  panel(colors.lit, 9, [7, 4, 0.1], [-4, 9, 3]);
  panel(colors.lit, 5, [1, 8, 0.1], [-10, 3, 4]);
  panel(colors.signal, 5, [7, 0.8, 0.1], [5, 2.4, -10]);
  panel(colors.lit, 2.5, [1, 5, 0.1], [10, 2, 1]);
  return room;
}

/**
 * A payment path. Light runs along it towards the hub: a steady stream that quickens with `heat`, and one bright head for the payment itself.
 * The same shader, on a wider tube, is its halo.
 */
function streamMaterial(line: Color, signal: Color, core: Color, halo: boolean) {
  return new ShaderMaterial({
    transparent: true, depthWrite: false, blending: halo ? AdditiveBlending : NormalBlending,
    uniforms: { line: { value: line }, signal: { value: signal }, core: { value: core }, heat: { value: 0 }, flow: { value: 0 }, head: { value: -1 }, rest: { value: 0.42 } },
    vertexShader: `varying float along; varying float facing;
      void main() { along = uv.x; vec4 view = modelViewMatrix * vec4(position, 1.0); facing = abs(dot(normalize(normalMatrix * normal), normalize(-view.xyz))); gl_Position = projectionMatrix * view; }`,
    fragmentShader: `uniform vec3 line; uniform vec3 signal; uniform vec3 core; uniform float heat; uniform float flow; uniform float head; uniform float rest; varying float along; varying float facing;
      void main() {
        float stream = pow(1.0 - fract(flow - along * 1.6), 2.6) * (0.72 + 0.28 * heat);
        float behind = head - along;
        float payment = head < 0.0 ? 0.0 : (behind > 0.0 ? exp(-behind * 6.0) : smoothstep(-0.03, 0.0, behind));
        float light = clamp(heat * 0.42 + stream + payment, 0.0, 1.0);
        ${halo
          ? "gl_FragColor = vec4(signal, pow(facing, 2.5) * (0.04 * heat + 0.3 * payment + 0.1 * stream + 0.12 * stream * heat));"
          : "gl_FragColor = vec4(mix(mix(line, signal, light), core, payment * 0.55), rest + (1.0 - rest) * light);"}
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

/** Throws when WebGL is missing or only emulated in software, and the flat drawing stays. */
export function createScene(host: HTMLElement, { labels, detailed, still, onReady, onLost }: Options): EcosystemScene {
  const renderer = new WebGLRenderer({ alpha: true, antialias: true, failIfMajorPerformanceCaveat: true });
  const gl = renderer.getContext();
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  if (info && /swiftshader|llvmpipe|softpipe|basic render/i.test(String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)))) {
    renderer.dispose();
    renderer.forceContextLoss();
    throw new Error("WebGL is emulated in software");
  }
  renderer.setPixelRatio(Math.min(devicePixelRatio, detailed ? 2 : 1.5));
  renderer.toneMapping = NeutralToneMapping;
  renderer.toneMappingExposure = 1.08;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  const canvas = renderer.domElement;
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.cssText = "display:block;width:100%;height:100%";
  host.append(canvas);

  const { read: token, done } = tokenReader(host);
  const colors = { node: token("forest-600"), signal: token("champagne"), sheet: token("ivory-white"), deep: token("forest-900"), line: token("mist"), ink: token("forest-800"), lit: token("ivory"), shade: token("forest-900"), fill: token("forest-600") };
  done();
  const scene = new Scene();
  const pmrem = new PMREMGenerator(renderer);
  const room = studio(colors);
  const environment = pmrem.fromScene(room, 0.03);
  room.traverse((object) => { if (object instanceof Mesh) { object.geometry.dispose(); (object.material as Material).dispose(); } });
  pmrem.dispose();
  scene.environment = environment.texture;
  scene.environmentIntensity = 0.85;
  const camera = new PerspectiveCamera(FOV, ASPECT, 1, 60);

  const key = new DirectionalLight(colors.lit, 2.9);
  key.position.set(-5, 9, 1.5);
  key.castShadow = true;
  key.shadow.mapSize.setScalar(detailed ? 2048 : 1024);
  key.shadow.radius = 5;
  key.shadow.normalBias = 0.03;
  Object.assign(key.shadow.camera, { left: -7, right: 7, top: 7, bottom: -7, near: 1, far: 22 });
  const rim = new DirectionalLight(colors.signal, 0.9);
  rim.position.set(6, 3.4, -7);
  const fill = new DirectionalLight(colors.fill, 2.2);
  fill.position.set(4, 3, 9);
  const glow = new PointLight(colors.signal, 0, 7, 1.6);
  glow.position.set(0, 1.9, 0);
  // Travels with the payment, so the desk lights up as money passes over it.
  const lantern = new PointLight(colors.signal, 0, 3.2, 1.8);
  scene.add(key, rim, fill, glow, lantern);

  const add = (geometry: BufferGeometry, material: Material, [x, y, z]: Vec, parent: Group | Scene = scene) => {
    const mesh = new Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.castShadow = mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  };
  const block = (width: number, height: number, depth: number, radius = 0.09) => new RoundedBoxGeometry(width, height, depth, detailed ? 5 : 3, radius);
  const metal = (color: Color) => new MeshPhysicalMaterial({ color, roughness: 0.46, metalness: 0.5, clearcoat: 0.35, clearcoatRoughness: 0.4 });
  const gold = (emissive: number) => new MeshPhysicalMaterial({ color: colors.signal, roughness: 0.36, metalness: 0.7, clearcoat: 0.4, clearcoatRoughness: 0.3, emissive: colors.signal, emissiveIntensity: emissive });

  // The desk fades into the page, so the stage has no visible edge.
  const fade = radialTexture([[0, "#ddd"], [0.5, "#777"], [0.8, "#000"]]);
  const floor = add(new CircleGeometry(6.6, 96), new MeshStandardMaterial({ color: colors.node, roughness: 0.82, metalness: 0, envMapIntensity: 0.35, alphaMap: fade, transparent: true, depthWrite: false }), [0, 0, 0]);
  floor.rotation.x = -Math.PI / 2;
  floor.castShadow = false;

  // Everything stands on one orbit, inlaid in the desk.
  const inlay = (radius: number, opacity: number, thickness: number) => {
    const ring = add(new TorusGeometry(radius, thickness, 6, detailed ? 160 : 96), new MeshStandardMaterial({ color: colors.line, roughness: 0.3, metalness: 0.6, transparent: true, opacity }), [0, 0.012, 0]);
    ring.rotation.x = -Math.PI / 2;
    ring.castShadow = false;
  };
  inlay(ORBIT, 0.42, 0.014);
  inlay(ORBIT + 0.7, 0.16, 0.009);
  inlay(ORBIT - 0.95, 0.16, 0.009);

  // Light that falls on the desk: a pool under the chosen gateway and one under the hub, and ripples when something syncs.
  const soft = radialTexture([[0, "rgba(255,255,255,1)"], [0.35, "rgba(255,255,255,0.38)"], [1, "rgba(255,255,255,0)"]]);
  const cast = (geometry: BufferGeometry, y: number, map: CanvasTexture | null = null) => {
    const mesh = add(geometry, new MeshBasicMaterial({ color: colors.signal, map, transparent: true, opacity: 0, depthWrite: false, blending: AdditiveBlending }), [0, y, 0]);
    mesh.rotation.x = -Math.PI / 2;
    mesh.castShadow = mesh.receiveShadow = false;
    return mesh as Mesh<BufferGeometry, MeshBasicMaterial>;
  };
  const pool = cast(new PlaneGeometry(3, 3), 0.02, soft);
  const hearth = cast(new PlaneGeometry(9, 7.4), 0.018, soft);
  const ripple = () => ({ mesh: cast(new RingGeometry(0.982, 1, 96), 0.03), from: -10, reach: 1 });
  const greeting = ripple();
  const agreement = ripple();
  const spread = (wave: ReturnType<typeof ripple>, seconds: number, strength: number) => {
    const age = still ? 1 : (clock - wave.from) / seconds;
    wave.mesh.visible = age >= 0 && age < 1;
    wave.mesh.scale.setScalar(0.4 + easeOut(age) * wave.reach);
    wave.mesh.material.opacity = strength * (1 - MathUtils.clamp(age, 0, 1)) ** 2;
  };

  // Gateways: a base with an ivory key on top. When one is chosen the key lifts and turns champagne, and the light inside shows.
  const base = block(0.95, 0.24, 0.7);
  const cap = block(0.68, 0.14, 0.44, 0.06);
  const seamShape = block(0.74, 0.07, 0.5, 0.03);
  const gateways = NODES.map((position) => {
    const group = new Group();
    group.position.copy(vector(position));
    scene.add(group);
    const lamp = new MeshPhysicalMaterial({ color: colors.line.clone(), roughness: 0.36, clearcoat: 0.6, clearcoatRoughness: 0.25 });
    add(base, metal(colors.node), [0, 0.14, 0], group);
    const seam = gold(0);
    add(seamShape, seam, [0, 0.27, 0], group);
    const lid = add(cap, lamp, [0, 0.35, 0], group);
    return { group, lamp, lid, seam, heat: 0 };
  });

  const wire = (curve: Curve) => {
    const path = curveOf(curve);
    const layers = [streamMaterial(colors.line, colors.signal, colors.lit, false), streamMaterial(colors.line, colors.signal, colors.lit, true)];
    layers.forEach((material, index) => {
      const mesh = add(new TubeGeometry(path, 48, index ? 0.15 : 0.032, 10), material, [0, 0, 0]);
      mesh.castShadow = mesh.receiveShadow = false;
    });
    return { path, light: (heat: number, flow: number, head: number) => layers.forEach(({ uniforms }) => { uniforms.heat!.value = heat; uniforms.flow!.value = flow; uniforms.head!.value = head; }) };
  };
  const inbound = INBOUND.map(wire);
  const toMerchant = wire(TO_MERCHANT);
  const toReview = wire(TO_REVIEW);

  // The hub. Entries are ruled across each ledger, so they line up only when the two records agree.
  const hub = new Group();
  scene.add(hub);
  add(block(4.9, 0.2, 3.5), metal(colors.node), [0, 0.12, 0]);
  const edge = gold(0.15);
  add(block(4.6, 0.05, 3.2, 0.024), edge, [0, 0.225, 0]).castShadow = false;
  add(block(4.5, 0.09, 3.1, 0.04), new MeshPhysicalMaterial({ color: colors.deep, roughness: 0.55, metalness: 0.2, clearcoat: 0.4, clearcoatRoughness: 0.3, envMapIntensity: 0.6 }), [0, 0.25, 0]);
  const paper = new MeshPhysicalMaterial({ color: colors.sheet, roughness: 0.62, clearcoat: 0.12, clearcoatRoughness: 0.5 });
  const ink = new MeshStandardMaterial({ color: colors.ink.clone(), roughness: 0.5, emissive: colors.signal, emissiveIntensity: 0 });
  const rule = block(0.045, 0.02, LEDGER.depth - 0.2, 0.009);
  const ledgers = [-1, 1].map((side) => {
    const group = new Group();
    group.position.set(side * LEDGER.apart, LEDGER.y, side * LEDGER.z);
    hub.add(group);
    add(block(LEDGER.width, LEDGER.height, LEDGER.depth, 0.12), paper, [0, 0, 0], group);
    for (const x of [-1.1, -0.66, -0.22, 0.22, 0.66, 1.1]) add(rule, ink, [x, LEDGER.height / 2 + 0.004, 0], group).castShadow = false;
    return group;
  });
  const spineMaterial = gold(0.1);
  add(block(SPINE.width, SPINE.height, SPINE.depth, 0.15), spineMaterial, [0, SPINE.y, 0], hub);

  // The merchant's server, and the tray where differences wait for a person.
  const server = new Group();
  server.position.copy(vector(MERCHANT));
  scene.add(server);
  const unitShape = block(1.35, 0.2, 0.8, 0.07);
  const serverLamp = metal(colors.line.clone());
  for (const level of [0, 1, 2]) {
    add(unitShape, metal(colors.node), [0, 0.13 + level * 0.25, 0], server);
    add(block(0.34, 0.05, 0.03, 0.012), serverLamp, [-0.4, 0.13 + level * 0.25, 0.4], server);
  }
  const tray = new Group();
  tray.position.copy(vector(REVIEW));
  scene.add(tray);
  // Matt, so the champagne light behind it does not turn the forest olive.
  add(block(1.15, 0.12, 0.75, 0.05), new MeshStandardMaterial({ color: colors.node, roughness: 0.85, metalness: 0 }), [0, 0.08, 0], tray);

  const tokenShape = block(0.44, 0.13, 0.3, 0.05);
  const payment = add(tokenShape, gold(0.6), [0, 0, 0]);
  const difference = add(tokenShape, payment.material, [0, 0, 0]);

  // Background traffic, one draw call.
  const traffic = new InstancedMesh(block(0.17, 0.07, 0.12, 0.03), new MeshStandardMaterial({ color: colors.lit, roughness: 0.3 }), detailed ? 18 : 9);
  traffic.castShadow = true;
  traffic.frustumCulled = false;
  scene.add(traffic);

  const position = new Vector3();
  const matrix = new Matrix4();
  const rest = vector(CAMERA);
  const target = vector(TARGET);
  let story: Story = { gateway: 0, stage: 2, flagged: false };
  let active = 0;
  let moving = false;
  let onScreen = true;
  let frame = 0;
  let compiled = false;
  /** Seconds of motion so far. It slows to a stop when paused, and starts only after the fade from the flat drawing. */
  let clock = 0;
  let pace = 0;
  let last = 0;
  let stageAt = 0;
  let awakeUntil = 0;
  let scroll = 0;
  let gap = 0;
  let served = 0;
  let ready = false;
  let shown = false;
  let slow = 0;
  /** How far light has run along the paths. */
  let flow = 0;
  let presence = 0;
  let agreed = false;
  const pointer = { x: 0, y: 0 };
  const lean = { x: 0, y: 0, focus: 0 };

  function draw(dt: number) {
    const follow = (current: number, goal: number, speed: number) => (still || !ready ? goal : MathUtils.damp(current, goal, speed, dt));
    const entrance = still ? 1 : easeOut(clock / 1.8);
    pace = follow(pace, moving ? 1 : 0, 9);
    clock += dt * pace;
    const elapsed = still ? 1 : (clock - stageAt) / (STAGE_MS / 1000);
    const travel = easeInOut(Math.min(elapsed / 0.85, 1));

    scroll = follow(scroll, still || clock === 0 ? 0 : MathUtils.clamp(scrollY / innerHeight, 0, 1), 6);
    presence = follow(presence, clock > 0 ? 1 : 0, 2.2);
    flow += dt * pace * 0.34;
    // The camera breathes, leans with the pointer, turns a little towards the chosen gateway, and rises over the desk on scroll.
    const drift = still ? 0 : Math.sin(clock * 0.22) * 0.22;
    lean.x = follow(lean.x, still ? 0 : pointer.x, 3);
    lean.y = follow(lean.y, still ? 0 : pointer.y, 3);
    lean.focus = follow(lean.focus, still || clock === 0 ? 0 : NODES[active]![0] / 4, 2.4);
    camera.position.set(rest.x + drift + lean.x * 0.35 - lean.focus * 0.35 + scroll * 1.6, rest.y - lean.y * 0.2 + scroll * 2, rest.z - scroll * 1.4);
    camera.lookAt(target.x + lean.focus * 0.12, target.y - scroll * 0.7, target.z);
    camera.updateMatrixWorld();

    gateways.forEach((gateway, index) => {
      gateway.heat = follow(gateway.heat, index === active ? 1 : 0, 7);
      // A greeting wave along the arc, once.
      const wave = still ? 0 : Math.sin(Math.PI * MathUtils.clamp((clock - 0.2 - index * 0.09) / 0.9, 0, 1)) * 0.32;
      gateway.group.position.y = wave + gateway.heat * 0.1 + (still ? 0 : Math.sin(clock * 0.9 + index * 1.7) * 0.025);
      gateway.lid.position.y = 0.35 + gateway.heat * 0.13;
      gateway.lamp.color.lerpColors(colors.line, colors.signal, gateway.heat);
      gateway.seam.emissiveIntensity = gateway.heat * 0.9;
      inbound[index]!.light(gateway.heat, flow * (1 + (index % 3) * 0.12) + index * 0.37, story.stage === 0 && index === story.gateway && travel < 1 && !still ? travel : -1);
    });
    const [nodeX, , nodeZ] = NODES[active]!;
    pool.position.x = follow(pool.position.x, nodeX, 6);
    pool.position.z = follow(pool.position.z, nodeZ, 6);
    pool.material.opacity = 0.32 * presence;

    // Apart while the records differ, level once they match, and stuck partway when they do not.
    const settled = story.stage >= 2;
    gap = follow(gap, settled ? (story.flagged ? 0.55 : 0) : 1, 5);
    ledgers.forEach((ledger, index) => { ledger.position.x = (index ? 1 : -1) * LEDGER.apart * gap; });
    hub.position.y = still ? 0 : Math.sin(clock * 0.7) * 0.03;
    const checking = story.stage === 1 ? Math.sin(Math.PI * Math.min(elapsed, 1)) : 0;
    const matched = story.stage === 2 && !story.flagged ? Math.sin(Math.PI * Math.min(elapsed, 1)) : 0;
    spineMaterial.emissiveIntensity = 0.1 + checking * 0.3 + matched * 0.6;
    edge.emissiveIntensity = 0.1 + checking * 0.3 + matched * 0.8;
    ink.emissiveIntensity = matched * 0.7;
    glow.intensity = 1.2 + checking * 3 + matched * 5;
    hearth.material.opacity = (0.08 + checking * 0.06 + matched * 0.16) * presence;
    // The moment both ledgers agree, it travels out to every gateway on the orbit.
    const agrees = story.stage === 2 && !story.flagged && clock > 0;
    if (agrees && !agreed) { agreement.from = clock + 0.25; agreement.reach = ORBIT - 0.4; }
    agreed = agrees;
    spread(greeting, 1.1, 0.4);
    spread(agreement, 1.7, 0.4);

    payment.visible = (story.stage === 0 || story.stage === 3) && travel < 1;
    if (payment.visible) {
      (story.stage === 0 ? inbound[story.gateway]!.path : toMerchant.path).getPoint(travel, position);
      payment.position.copy(position).setY(position.y + 0.12);
    }
    lantern.position.copy(payment.position).setY(0.75);
    lantern.intensity = payment.visible && !still ? 3 * Math.sin(Math.PI * travel) : 0;
    difference.visible = story.flagged && settled;
    if (difference.visible) {
      toReview.path.getPoint(story.stage > 2 ? 1 : travel, position);
      difference.position.copy(position);
      if (story.stage > 2 || travel === 1) difference.position.set(REVIEW[0], 0.21, REVIEW[2]);
    }
    served = follow(served, story.stage === 3 && travel === 1 ? 1 : 0, 6);
    serverLamp.color.lerpColors(colors.line, colors.signal, served);
    toMerchant.light(story.stage === 3 ? 1 : served, flow * 0.7, story.stage === 3 && travel < 1 && !still ? travel : -1);
    toReview.light(difference.visible ? 1 : 0, flow * 0.6, difference.visible && story.stage === 2 && travel < 1 && !still ? travel : -1);

    for (let index = 0; index < traffic.count; index++) {
      const outbound = index % 6 === 5;
      const at = (index * 0.381 + clock * (outbound ? 0.3 : 0.16)) % 1;
      (outbound ? toMerchant : inbound[(index * 3) % inbound.length]!).path.getPoint(at, position);
      const size = still ? 1 : entrance * Math.min(1, at * 8, (1 - at) * 8);
      matrix.makeScale(size, size, size).setPosition(position.x, position.y + 0.05, position.z);
      traffic.setMatrixAt(index, matrix);
    }
    traffic.instanceMatrix.needsUpdate = true;

    renderer.render(scene, camera);
    labels.forEach((label, index) => {
      if (!label) return;
      position.copy(vector(LABEL_ANCHORS[index]!)).project(camera);
      label.style.setProperty("--at", placeLabel(index, Number((50 + position.x * 50).toFixed(2)), Number((50 - position.y * 50).toFixed(2))));
    });
    if (!ready) { ready = true; onReady(); }
  }

  function tick(now: number) {
    frame = 0;
    slow = now - last > 50 ? slow + 1 : 0;
    if (slow > MAX_SLOW_FRAMES) return onLost();
    const dt = Math.min((now - last) / 1000, 0.25);
    last = now;
    draw(dt);
    schedule();
  }
  function schedule() {
    if (frame || !compiled || !shown || !onScreen || document.hidden || (!moving && performance.now() > awakeUntil)) return;
    if (performance.now() - last > 200) last = performance.now();
    frame = requestAnimationFrame(tick);
  }
  /** While paused, only draw for as long as a change takes to settle. */
  function wake(ms = still ? 0 : 1600) { awakeUntil = performance.now() + Math.max(ms, 50); schedule(); }

  const resize = new ResizeObserver(() => {
    const { clientWidth: width, clientHeight: height } = host;
    if (!width || !height) return;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
    wake();
  });
  resize.observe(host);
  // Shaders are built off the main thread, so the page stays responsive until the scene is ready to fade in.
  void renderer.compileAsync(scene, camera).then(() => { compiled = true; wake(); }).catch(onLost);
  const visibility = new IntersectionObserver(([entry]) => { onScreen = entry?.isIntersecting ?? true; schedule(); });
  visibility.observe(host);
  const onPointer = (event: PointerEvent) => {
    if (still || !moving || event.pointerType === "touch") return;
    pointer.x = (event.clientX / innerWidth) * 2 - 1;
    pointer.y = (event.clientY / innerHeight) * 2 - 1;
  };
  addEventListener("pointermove", onPointer, { passive: true });
  const onScroll = () => { if (!still) wake(600); };
  const lost = (event: Event) => { event.preventDefault(); onLost(); };
  addEventListener("scroll", onScroll, { passive: true });
  document.addEventListener("visibilitychange", schedule);
  canvas.addEventListener("webglcontextlost", lost);

  return {
    show(nextStory, nextActive) {
      if (nextStory.stage !== story.stage || nextStory.gateway !== story.gateway) stageAt = clock;
      story = nextStory;
      if (nextActive !== active) {
        greeting.from = clock;
        greeting.reach = 1.5;
        greeting.mesh.position.set(NODES[nextActive]![0], 0.03, NODES[nextActive]![2]);
      }
      active = nextActive;
      shown = true;
      wake();
    },
    setMoving(value) { moving = value; wake(); },
    dispose() {
      cancelAnimationFrame(frame);
      onScreen = false;
      resize.disconnect();
      visibility.disconnect();
      removeEventListener("scroll", onScroll);
      removeEventListener("pointermove", onPointer);
      document.removeEventListener("visibilitychange", schedule);
      canvas.removeEventListener("webglcontextlost", lost);
      scene.traverse((object) => {
        if (!(object instanceof Mesh)) return;
        object.geometry.dispose();
        (object.material as Material).dispose();
      });
      traffic.dispose();
      fade.dispose();
      soft.dispose();
      environment.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}
