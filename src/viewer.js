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
  }

  fit() {
    const w = this.canvas.clientWidth || this.canvas.parentElement.clientWidth;
    const h = this.canvas.clientHeight || this.canvas.parentElement.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  show(geometry, marble) {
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
    this.camera.position.set(dist * 0.72, dist * 0.85, dist * 0.72);
    this.controls.target.set(0, size.y / 2, 0);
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
