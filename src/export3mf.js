// Minimal 3MF exporter. A 3MF file is a ZIP (OPC package) holding a 3D model
// XML. We write two named basematerials (body + groove, with Bambu filament
// names and display colours) and tag each triangle with its material, so
// Bambu Studio / other slicers show the two-colour maze on import.
//
// Geometry is expected as an indexed THREE.BufferGeometry with two groups:
// group.materialIndex 0 → body, 1 → groove. Units are mm. three.js is Y-up,
// 3MF is Z-up, so vertices are written as (x, −z, y) (orientation-preserving).

// ── tiny ZIP writer (STORE, no compression) ──
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(data) {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function zipStore(files) {
  // files: [{ name: string, data: Uint8Array }]
  const chunks = [];
  const central = [];
  let offset = 0;
  const enc = new TextEncoder();

  for (const { name, data } of files) {
    const nameBytes = enc.encode(name);
    const crc = crc32(data);
    const header = new DataView(new ArrayBuffer(30));
    header.setUint32(0, 0x04034b50, true); // local file header
    header.setUint16(4, 20, true);         // version needed
    header.setUint16(8, 0, true);          // method: store
    header.setUint32(14, crc, true);
    header.setUint32(18, data.length, true);
    header.setUint32(22, data.length, true);
    header.setUint16(26, nameBytes.length, true);
    chunks.push(new Uint8Array(header.buffer), nameBytes, data);

    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true); // central directory header
    cd.setUint16(4, 20, true);
    cd.setUint16(6, 20, true);
    cd.setUint16(10, 0, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, data.length, true);
    cd.setUint32(24, data.length, true);
    cd.setUint16(28, nameBytes.length, true);
    cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer), nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }

  let cdSize = 0;
  for (const c of central) cdSize += c.length;
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true);
  eocd.setUint16(8, files.length, true);
  eocd.setUint16(10, files.length, true);
  eocd.setUint32(12, cdSize, true);
  eocd.setUint32(16, offset, true);

  return new Blob([...chunks, ...central, new Uint8Array(eocd.buffer)], { type: 'model/3mf' });
}

// ── 3MF document ──
const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
 <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
 <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
</Types>`;

const RELS = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
 <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>`;

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

// materials: [{ name, hex }] indexed by group materialIndex.
// extra: optional [{ geometry, material: { name, hex }, name }] — further
// solids written as their own objects in the same file (the printed ball),
// each in its own colour, so one download holds everything.
export function export3MF(geometry, materials, title = 'Maze Foundry board', extra = []) {
  const allMaterials = [...materials, ...extra.map((e) => e.material)];

  const meshXml = (geo, triAttr) => {
    const pos = geo.attributes.position;
    const index = geo.index;
    const verts = new Array(pos.count);
    for (let i = 0; i < pos.count; i++) {
      // three.js Y-up → 3MF Z-up: (x, y, z) → (x, −z, y)
      verts[i] = `<vertex x="${pos.getX(i).toFixed(2)}" y="${(-pos.getZ(i)).toFixed(2)}" z="${pos.getY(i).toFixed(2)}"/>`;
    }
    const tris = [];
    const groups = geo.groups.length ? geo.groups : [{ start: 0, count: index.count, materialIndex: 0 }];
    for (const grp of groups) {
      const attr = triAttr(grp.materialIndex ?? 0);
      for (let i = grp.start; i < grp.start + grp.count; i += 3) {
        tris.push(`<triangle v1="${index.getX(i)}" v2="${index.getX(i + 1)}" v3="${index.getX(i + 2)}"${attr}/>`);
      }
    }
    return `   <mesh>
    <vertices>
${verts.join('\n')}
    </vertices>
    <triangles>
${tris.join('\n')}
    </triangles>
   </mesh>`;
  };

  // single-material export: every triangle uses the object default material
  const boardXml = meshXml(geometry, (m) => {
    const mat = Math.min(m, materials.length - 1);
    return mat === 0 ? '' : ` pid="1" p1="${mat}"`;
  });
  const extraXml = extra.map((e, i) =>
    `  <object id="${3 + i}" type="model" name="${esc(e.name ?? 'part')}" pid="1" pindex="${materials.length + i}">
${meshXml(e.geometry, () => '')}
  </object>`).join('\n');

  const bases = allMaterials
    .map((m) => `<base name="${esc(m.name)}" displaycolor="${m.hex.toUpperCase()}FF"/>`)
    .join('\n   ');

  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
 <metadata name="Title">${esc(title)}</metadata>
 <metadata name="Application">Maze Foundry</metadata>
 <resources>
  <basematerials id="1">
   ${bases}
  </basematerials>
  <object id="2" type="model" name="maze" pid="1" pindex="0">
${boardXml}
  </object>
${extraXml}
 </resources>
 <build>
  <item objectid="2"/>
${extra.map((_, i) => `  <item objectid="${3 + i}"/>`).join('\n')}
 </build>
</model>`;

  const enc = new TextEncoder();
  return zipStore([
    { name: '[Content_Types].xml', data: enc.encode(CONTENT_TYPES) },
    { name: '_rels/.rels', data: enc.encode(RELS) },
    { name: '3D/3dmodel.model', data: enc.encode(model) },
  ]);
}
