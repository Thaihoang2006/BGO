import * as THREE from '../../vendor/three.module.min.js';
import { OrbitControls } from '../../vendor/OrbitControls.js';

const HEX_SCALE = 2.0; // World radius of each hex
const TILE_HEIGHT = 0.28;
const LAND_TOP_Y = 0.37; // Flush with elevated top surface (TILE_HEIGHT + 0.04 + 0.09/2 = 0.365)
const WATER_TOP_Y = 0.04;

const TERRAIN_PALETTE = {
  wood:   { top: 0x246b38, rim: 0x9b7e56 },
  sheep:  { top: 0x7bc950, rim: 0xa88b62 },
  wheat:  { top: 0xe3b336, rim: 0xb6935a },
  brick:  { top: 0xb85234, rim: 0x9a6a4d },
  ore:    { top: 0x627082, rim: 0x7e766b },
  desert: { top: 0xdcc082, rim: 0xb4945e },
  gold:   { top: 0xd99b26, rim: 0xb8860b },
  fog:    { top: 0x525d6d, rim: 0x3b4453 },
  water:  { top: 0x0e6e9e, rim: 0x0b5882 },
};

const PROB_DOTS = {
  2: 1, 12: 1,
  3: 2, 11: 2,
  4: 3, 10: 3,
  5: 4, 9: 4,
  6: 5, 8: 5,
};

const PORT_LABELS = {
  '3:1': { title: '3:1', sub: 'Cảng Tự Do', color: '#f8fafc', bg: '#334155' },
  wood:  { title: '2:1', sub: '🪵 Gỗ', color: '#dcfce7', bg: '#166534' },
  brick: { title: '2:1', sub: '🧱 Gạch', color: '#ffedd5', bg: '#9a3412' },
  sheep: { title: '2:1', sub: '🐑 Cừu', color: '#ecfccb', bg: '#3f6212' },
  wheat: { title: '2:1', sub: '🌾 Lúa', color: '#fef9c3', bg: '#854d0e' },
  ore:   { title: '2:1', sub: '🪨 Quặng', color: '#e2e8f0', bg: '#475569' },
};

function seededRand(seed) {
  let s = Math.sin(seed) * 10000;
  return s - Math.floor(s);
}

/**
 * Interactive 3D Catan Board Renderer powered by Three.js
 */
export class CatanBoard3D {
  constructor(container, onPickTarget) {
    this.container = container;
    this.onPickTarget = onPickTarget;

    this.scene = new THREE.Scene();
    this.camera = null;
    this.renderer = null;
    this.controls = null;
    this.animFrameId = null;
    this.clock = new THREE.Clock();

    this.rootGroup = new THREE.Group();
    this.hexGroup = new THREE.Group();
    this.portsGroup = new THREE.Group();
    this.piecesGroup = new THREE.Group();
    this.figuresGroup = new THREE.Group();
    this.targetsGroup = new THREE.Group();
    this.diceGroup = new THREE.Group();

    this.rootGroup.add(this.hexGroup);
    this.rootGroup.add(this.portsGroup);
    this.rootGroup.add(this.piecesGroup);
    this.rootGroup.add(this.figuresGroup);
    this.rootGroup.add(this.targetsGroup);
    this.rootGroup.add(this.diceGroup);
    this.scene.add(this.rootGroup);

    this.textureCache = {};
    this.animatedProps = []; // { mesh, baseY, phase, kind }
    this.targetMeshes = [];  // clickable hologram meshes
    this.hoveredTarget = null;
    this.boardCenter = new THREE.Vector3(0, 0, 0);
    this.lastBoardSignature = null;
    this.oceanMesh = null;
    this.diceAnim = null;

    this.raycaster = new THREE.Raycaster();
    this.pointerDownPos = null;
    this.boundHandlers = {};

    this._initScene();
    this._bindEvents();
    this._animate();
  }

  _initScene() {
    const w = this.container.clientWidth || 800;
    const h = this.container.clientHeight || 560;

    // Warm sunset / ocean twilight sky background
    this.scene.background = new THREE.Color(0x0c1b2a);
    this.scene.fog = new THREE.FogExp2(0x0c1b2a, 0.012);

    this.camera = new THREE.PerspectiveCamera(42, w / h, 0.1, 180);
    this.camera.position.set(0, 18, 17);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setSize(w, h);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;

    this.container.innerHTML = '';
    this.container.appendChild(this.renderer.domElement);

    // Controls
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI * 0.44;
    this.controls.minPolarAngle = 0.15;
    this.controls.minDistance = 8;
    this.controls.maxDistance = 40;
    this.controls.enablePan = true;

    // Lighting
    const hemiLight = new THREE.HemisphereLight(0xffe6cc, 0x164e63, 0.9);
    this.scene.add(hemiLight);

    const sunLight = new THREE.DirectionalLight(0xfff1d6, 1.8);
    sunLight.position.set(14, 24, 12);
    sunLight.castShadow = true;
    sunLight.shadow.mapSize.width = 2048;
    sunLight.shadow.mapSize.height = 2048;
    sunLight.shadow.camera.near = 2;
    sunLight.shadow.camera.far = 65;
    const d = 18;
    sunLight.shadow.camera.left = -d;
    sunLight.shadow.camera.right = d;
    sunLight.shadow.camera.top = d;
    sunLight.shadow.camera.bottom = -d;
    sunLight.shadow.bias = -0.0005;
    this.scene.add(sunLight);

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.45);
    rimLight.position.set(-15, 10, -14);
    this.scene.add(rimLight);

    // Endless Deep Ocean Plane
    const oceanGeo = new THREE.CircleGeometry(75, 48);
    const oceanMat = new THREE.MeshStandardMaterial({
      color: 0x0a4b70,
      roughness: 0.25,
      metalness: 0.35,
    });
    this.oceanMesh = new THREE.Mesh(oceanGeo, oceanMat);
    this.oceanMesh.rotation.x = -Math.PI / 2;
    this.oceanMesh.position.y = -0.06;
    this.oceanMesh.receiveShadow = true;
    this.scene.add(this.oceanMesh);
  }

  _bindEvents() {
    const dom = this.renderer.domElement;

    this.boundHandlers.resize = () => {
      if (!this.container || !this.renderer || !this.camera) return;
      const w = this.container.clientWidth || 800;
      const h = this.container.clientHeight || 560;
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
    };
    window.addEventListener('resize', this.boundHandlers.resize);

    this.boundHandlers.pointerDown = (e) => {
      this.pointerDownPos = { x: e.clientX, y: e.clientY };
    };

    this.boundHandlers.pointerMove = (e) => {
      this._updateHover(e);
    };

    this.boundHandlers.pointerUp = (e) => {
      if (!this.pointerDownPos) return;
      const dx = e.clientX - this.pointerDownPos.x;
      const dy = e.clientY - this.pointerDownPos.y;
      this.pointerDownPos = null;
      // Ignore camera drags > 6px
      if (Math.hypot(dx, dy) > 6) return;

      const hit = this._pickTarget(e);
      if (hit && this.onPickTarget) {
        this.onPickTarget(hit.userData.targetInfo);
      }
    };

    dom.addEventListener('pointerdown', this.boundHandlers.pointerDown);
    dom.addEventListener('pointermove', this.boundHandlers.pointerMove);
    dom.addEventListener('pointerup', this.boundHandlers.pointerUp);
  }

  _pickTarget(e) {
    if (!this.targetMeshes.length) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    const hits = this.raycaster.intersectObjects(this.targetMeshes, false);
    return hits.length > 0 ? hits[0].object : null;
  }

  _updateHover(e) {
    const hit = this._pickTarget(e);
    if (this.hoveredTarget && this.hoveredTarget !== hit) {
      this.hoveredTarget.scale.setScalar(1);
      if (this.hoveredTarget.material) {
        this.hoveredTarget.material.emissiveIntensity = 0.7;
      }
      this.hoveredTarget = null;
    }
    if (hit) {
      this.hoveredTarget = hit;
      hit.scale.setScalar(1.22);
      if (hit.material) {
        hit.material.emissiveIntensity = 1.4;
      }
      this.renderer.domElement.style.cursor = 'pointer';
    } else {
      this.renderer.domElement.style.cursor = 'grab';
    }
  }

  // Camera Preset Helpers
  setCameraPreset(preset) {
    const c = this.boardCenter;
    const focus = new THREE.Vector3(c.x, 0, c.z + 2.0);
    if (preset === 'top') {
      this.camera.position.set(c.x, 26, c.z + 2.5);
      this.controls.target.copy(c);
    } else if (preset === 'rotate_left') {
      const offset = this.camera.position.clone().sub(this.controls.target);
      offset.applyAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 4);
      this.camera.position.copy(this.controls.target).add(offset);
    } else if (preset === 'rotate_right') {
      const offset = this.camera.position.clone().sub(this.controls.target);
      offset.applyAxisAngle(new THREE.Vector3(0, 1, 0), -Math.PI / 4);
      this.camera.position.copy(this.controls.target).add(offset);
    } else {
      // default isometric 3D tabletop angle (keeps entire island + bottom ports clear above dice tray)
      this.camera.position.set(c.x, 18.8, c.z + 18.5);
      this.controls.target.copy(focus);
    }
    this.controls.update();
  }

  // ------------------------------------------------------------------
  // Sync Full Game State -> 3D Meshes
  // ------------------------------------------------------------------

  syncState(gameState) {
    if (!gameState || !gameState.hexes) return;

    // Compute board center once (useful for Big Island & Seafarers offset)
    const hexList = Object.values(gameState.hexes);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    hexList.forEach(h => {
      const wx = h.cx * HEX_SCALE;
      const wz = h.cz * HEX_SCALE;
      if (wx < minX) minX = wx;
      if (wx > maxX) maxX = wx;
      if (wz < minZ) minZ = wz;
      if (wz > maxZ) maxZ = wz;
    });
    const cx = (minX + maxX) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    const centerChanged = Math.hypot(cx - this.boardCenter.x, cz - this.boardCenter.z) > 0.1;
    this.boardCenter.set(cx, 0, cz);
    if (centerChanged) {
      this.setCameraPreset('reset');
    }

    // Build terrain signature (rebuilds static terrain if map changed or fog flipped)
    const sig = hexList.map(h => `${h.key}:${h.terrain}:${h.fog}:${h.number}`).join('|')
      + `|dice:${gameState.last_dice?.total || ''}|rob:${gameState.robber_hex || ''}`;

    if (sig !== this.lastBoardSignature) {
      this.lastBoardSignature = sig;
      this._rebuildTerrainAndPorts(gameState);
    }

    this._rebuildPlayerPieces(gameState);
    this._rebuildFigures(gameState);
  }

  _clearGroup(group) {
    while (group.children.length > 0) {
      const child = group.children[0];
      group.remove(child);
      if (child.geometry) child.geometry.dispose();
    }
  }

  _rebuildTerrainAndPorts(state) {
    this._clearGroup(this.hexGroup);
    this._clearGroup(this.portsGroup);
    this.animatedProps = [];

    const lastRoll = state.last_dice?.total;
    const robberHex = state.robber_hex;
    const isSeafarers = Boolean(state.settings?.seafarers);

    for (const h of Object.values(state.hexes)) {
      const wx = h.cx * HEX_SCALE;
      const wz = h.cz * HEX_SCALE;
      const terrain = h.fog ? 'fog' : h.terrain;
      const pal = TERRAIN_PALETTE[terrain] || TERRAIN_PALETTE.water;

      const tileGroup = new THREE.Group();
      tileGroup.position.set(wx, 0, wz);

      if (h.is_water) {
        // Water hex tile
        const wGeo = new THREE.CylinderGeometry(HEX_SCALE * 0.96, HEX_SCALE * 0.98, 0.08, 6);
        const wMat = new THREE.MeshStandardMaterial({
          color: pal.top,
          roughness: 0.22,
          metalness: 0.3,
          transparent: true,
          opacity: isSeafarers ? 0.72 : 0.42,
        });
        const wMesh = new THREE.Mesh(wGeo, wMat);
        wMesh.position.y = 0;
        wMesh.receiveShadow = true;
        tileGroup.add(wMesh);

        if (isSeafarers) {
          // Thin crisp ring guide for naval lanes
          const edgesGeo = new THREE.EdgesGeometry(wGeo);
          const lineMat = new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.3 });
          tileGroup.add(new THREE.LineSegments(edgesGeo, lineMat));
        }
      } else {
        // Sandy bevel frame rim
        const rimGeo = new THREE.CylinderGeometry(HEX_SCALE * 0.98, HEX_SCALE * 1.0, TILE_HEIGHT, 6);
        const rimMat = new THREE.MeshStandardMaterial({ color: pal.rim, roughness: 0.8 });
        const rimMesh = new THREE.Mesh(rimGeo, rimMat);
        rimMesh.position.y = TILE_HEIGHT * 0.5;
        rimMesh.receiveShadow = true;
        rimMesh.castShadow = true;
        tileGroup.add(rimMesh);

        // Elevated sculpted top surface
        const topGeo = new THREE.CylinderGeometry(HEX_SCALE * 0.90, HEX_SCALE * 0.95, 0.09, 6);
        const topMat = new THREE.MeshStandardMaterial({ color: pal.top, roughness: 0.75 });
        const topMesh = new THREE.Mesh(topGeo, topMat);
        topMesh.position.y = TILE_HEIGHT + 0.04;
        topMesh.receiveShadow = true;
        topMesh.castShadow = true;
        tileGroup.add(topMesh);

        // Procedural 3D Props on top!
        this._decorateTerrainTile(tileGroup, h, terrain);

        // Number Token Disc
        if (h.number && !h.fog) {
          const isHotRoll = lastRoll && h.number === lastRoll && h.key !== robberHex;
          this._addNumberDisc(tileGroup, h.number, isHotRoll);
        }
      }

      this.hexGroup.add(tileGroup);
    }

    // Build Harbors / Ports
    for (const port of state.ports || []) {
      this._addPort3D(port);
    }
  }

  _decorateTerrainTile(group, h, terrain) {
    const seedBase = (h.q * 73 + h.r * 139) + 1000;
    const baseY = LAND_TOP_Y;

    if (terrain === 'wood') {
      // 6 layered pine trees arranged around center clearing
      const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5c3a21, roughness: 0.9 });
      const leafMat1 = new THREE.MeshStandardMaterial({ color: 0x14532d, roughness: 0.7 });
      const leafMat2 = new THREE.MeshStandardMaterial({ color: 0x166534, roughness: 0.7 });

      for (let i = 0; i < 6; i++) {
        const angle = (i / 6) * Math.PI * 2 + seededRand(seedBase + i) * 0.5;
        const dist = 0.85 + seededRand(seedBase + i * 3) * 0.48;
        const tx = Math.cos(angle) * dist;
        const tz = Math.sin(angle) * dist;
        const sc = 0.75 + seededRand(seedBase + i * 7) * 0.45;

        const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.06 * sc, 0.08 * sc, 0.28 * sc, 6), trunkMat);
        trunk.position.set(tx, baseY + 0.14 * sc, tz);
        trunk.castShadow = true;
        group.add(trunk);

        const c1 = new THREE.Mesh(new THREE.ConeGeometry(0.28 * sc, 0.52 * sc, 6), leafMat1);
        c1.position.set(tx, baseY + 0.42 * sc, tz);
        c1.castShadow = true;
        group.add(c1);

        const c2 = new THREE.Mesh(new THREE.ConeGeometry(0.20 * sc, 0.42 * sc, 6), leafMat2);
        c2.position.set(tx, baseY + 0.68 * sc, tz);
        c2.castShadow = true;
        group.add(c2);
      }
    } else if (terrain === 'sheep') {
      // Cute 3D fluffy sheep + white fence posts
      const woolMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.9 });
      const faceMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.8 });
      for (let i = 0; i < 3; i++) {
        const ang = (i * 2.1) + seededRand(seedBase + i) * 0.6;
        const dist = 0.85 + (i % 2) * 0.3;
        const sx = Math.cos(ang) * dist;
        const sz = Math.sin(ang) * dist;

        const sheep = new THREE.Group();
        sheep.position.set(sx, baseY, sz);
        sheep.rotation.y = ang + 1.2;

        const body = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), woolMat);
        body.scale.set(1.3, 0.95, 1.0);
        body.position.y = 0.17;
        body.castShadow = true;
        sheep.add(body);

        const head = new THREE.Mesh(new THREE.SphereGeometry(0.085, 8, 8), faceMat);
        head.position.set(0.19, 0.21, 0);
        head.castShadow = true;
        sheep.add(head);

        group.add(sheep);
      }
    } else if (terrain === 'wheat') {
      // Golden hay bales & tiny red farmhouse
      const hayMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.85 });
      for (let i = 0; i < 4; i++) {
        const ang = (i / 4) * Math.PI * 2 + 0.4;
        const dist = 0.95;
        const bale = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.26, 8), hayMat);
        bale.rotation.z = Math.PI / 2;
        bale.rotation.y = ang;
        bale.position.set(Math.cos(ang) * dist, baseY + 0.13, Math.sin(ang) * dist);
        bale.castShadow = true;
        group.add(bale);
      }
      // Mini farm barn
      const barnBody = new THREE.Mesh(
        new THREE.BoxGeometry(0.28, 0.22, 0.24),
        new THREE.MeshStandardMaterial({ color: 0xb91c1c, roughness: 0.7 })
      );
      barnBody.position.set(-1.05, baseY + 0.11, -0.45);
      barnBody.castShadow = true;
      group.add(barnBody);

      const barnRoof = new THREE.Mesh(
        new THREE.ConeGeometry(0.22, 0.16, 4),
        new THREE.MeshStandardMaterial({ color: 0x78350f, roughness: 0.8 })
      );
      barnRoof.rotation.y = Math.PI / 4;
      barnRoof.position.set(-1.05, baseY + 0.29, -0.45);
      group.add(barnRoof);
    } else if (terrain === 'brick') {
      // Clay terraces + brick stacks
      const clayMat = new THREE.MeshStandardMaterial({ color: 0x9a3412, roughness: 0.85 });
      const brickMat = new THREE.MeshStandardMaterial({ color: 0xea580c, roughness: 0.65 });
      const rock = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.58, 0.34, 6), clayMat);
      rock.position.set(-0.9, baseY + 0.17, -0.5);
      rock.castShadow = true;
      group.add(rock);

      for (let i = 0; i < 4; i++) {
        const stack = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.14, 0.16), brickMat);
        stack.position.set(0.85 + (i % 2) * 0.3, baseY + 0.07 + Math.floor(i / 2) * 0.14, 0.45);
        stack.rotation.y = 0.3;
        stack.castShadow = true;
        group.add(stack);
      }
    } else if (terrain === 'ore') {
      // Craggy Mountain Peaks with snow caps + glowing crystal shards
      const rockMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.85, flatShading: true });
      const snowMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.5, flatShading: true });
      const crystalMat = new THREE.MeshStandardMaterial({
        color: 0x38bdf8, emissive: 0x0284c7, emissiveIntensity: 0.5, roughness: 0.2, metalness: 0.6
      });

      const peaks = [
        { x: -0.82, z: -0.55, r: 0.52, h: 1.05 },
        { x: 0.88, z: -0.45, r: 0.42, h: 0.85 },
        { x: 0.0, z: -1.05, r: 0.38, h: 0.72 },
      ];
      peaks.forEach(pk => {
        const mtn = new THREE.Mesh(new THREE.ConeGeometry(pk.r, pk.h, 5), rockMat);
        mtn.position.set(pk.x, baseY + pk.h * 0.5 - 0.05, pk.z);
        mtn.rotation.y = pk.x * 2;
        mtn.castShadow = true;
        mtn.receiveShadow = true;
        group.add(mtn);

        const cap = new THREE.Mesh(new THREE.ConeGeometry(pk.r * 0.36, pk.h * 0.35, 5), snowMat);
        cap.position.set(pk.x, baseY + pk.h * 0.83 - 0.04, pk.z);
        cap.rotation.y = pk.x * 2;
        group.add(cap);
      });

      // Ore crystal jutting out
      const crys = new THREE.Mesh(new THREE.OctahedronGeometry(0.18, 0), crystalMat);
      crys.position.set(0.75, baseY + 0.18, 0.75);
      crys.scale.set(0.8, 1.4, 0.8);
      group.add(crys);
    } else if (terrain === 'desert') {
      // Sculpted dune + Saguaro cacti
      const duneMat = new THREE.MeshStandardMaterial({ color: 0xe7ca8b, roughness: 0.9 });
      const dune = new THREE.Mesh(new THREE.SphereGeometry(0.55, 10, 6), duneMat);
      dune.scale.set(1.4, 0.4, 1.0);
      dune.position.set(-0.65, baseY + 0.02, -0.55);
      group.add(dune);

      const cactusMat = new THREE.MeshStandardMaterial({ color: 0x3f8f4e, roughness: 0.7 });
      const cTrunk = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 0.45, 7), cactusMat);
      cTrunk.position.set(0.88, baseY + 0.22, 0.65);
      cTrunk.castShadow = true;
      group.add(cTrunk);
    } else if (terrain === 'gold') {
      // River canyon + glistening metallic 3D Gold Nuggets!
      const river = new THREE.Mesh(
        new THREE.BoxGeometry(2.8, 0.05, 0.34),
        new THREE.MeshStandardMaterial({ color: 0x0ea5e9, roughness: 0.15, metalness: 0.5 })
      );
      river.position.set(0, baseY + 0.02, 0);
      river.rotation.y = 0.5;
      group.add(river);

      const goldMat = new THREE.MeshStandardMaterial({
        color: 0xfacc15, emissive: 0xb45309, emissiveIntensity: 0.45, metalness: 0.85, roughness: 0.18
      });
      for (let i = 0; i < 4; i++) {
        const ang = (i / 4) * Math.PI * 2 + 0.3;
        const nug = new THREE.Mesh(new THREE.DodecahedronGeometry(0.2, 0), goldMat);
        nug.position.set(Math.cos(ang) * 0.95, baseY + 0.16, Math.sin(ang) * 0.95);
        nug.castShadow = true;
        group.add(nug);
        this.animatedProps.push({ mesh: nug, baseY: baseY + 0.16, phase: i * 1.3, kind: 'spin' });
      }
    } else if (terrain === 'fog') {
      // Swirling mystery fog clouds + floating '?' badge
      const cloudMat = new THREE.MeshStandardMaterial({
        color: 0xe2e8f0, transparent: true, opacity: 0.82, roughness: 0.9
      });
      for (let i = 0; i < 5; i++) {
        const ang = (i / 5) * Math.PI * 2;
        const rDist = i === 0 ? 0 : 0.72;
        const puff = new THREE.Mesh(new THREE.SphereGeometry(0.45, 10, 8), cloudMat);
        puff.scale.set(1.2, 0.65, 1.0);
        const py = baseY + 0.32 + (i % 2) * 0.12;
        puff.position.set(Math.cos(ang) * rDist, py, Math.sin(ang) * rDist);
        group.add(puff);
        this.animatedProps.push({ mesh: puff, baseY: py, phase: i * 1.1, kind: 'bob' });
      }
      const qSprite = this._createSpriteBadge('?', 'Khám phá', '#fef08a', '#1e293b', 0.9);
      qSprite.position.set(0, baseY + 1.0, 0);
      group.add(qSprite);
    }
  }

  _addNumberDisc(group, number, isHotRoll) {
    const discMat = new THREE.MeshStandardMaterial({
      color: isHotRoll ? 0xfef08a : 0xfdf6e3,
      roughness: 0.5,
      emissive: isHotRoll ? 0xd97706 : 0x000000,
      emissiveIntensity: isHotRoll ? 0.55 : 0,
    });
    const topTex = this._getNumberTexture(number);
    const faceMat = new THREE.MeshStandardMaterial({
      map: topTex,
      roughness: 0.45,
      emissive: isHotRoll ? 0xf59e0b : 0x000000,
      emissiveIntensity: isHotRoll ? 0.35 : 0,
    });

    const discGeo = new THREE.CylinderGeometry(0.50, 0.54, 0.11, 24);
    const disc = new THREE.Mesh(discGeo, [discMat, faceMat, discMat]);
    disc.position.y = LAND_TOP_Y + 0.06;
    disc.rotation.y = 0; // Face text upright toward camera
    disc.castShadow = true;
    disc.receiveShadow = true;
    group.add(disc);

    if (isHotRoll) {
      const haloGeo = new THREE.RingGeometry(0.56, 0.68, 24);
      const haloMat = new THREE.MeshBasicMaterial({
        color: 0xfacc15, side: THREE.DoubleSide, transparent: true, opacity: 0.85
      });
      const halo = new THREE.Mesh(haloGeo, haloMat);
      halo.rotation.x = -Math.PI / 2;
      halo.position.y = LAND_TOP_Y + 0.02;
      group.add(halo);
      this.animatedProps.push({ mesh: halo, baseY: LAND_TOP_Y + 0.02, phase: 0, kind: 'pulse' });
    }
  }

  _getNumberTexture(num) {
    const key = `num_${num}`;
    if (this.textureCache[key]) return this.textureCache[key];

    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext('2d');

    // Cream wood chip circle
    ctx.fillStyle = '#fef6e4';
    ctx.fillRect(0, 0, 256, 256);

    ctx.beginPath();
    ctx.arc(128, 128, 114, 0, Math.PI * 2);
    ctx.strokeStyle = '#c8a870';
    ctx.lineWidth = 10;
    ctx.stroke();

    const isRed = (num === 6 || num === 8);
    ctx.fillStyle = isRed ? '#dc2626' : '#1e293b';
    ctx.font = 'bold 116px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(num), 128, 118);

    // Probability dots
    const dots = PROB_DOTS[num] || 1;
    const dotR = 7;
    const gap = 22;
    const startX = 128 - ((dots - 1) * gap) / 2;
    for (let i = 0; i < dots; i++) {
      ctx.beginPath();
      ctx.arc(startX + i * gap, 192, dotR, 0, Math.PI * 2);
      ctx.fill();
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    this.textureCache[key] = tex;
    return tex;
  }

  _addPort3D(port) {
    const px = port.x * HEX_SCALE;
    const pz = port.z * HEX_SCALE;
    const mx = port.mx * HEX_SCALE;
    const mz = port.mz * HEX_SCALE;

    const pGroup = new THREE.Group();
    const dx = px - mx;
    const dz = pz - mz;
    const len = Math.hypot(dx, dz) || 1;
    const angle = Math.atan2(dx, dz);

    // Wooden pier from coastline edge midpoint toward water
    const pierGeo = new THREE.BoxGeometry(0.32, 0.08, len * 0.72);
    const pierMat = new THREE.MeshStandardMaterial({ color: 0x8b5a2b, roughness: 0.85 });
    const pier = new THREE.Mesh(pierGeo, pierMat);
    pier.position.set(mx + dx * 0.35, 0.16, mz + dz * 0.35);
    pier.rotation.y = angle;
    pier.castShadow = true;
    pGroup.add(pier);

    // Cute mini cargo boat
    const boat = new THREE.Group();
    boat.position.set(px, 0.12, pz);
    boat.rotation.y = angle + Math.PI * 0.35;

    const hull = new THREE.Mesh(
      new THREE.BoxGeometry(0.34, 0.16, 0.62),
      new THREE.MeshStandardMaterial({ color: 0x6b3e18, roughness: 0.8 })
    );
    hull.castShadow = true;
    boat.add(hull);

    const mast = new THREE.Mesh(
      new THREE.CylinderGeometry(0.025, 0.025, 0.55, 6),
      new THREE.MeshStandardMaterial({ color: 0x451a03 })
    );
    mast.position.y = 0.3;
    boat.add(mast);

    const sail = new THREE.Mesh(
      new THREE.ConeGeometry(0.24, 0.44, 3),
      new THREE.MeshStandardMaterial({ color: 0xfffbeb, roughness: 0.6 })
    );
    sail.position.y = 0.34;
    sail.scale.set(0.2, 1, 1.3);
    boat.add(sail);

    pGroup.add(boat);
    this.animatedProps.push({ mesh: boat, baseY: 0.12, phase: px + pz, kind: 'bob' });

    // Floating crisp Harbor Badge
    const cfg = PORT_LABELS[port.type] || PORT_LABELS['3:1'];
    const sprite = this._createSpriteBadge(cfg.title, cfg.sub, cfg.color, cfg.bg, 1.05);
    sprite.position.set(px, 1.05, pz);
    pGroup.add(sprite);

    this.portsGroup.add(pGroup);
  }

  _createSpriteBadge(title, sub, textColor, bgColor, scaleFactor = 1.0) {
    const key = `badge_${title}_${sub}_${bgColor}`;
    let tex = this.textureCache[key];
    if (!tex) {
      const canvas = document.createElement('canvas');
      canvas.width = 256;
      canvas.height = 128;
      const ctx = canvas.getContext('2d');

      ctx.fillStyle = bgColor;
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(8, 8, 240, 112, 24);
      } else {
        ctx.rect(8, 8, 240, 112);
      }
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.8)';
      ctx.lineWidth = 6;
      ctx.stroke();

      ctx.fillStyle = textColor;
      ctx.font = 'bold 46px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(title, 128, 56);

      ctx.font = 'bold 30px system-ui, sans-serif';
      ctx.fillText(sub, 128, 98);

      tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      this.textureCache[key] = tex;
    }
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: true });
    const sp = new THREE.Sprite(mat);
    sp.scale.set(1.5 * scaleFactor, 0.75 * scaleFactor, 1);
    return sp;
  }

  // ------------------------------------------------------------------
  // Player Buildings (Roads, Ships, Settlements, Cities) & Figures
  // ------------------------------------------------------------------

  _rebuildPlayerPieces(state) {
    this._clearGroup(this.piecesGroup);
    const players = state.players || [];
    const colorMap = {};
    players.forEach(p => {
      colorMap[p.player_index] = p.color || '#FF9966';
    });

    const vertices = state.vertices || {};
    const edges = state.edges || {};

    // Render Edges (Roads & Ships)
    for (const e of Object.values(edges)) {
      if (e.owner === null || e.owner === undefined) continue;
      const v1 = vertices[e.v1];
      const v2 = vertices[e.v2];
      if (!v1 || !v2) continue;

      const x1 = v1.x * HEX_SCALE, z1 = v1.z * HEX_SCALE;
      const x2 = v2.x * HEX_SCALE, z2 = v2.z * HEX_SCALE;
      const mx = (x1 + x2) * 0.5, mz = (z1 + z2) * 0.5;
      const len = Math.hypot(x2 - x1, z2 - z1);
      const angle = Math.atan2(x2 - x1, z2 - z1);
      const pColor = new THREE.Color(colorMap[e.owner] || '#FF9966');

      if (e.kind === 'ship') {
        const shipGroup = new THREE.Group();
        shipGroup.position.set(mx, WATER_TOP_Y + 0.12, mz);
        shipGroup.rotation.y = angle;

        const hullMat = new THREE.MeshStandardMaterial({ color: 0x5c3415, roughness: 0.8 });
        const sailMat = new THREE.MeshStandardMaterial({ color: pColor, roughness: 0.45 });

        const hull = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.16, len * 0.56), hullMat);
        hull.castShadow = true;
        shipGroup.add(hull);

        const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.65, 6), hullMat);
        mast.position.y = 0.34;
        shipGroup.add(mast);

        const sail = new THREE.Mesh(new THREE.ConeGeometry(0.26, 0.52, 3), sailMat);
        sail.scale.set(0.18, 1, 1.35);
        sail.position.y = 0.4;
        sail.castShadow = true;
        shipGroup.add(sail);

        this.piecesGroup.add(shipGroup);
      } else {
        // Beveled 3D Wooden Road Beam
        const roadMat = new THREE.MeshStandardMaterial({ color: pColor, roughness: 0.4, metalness: 0.1 });
        const trimMat = new THREE.MeshStandardMaterial({ color: 0x1e1b24, roughness: 0.7 });

        const trim = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.08, len * 0.68), trimMat);
        trim.position.set(mx, LAND_TOP_Y + 0.04, mz);
        trim.rotation.y = angle;
        this.piecesGroup.add(trim);

        const road = new THREE.Mesh(new THREE.BoxGeometry(0.20, 0.13, len * 0.62), roadMat);
        road.position.set(mx, LAND_TOP_Y + 0.09, mz);
        road.rotation.y = angle;
        road.castShadow = true;
        road.receiveShadow = true;
        this.piecesGroup.add(road);
      }
    }

    // Render Vertices (Settlements & Cities)
    for (const v of Object.values(vertices)) {
      if (v.owner === null || v.owner === undefined || !v.building) continue;
      const vx = v.x * HEX_SCALE;
      const vz = v.z * HEX_SCALE;
      const pColor = new THREE.Color(colorMap[v.owner] || '#FF9966');

      const mat = new THREE.MeshStandardMaterial({ color: pColor, roughness: 0.35, metalness: 0.12 });
      const darkTrim = new THREE.MeshStandardMaterial({ color: 0x18131d, roughness: 0.7 });

      const house = new THREE.Group();
      house.position.set(vx, LAND_TOP_Y, vz);

      // Dark base pedestal for strong board contrast
      const pad = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.36, 0.07, 12), darkTrim);
      pad.position.y = 0.035;
      house.add(pad);

      if (v.building === 'settlement') {
        const body = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.28, 0.34), mat);
        body.position.y = 0.20;
        body.castShadow = true;
        house.add(body);

        const roof = new THREE.Mesh(new THREE.ConeGeometry(0.30, 0.24, 4), mat);
        roof.rotation.y = Math.PI / 4;
        roof.position.y = 0.45;
        roof.castShadow = true;
        house.add(roof);
      } else if (v.building === 'city') {
        // Cathedral / Castle Keep shape
        const base = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.28, 0.36), mat);
        base.position.set(-0.04, 0.20, 0);
        base.castShadow = true;
        house.add(base);

        const tower = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.56, 0.36), mat);
        tower.position.set(0.10, 0.34, 0);
        tower.castShadow = true;
        house.add(tower);

        const spire = new THREE.Mesh(new THREE.ConeGeometry(0.24, 0.26, 4), mat);
        spire.rotation.y = Math.PI / 4;
        spire.position.set(0.10, 0.74, 0);
        spire.castShadow = true;
        house.add(spire);
      }

      this.piecesGroup.add(house);
    }
  }

  _rebuildFigures(state) {
    this._clearGroup(this.figuresGroup);

    // 1. Robber Figure
    if (state.robber_hex && state.hexes[state.robber_hex]) {
      const h = state.hexes[state.robber_hex];
      const rx = h.cx * HEX_SCALE + 0.55; // Slight offset so number token stays legible!
      const rz = h.cz * HEX_SCALE + 0.45;

      const robber = new THREE.Group();
      robber.position.set(rx, LAND_TOP_Y, rz);

      const darkMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.4, metalness: 0.3 });
      const glowMat = new THREE.MeshStandardMaterial({
        color: 0xef4444, emissive: 0xdc2626, emissiveIntensity: 0.8
      });

      const base = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.28, 0.14, 16), darkMat);
      base.position.y = 0.07;
      robber.add(base);

      const torso = new THREE.Mesh(new THREE.ConeGeometry(0.24, 0.65, 16), darkMat);
      torso.position.y = 0.42;
      torso.castShadow = true;
      robber.add(torso);

      const head = new THREE.Mesh(new THREE.SphereGeometry(0.17, 14, 12), darkMat);
      head.position.y = 0.78;
      head.castShadow = true;
      robber.add(head);

      const warningRing = new THREE.Mesh(new THREE.RingGeometry(0.32, 0.38, 20), glowMat);
      warningRing.rotation.x = -Math.PI / 2;
      warningRing.position.y = 0.03;
      robber.add(warningRing);

      this.figuresGroup.add(robber);
    }

    // 2. Pirate Ship Figure (Seafarers)
    if (state.pirate_hex && state.hexes[state.pirate_hex]) {
      const ph = state.hexes[state.pirate_hex];
      const pirate = new THREE.Group();
      pirate.position.set(ph.cx * HEX_SCALE, WATER_TOP_Y + 0.16, ph.cz * HEX_SCALE);

      const blackMat = new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.5 });
      const redMat = new THREE.MeshStandardMaterial({ color: 0xb91c1c, emissive: 0x7f1d1d, emissiveIntensity: 0.4 });

      const hull = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.24, 0.95), blackMat);
      hull.castShadow = true;
      pirate.add(hull);

      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.9, 6), blackMat);
      mast.position.y = 0.48;
      pirate.add(mast);

      const sail = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.45, 0.05), blackMat);
      sail.position.y = 0.58;
      sail.castShadow = true;
      pirate.add(sail);

      const flag = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.14, 0.03), redMat);
      flag.position.set(0.12, 0.92, 0);
      pirate.add(flag);

      this.figuresGroup.add(pirate);
    }
  }

  // ------------------------------------------------------------------
  // Interactive Placement Holograms (Vertices, Edges, Hexes)
  // ------------------------------------------------------------------

  setInteractiveTargets(modeType, targetList, gameState) {
    this._clearGroup(this.targetsGroup);
    this.targetMeshes = [];
    this.hoveredTarget = null;

    if (!modeType || !targetList || !targetList.length || !gameState) return;

    const vertices = gameState.vertices || {};
    const edges = gameState.edges || {};
    const hexes = gameState.hexes || {};

    if (modeType === 'vertex') {
      const geo = new THREE.CylinderGeometry(0.28, 0.28, 0.32, 16);
      for (const vid of targetList) {
        const v = vertices[vid];
        if (!v) continue;
        const mat = new THREE.MeshStandardMaterial({
          color: 0x38bdf8, emissive: 0x0ea5e9, emissiveIntensity: 0.8,
          transparent: true, opacity: 0.85,
        });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.position.set(v.x * HEX_SCALE, LAND_TOP_Y + 0.26, v.z * HEX_SCALE);
        mesh.userData.targetInfo = { type: 'vertex', id: vid };
        this.targetsGroup.add(mesh);
        this.targetMeshes.push(mesh);
      }
    } else if (modeType === 'edge' || modeType === 'ship_source' || modeType === 'ship_dest') {
      const colorHex = modeType === 'ship_source' ? 0xfacc15 : 0x2dd4bf;
      const emissiveHex = modeType === 'ship_source' ? 0xd97706 : 0x0d9488;
      for (const eid of targetList) {
        const e = edges[eid];
        if (!e) continue;
        const v1 = vertices[e.v1], v2 = vertices[e.v2];
        if (!v1 || !v2) continue;

        const x1 = v1.x * HEX_SCALE, z1 = v1.z * HEX_SCALE;
        const x2 = v2.x * HEX_SCALE, z2 = v2.z * HEX_SCALE;
        const len = Math.hypot(x2 - x1, z2 - z1);
        const angle = Math.atan2(x2 - x1, z2 - z1);

        const geo = new THREE.BoxGeometry(0.28, 0.26, len * 0.64);
        const mat = new THREE.MeshStandardMaterial({
          color: colorHex, emissive: emissiveHex, emissiveIntensity: 0.8,
          transparent: true, opacity: 0.82,
        });
        const mesh = new THREE.Mesh(geo, mat);
        const yPos = e.is_water && !e.is_land ? WATER_TOP_Y + 0.26 : LAND_TOP_Y + 0.18;
        mesh.position.set((x1 + x2) * 0.5, yPos, (z1 + z2) * 0.5);
        mesh.rotation.y = angle;
        mesh.userData.targetInfo = { type: modeType, id: eid, is_water: e.is_water, is_land: e.is_land };
        this.targetsGroup.add(mesh);
        this.targetMeshes.push(mesh);
      }
    } else if (modeType === 'hex') {
      const geo = new THREE.CylinderGeometry(HEX_SCALE * 0.82, HEX_SCALE * 0.82, 0.22, 6);
      for (const hk of targetList) {
        const h = hexes[hk];
        if (!h) continue;
        const mat = new THREE.MeshStandardMaterial({
          color: h.is_water ? 0xef4444 : 0xf97316,
          emissive: 0xdc2626,
          emissiveIntensity: 0.7,
          transparent: true,
          opacity: 0.55,
        });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.position.set(h.cx * HEX_SCALE, h.is_water ? WATER_TOP_Y + 0.15 : LAND_TOP_Y + 0.12, h.cz * HEX_SCALE);
        mesh.userData.targetInfo = { type: 'hex', id: hk, is_water: h.is_water };
        this.targetsGroup.add(mesh);
        this.targetMeshes.push(mesh);
      }
    }
  }

  _animate() {
    this.animFrameId = requestAnimationFrame(() => this._animate());
    const t = this.clock.getElapsedTime();

    // Gently float/pulse animated props & target holograms
    for (const item of this.animatedProps) {
      if (item.kind === 'bob') {
        item.mesh.position.y = item.baseY + Math.sin(t * 2.1 + item.phase) * 0.05;
      } else if (item.kind === 'spin') {
        item.mesh.rotation.y = t * 1.1 + item.phase;
      } else if (item.kind === 'pulse') {
        const sc = 1 + Math.sin(t * 4) * 0.08;
        item.mesh.scale.set(sc, sc, 1);
      }
    }

    for (const m of this.targetMeshes) {
      if (m !== this.hoveredTarget) {
        const pulse = 0.75 + Math.sin(t * 4.5) * 0.25;
        if (m.material) m.material.opacity = pulse;
      }
    }

    this._updateDiceAnimation();

    if (this.controls) this.controls.update();
    if (this.renderer && this.scene && this.camera) {
      this.renderer.render(this.scene, this.camera);
    }
  }

  // ------------------------------------------------------------------
  // 3D Physics-Arc Tumbling Dice Roll Effect
  // ------------------------------------------------------------------

  _getDieFaceTexture(faceNum) {
    const key = `die_${faceNum}`;
    if (this.textureCache[key]) return this.textureCache[key];

    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext('2d');

    // Warm ivory glossy background
    ctx.fillStyle = '#fffdf7';
    ctx.fillRect(0, 0, 256, 256);

    // Subtle inset rounded border
    ctx.strokeStyle = '#d6cfc2';
    ctx.lineWidth = 12;
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(12, 12, 232, 232, 34);
    } else {
      ctx.rect(12, 12, 232, 232);
    }
    ctx.stroke();

    // Standard pip positions (normalized 0..256)
    const pipsMap = {
      1: [[128, 128]],
      2: [[74, 74], [182, 182]],
      3: [[74, 74], [128, 128], [182, 182]],
      4: [[74, 74], [182, 74], [74, 182], [182, 182]],
      5: [[74, 74], [182, 74], [128, 128], [74, 182], [182, 182]],
      6: [[74, 64], [182, 64], [74, 128], [182, 128], [74, 192], [182, 192]],
    };

    const isRed = (faceNum === 1 || faceNum === 4);
    ctx.fillStyle = isRed ? '#dc2626' : '#0f172a';
    const pipR = faceNum === 1 ? 34 : 21;

    for (const [px, py] of pipsMap[faceNum] || []) {
      ctx.beginPath();
      ctx.arc(px, py, pipR, 0, Math.PI * 2);
      ctx.fill();
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    this.textureCache[key] = tex;
    return tex;
  }

  _create3DDieMesh() {
    // BoxGeometry material slots: 0:+X(3), 1:-X(4), 2:+Y(1), 3:-Y(6), 4:+Z(2), 5:-Z(5)
    const faceOrder = [3, 4, 1, 6, 2, 5];
    const mats = faceOrder.map(n => new THREE.MeshStandardMaterial({
      map: this._getDieFaceTexture(n),
      roughness: 0.25,
      metalness: 0.05,
    }));
    const die = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.92, 0.92), mats);
    die.castShadow = true;
    die.rotation.order = 'YXZ';
    return die;
  }

  _targetEulerForFace(faceNum) {
    // Exact rotations putting face 1..6 facing +Y (matching faceOrder [3, 4, 1, 6, 2, 5])
    switch (faceNum) {
      case 1: return { rx: 0, rz: 0 };
      case 2: return { rx: -Math.PI / 2, rz: 0 };
      case 3: return { rx: 0, rz: Math.PI / 2 };
      case 4: return { rx: 0, rz: -Math.PI / 2 };
      case 5: return { rx: Math.PI / 2, rz: 0 };
      case 6: return { rx: Math.PI, rz: 0 };
      default: return { rx: 0, rz: 0 };
    }
  }

  rollDice3D(d1, d2) {
    this._clearGroup(this.diceGroup);

    const restY = LAND_TOP_Y + 0.95;
    const cx = this.boardCenter.x;
    const cz = this.boardCenter.z;

    const specs = [
      { val: d1, startX: cx - 1.6, startZ: cz + 5.8, endX: cx - 0.85, endZ: cz + 1.0, yaw: -0.22 },
      { val: d2, startX: cx + 1.6, startZ: cz + 6.2, endX: cx + 0.85, endZ: cz + 1.35, yaw: 0.28 },
    ];

    const diceData = specs.map((sp, idx) => {
      const mesh = this._create3DDieMesh();
      const target = this._targetEulerForFace(sp.val);
      const spinsX = (idx === 0 ? 2 : 3) * Math.PI * 2;
      const spinsZ = (idx === 0 ? 2 : 1) * Math.PI * 2;

      const haloGeo = new THREE.RingGeometry(0.62, 0.78, 28);
      const haloMat = new THREE.MeshBasicMaterial({
        color: (d1 + d2 === 7) ? 0xef4444 : 0xfacc15,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.0,
      });
      const halo = new THREE.Mesh(haloGeo, haloMat);
      halo.rotation.x = -Math.PI / 2;
      halo.position.set(sp.endX, restY - 0.44, sp.endZ);

      this.diceGroup.add(mesh);
      this.diceGroup.add(halo);

      return {
        mesh,
        halo,
        startX: sp.startX,
        startZ: sp.startZ,
        endX: sp.endX,
        endZ: sp.endZ,
        restY,
        startRx: target.rx - spinsX + (idx * 0.7),
        startRy: sp.yaw - Math.PI * 1.5,
        startRz: target.rz - spinsZ - (idx * 0.5),
        endRx: target.rx,
        endRy: sp.yaw,
        endRz: target.rz,
      };
    });

    this.diceAnim = {
      startTime: this.clock.getElapsedTime(),
      rollDuration: 1.05,
      holdDuration: 2.35,
      fadeDuration: 0.45,
      diceData,
    };
  }

  _updateDiceAnimation() {
    if (!this.diceAnim) return;
    const elapsed = this.clock.getElapsedTime() - this.diceAnim.startTime;
    const { rollDuration, holdDuration, fadeDuration, diceData } = this.diceAnim;
    const totalDuration = rollDuration + holdDuration + fadeDuration;

    if (elapsed >= totalDuration) {
      this._clearGroup(this.diceGroup);
      this.diceAnim = null;
      return;
    }

    if (elapsed <= rollDuration) {
      const u = elapsed / rollDuration;
      const easeOut = 1 - Math.pow(1 - u, 3);

      // Damped double bounce curve along arc
      let bounceH = 0;
      if (u < 0.55) {
        const sub = u / 0.55;
        bounceH = Math.sin(sub * Math.PI) * 3.1 + (1 - sub) * 1.4;
      } else if (u < 0.82) {
        const sub = (u - 0.55) / 0.27;
        bounceH = Math.sin(sub * Math.PI) * 1.15;
      } else {
        const sub = (u - 0.82) / 0.18;
        bounceH = Math.sin(sub * Math.PI) * 0.38;
      }

      for (const d of diceData) {
        d.mesh.position.set(
          THREE.MathUtils.lerp(d.startX, d.endX, easeOut),
          d.restY + bounceH,
          THREE.MathUtils.lerp(d.startZ, d.endZ, easeOut)
        );
        d.mesh.rotation.set(
          THREE.MathUtils.lerp(d.startRx, d.endRx, easeOut),
          THREE.MathUtils.lerp(d.startRy, d.endRy, easeOut),
          THREE.MathUtils.lerp(d.startRz, d.endRz, easeOut)
        );
        d.mesh.scale.setScalar(1);
        d.halo.material.opacity = u > 0.78 ? (u - 0.78) * 3.2 : 0;
      }
    } else if (elapsed <= rollDuration + holdDuration) {
      const holdT = elapsed - rollDuration;
      const pulse = 1 + Math.sin(holdT * 6) * 0.08;
      for (const d of diceData) {
        d.mesh.position.set(d.endX, d.restY, d.endZ);
        d.mesh.rotation.set(d.endRx, d.endRy, d.endRz);
        d.mesh.scale.setScalar(1);
        d.halo.material.opacity = 0.75;
        d.halo.scale.set(pulse, pulse, 1);
      }
    } else {
      const fadeU = (elapsed - rollDuration - holdDuration) / fadeDuration;
      const sc = Math.max(0.01, 1 - fadeU);
      for (const d of diceData) {
        d.mesh.scale.setScalar(sc);
        d.mesh.position.y = d.restY + fadeU * 0.7;
        d.halo.material.opacity = 0.75 * (1 - fadeU);
      }
    }
  }

  dispose() {
    if (this.animFrameId) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = null;
    }
    const dom = this.renderer?.domElement;
    window.removeEventListener('resize', this.boundHandlers.resize);
    if (dom) {
      dom.removeEventListener('pointerdown', this.boundHandlers.pointerDown);
      dom.removeEventListener('pointermove', this.boundHandlers.pointerMove);
      dom.removeEventListener('pointerup', this.boundHandlers.pointerUp);
    }
    Object.values(this.textureCache).forEach(tex => tex.dispose());
    this.textureCache = {};
    this._clearGroup(this.hexGroup);
    this._clearGroup(this.portsGroup);
    this._clearGroup(this.piecesGroup);
    this._clearGroup(this.figuresGroup);
    this._clearGroup(this.targetsGroup);
    this._clearGroup(this.diceGroup);
    this.controls?.dispose();
    this.renderer?.dispose();
  }
}
