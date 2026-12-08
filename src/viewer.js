import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';

export class Viewer {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;

    this.scene = new THREE.Scene();
    // soft studio backdrop, darker toward the floor, so pale prints and
    // light filament colours still stand out
    const bg = document.createElement('canvas');
    bg.width = 2;
    bg.height = 256;
    const bctx = bg.getContext('2d');
    const grad = bctx.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0, '#e6e2d8');
    grad.addColorStop(1, '#bdb6a8');
    bctx.fillStyle = grad;
    bctx.fillRect(0, 0, 2, 256);
    const bgTex = new THREE.CanvasTexture(bg);
    bgTex.colorSpace = THREE.SRGBColorSpace;
    this.scene.background = bgTex;

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.55;

    this.camera = new THREE.PerspectiveCamera(38, 1, 1, 4000);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.autoRotate = true;
    this.controls.autoRotateSpeed = 0.8;
    this.controls.maxPolarAngle = Math.PI * 0.97; // orbit underneath to read the engraving

    const key = new THREE.DirectionalLight(0xfff6e8, 1.6);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.bias = -0.0004;
    key.shadow.radius = 6;
    this.keyLight = key;
    this.scene.add(key);
    this.scene.add(new THREE.HemisphereLight(0xfffdf5, 0xcfd8c8, 0.5));
    // cool rim light from behind so terrace edges and step walls read
    const rim = new THREE.DirectionalLight(0xdfeaff, 0.55);
    this.rimLight = rim;
    this.scene.add(rim);

    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(4000, 4000),
      new THREE.ShadowMaterial({ opacity: 0.22 })
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.02;
    ground.receiveShadow = true;
    this.scene.add(ground);

    this.mazeMesh = null;
    this.exportGeometry = null; // indexed, two material groups (3MF export)
    this.marbleMesh = null;
    this.running = false;
    this.bodyColor = 0x00b1b7;   // Bambu Turquoise
    this.grooveColor = 0xf7e6de; // Bambu Beige

    window.addEventListener('resize', () => this.fit());
    this.initNameDrag();
  }

  // ── placing the engraved name by hand ──
  // tool: { active(), hit(point, normal) → spot | null, near(spot), size(), drop(spot) }
  // spot: { p, n, right, up } in model space. Grab the name and drag it over
  // the underside / outer wall, or click a spot there; orbiting works as
  // usual everywhere else.
  setNameTool(tool) { this.nameTool = tool; }

  initNameDrag() {
    const cv = this.canvas;
    const ray = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const spotAt = (e) => {
      const tool = this.nameTool;
      if (!tool?.active() || !this.mazeMesh) return null;
      const r = cv.getBoundingClientRect();
      ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, this.camera);
      const hit = ray.intersectObject(this.mazeMesh, false)[0];
      if (!hit?.face) return null;
      return tool.hit(hit.point.toArray(), hit.face.normal.toArray());
    };
    const ghost = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ transparent: true, depthTest: false, side: THREE.DoubleSide })
    );
    ghost.renderOrder = 10;
    ghost.visible = false;
    ghost.matrixAutoUpdate = false;
    this.scene.add(ghost);
    const paintGhost = () => {
      const { w, h, text, color } = this.nameTool.size();
      const c = document.createElement('canvas');
      const px = 256 / Math.max(h, 1);
      c.width = Math.max(64, Math.min(2048, Math.round((w + 4) * px)));
      c.height = Math.round((h + 4) * px);
      const g = c.getContext('2d');
      g.fillStyle = 'rgba(20, 30, 30, 0.55)';
      g.strokeStyle = '#fff';
      g.lineWidth = px * 0.35;
      g.beginPath(); g.roundRect(g.lineWidth, g.lineWidth, c.width - 2 * g.lineWidth, c.height - 2 * g.lineWidth, px); g.fill(); g.stroke();
      g.fillStyle = `#${color.toString(16).padStart(6, '0')}`;
      g.font = `700 ${h * px * 1.3}px Helvetica, Arial, sans-serif`;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(text, c.width / 2, c.height / 2 + px * 0.2, c.width - 3 * px);
      ghost.material.map?.dispose();
      ghost.material.map = new THREE.CanvasTexture(c);
      ghost.material.map.colorSpace = THREE.SRGBColorSpace;
      ghost.material.needsUpdate = true;
      ghost.userData.size = [w + 4, h + 4];
    };
    const moveGhost = (spot) => {
      const [w, h] = ghost.userData.size;
      const R = new THREE.Vector3(...spot.right), U = new THREE.Vector3(...spot.up), N = new THREE.Vector3(...spot.n);
      ghost.matrix.makeBasis(R.multiplyScalar(w), U.multiplyScalar(h), N).setPosition(
        spot.p[0] + spot.n[0] * 0.4, spot.p[1] + spot.n[1] * 0.4, spot.p[2] + spot.n[2] * 0.4);
      ghost.visible = true;
    };
    let drag = null;   // the spot under the pointer while the name is held
    let press = null;  // a press that may turn out to be a click-to-place
    cv.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      this.controls.autoRotate = false; // hands on: hold still
      const spot = spotAt(e);
      if (spot && this.nameTool.near(spot)) {
        drag = spot;
        this.controls.enabled = false; // before OrbitControls sees this press
        cv.setPointerCapture(e.pointerId);
        cv.style.cursor = 'grabbing';
        paintGhost();
        moveGhost(spot);
      } else {
        press = { x: e.clientX, y: e.clientY, t: performance.now(), spot };
      }
    }, true);
    cv.addEventListener('pointermove', (e) => {
      if (drag) {
        const spot = spotAt(e);
        if (spot) { drag = spot; moveGhost(spot); }
        return;
      }
      if (e.buttons) return;
      const spot = spotAt(e);
      cv.style.cursor = spot && this.nameTool.near(spot) ? 'grab' : '';
    });
    const end = (e) => {
      if (drag) {
        const spot = drag;
        drag = null;
        ghost.visible = false;
        this.controls.enabled = true;
        cv.style.cursor = '';
        if (e.type === 'pointerup') this.nameTool.drop(spot);
      } else if (press && e.type === 'pointerup') {
        const still = Math.hypot(e.clientX - press.x, e.clientY - press.y) < 5 && performance.now() - press.t < 450;
        if (still && press.spot) this.nameTool.drop(press.spot);
      }
      press = null;
    };
    cv.addEventListener('pointerup', end);
    cv.addEventListener('pointercancel', end);
  }

  // swing the camera round to face a spot on the model, keeping the distance
  lookAt(spot) {
    const t = this.controls.target;
    const dist = this.camera.position.distanceTo(t);
    const dir = new THREE.Vector3(...spot.n);
    if (Math.abs(dir.y) > 0.5) dir.set(0, -1, 0.35); // underside: from below, a little towards the front
    else dir.y = 0.3;
    this.controls.autoRotate = false;
    this.camera.position.copy(t).addScaledVector(dir.normalize(), dist);
    this.controls.update();
  }

  fit() {
    const w = this.canvas.clientWidth || this.canvas.parentElement.clientWidth;
    const h = this.canvas.clientHeight || this.canvas.parentElement.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  // keepView: the same board re-cut in place — leave the camera where it is
  show(geometry, marble, keepView = false) {
    if (this.mazeMesh) {
      this.scene.remove(this.mazeMesh);
      this.mazeMesh.geometry.dispose();
    }
    if (this.marbleMesh) {
      this.scene.remove(this.marbleMesh);
      this.marbleMesh.geometry.dispose();
      this.marbleMesh.material.dispose();
      this.marbleMesh = null; // a board without a start piece has no marble
    }
    if (this.materials) for (const m of this.materials) m.dispose();

    // two materials matching the geometry groups: 0 = body, 1 = groove
    this.materials = [
      new THREE.MeshPhysicalMaterial({
        color: this.bodyColor,
        roughness: 0.62,
        clearcoat: 0.25,
        clearcoatRoughness: 0.7,
      }),
      new THREE.MeshPhysicalMaterial({
        color: this.grooveColor,
        roughness: 0.72,
        clearcoat: 0.12,
        clearcoatRoughness: 0.8,
      }),
    ];
    // Display copy with creased normals: smooth inside grooves and ramps,
    // crisp at groove lips, step walls and the board rim.
    this.exportGeometry = geometry;
    this.mazeMesh = new THREE.Mesh(toCreasedNormals(geometry, Math.PI / 6), this.materials);
    this.mazeMesh.castShadow = true;
    this.mazeMesh.receiveShadow = true;
    this.scene.add(this.mazeMesh);

    if (marble) {
      // glassy marble: partly transmissive with a glossy clear coat
      this.marbleMesh = new THREE.Mesh(
        new THREE.SphereGeometry(marble.r, 48, 32),
        new THREE.MeshPhysicalMaterial({
          color: this.marbleColor(),
          roughness: 0.06,
          transmission: this.marbleHex != null ? 0 : 0.55, // a printed ball is opaque
          thickness: marble.r * 1.6,
          ior: 1.5,
          clearcoat: 1,
          clearcoatRoughness: 0.04,
        })
      );
      this.marbleMesh.position.set(marble.x, marble.y, marble.z);
      this.marbleMesh.castShadow = true;
      this.scene.add(this.marbleMesh);
    }

    // frame camera
    geometry.computeBoundingBox();
    const bb = geometry.boundingBox;
    const size = new THREE.Vector3();
    bb.getSize(size);
    const span = Math.max(size.x, size.z, size.y);
    const dist = span * 1.55;
    if (!keepView) {
      this.camera.position.set(dist * 0.72, dist * 0.85, dist * 0.72);
      this.controls.target.set(0, size.y / 2, 0);
    }
    this.camera.near = span / 100;
    this.camera.far = span * 30;
    this.camera.updateProjectionMatrix();

    this.keyLight.position.set(span * 0.8, span * 1.5, span * 0.5);
    this.rimLight.position.set(-span * 0.9, span * 0.7, -span * 1.1);
    const cam = this.keyLight.shadow.camera;
    cam.left = -span; cam.right = span; cam.top = span; cam.bottom = -span;
    cam.far = span * 5;
    cam.updateProjectionMatrix();

    this.fit();
    this.start();
  }

  start() {
    if (this.running) return;
    this.running = true;
    const loop = () => {
      if (!this.running) return;
      requestAnimationFrame(loop);
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
    };
    loop();
  }

  stop() { this.running = false; }

  // marble reads as a neutral glass-ish tint of the body colour
  marbleColor() {
    if (this.marbleHex != null) return this.marbleHex;
    return new THREE.Color(this.bodyColor).lerp(new THREE.Color(0xffffff), 0.45).getHex();
  }

  // a printed ball has its own filament colour; null = the default glass look
  setMarbleColor(hex) {
    this.marbleHex = hex;
    if (!this.marbleMesh) return;
    const m = this.marbleMesh.material;
    m.color.setHex(this.marbleColor());
    m.transmission = hex == null ? 0.55 : 0;
    m.needsUpdate = true;
  }

  setColors(bodyHex, grooveHex) {
    this.bodyColor = bodyHex;
    this.grooveColor = grooveHex;
    if (this.materials) {
      this.materials[0].color.setHex(bodyHex);
      this.materials[1].color.setHex(grooveHex);
    }
    if (this.marbleMesh) this.marbleMesh.material.color.setHex(this.marbleColor());
  }

  // PNG snapshot of the current view (cover image for exports). The WebGL
  // drawing buffer is cleared after compositing, so render right before
  // reading it back.
  capture(maxSize = 1024) {
    this.fit();
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
    const src = this.renderer.domElement;
    const scale = Math.min(1, maxSize / Math.max(src.width, src.height));
    if (scale === 1) return src.toDataURL('image/png');
    const cv = document.createElement('canvas');
    cv.width = Math.round(src.width * scale);
    cv.height = Math.round(src.height * scale);
    cv.getContext('2d').drawImage(src, 0, 0, cv.width, cv.height);
    return cv.toDataURL('image/png');
  }
}
