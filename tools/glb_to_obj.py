# Converts a single-mesh GLB (e.g. an image-to-3D scan) into OBJ + MTL + texture and zips them,
# which is the format Mixamo's auto-rigger accepts. Standard library only.
import json
import struct
import sys
import zipfile
from pathlib import Path

src, out_dir = Path(sys.argv[1]), Path(sys.argv[2])
out_dir.mkdir(parents=True, exist_ok=True)
data = src.read_bytes()
assert data[:4] == b"glTF"
off = 12
gltf, binc = None, None
while off < len(data):
    ln, typ = struct.unpack_from("<II", data, off)
    chunk = data[off + 8 : off + 8 + ln]
    if typ == 0x4E4F534A:
        gltf = json.loads(chunk)
    elif typ == 0x004E4942:
        binc = chunk
    off += 8 + ln

COMP = {5126: ("f", 4), 5125: ("I", 4), 5123: ("H", 2), 5121: ("B", 1)}
NCOMP = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}


def read(acc_i):
    acc = gltf["accessors"][acc_i]
    bv = gltf["bufferViews"][acc["bufferView"]]
    fmt, size = COMP[acc["componentType"]]
    n = NCOMP[acc["type"]]
    stride = bv.get("byteStride", size * n)
    base = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
    return [struct.unpack_from("<" + fmt * n, binc, base + i * stride) for i in range(acc["count"])]


prim = gltf["meshes"][0]["primitives"][0]
pos = read(prim["attributes"]["POSITION"])
uv = read(prim["attributes"]["TEXCOORD_0"]) if "TEXCOORD_0" in prim["attributes"] else None
idx = [i[0] for i in read(prim["indices"])] if "indices" in prim else list(range(len(pos)))

# Base colour texture of the primitive's material.
tex_name = None
mat = gltf["materials"][prim.get("material", 0)] if "materials" in gltf else {}
ti = mat.get("pbrMetallicRoughness", {}).get("baseColorTexture", {}).get("index")
if ti is not None:
    img = gltf["images"][gltf["textures"][ti]["source"]]
    bv = gltf["bufferViews"][img["bufferView"]]
    ext = ".jpg" if "jpeg" in img.get("mimeType", "") else ".png"
    tex_name = "avatar_diffuse" + ext
    (out_dir / tex_name).write_bytes(binc[bv.get("byteOffset", 0) : bv.get("byteOffset", 0) + bv["byteLength"]])

with open(out_dir / "avatar.mtl", "w") as f:
    f.write("newmtl skin\nKd 1 1 1\n" + (f"map_Kd {tex_name}\n" if tex_name else ""))
with open(out_dir / "avatar.obj", "w") as f:
    f.write("mtllib avatar.mtl\nusemtl skin\n")
    f.writelines(f"v {x:.5f} {y:.5f} {z:.5f}\n" for x, y, z in pos)
    if uv:
        f.writelines(f"vt {u:.5f} {1 - v:.5f}\n" for u, v in uv)
    for a in range(0, len(idx), 3):
        i, j, k = idx[a] + 1, idx[a + 1] + 1, idx[a + 2] + 1
        f.write(f"f {i}/{i} {j}/{j} {k}/{k}\n" if uv else f"f {i} {j} {k}\n")

with zipfile.ZipFile(out_dir / "avatar_for_mixamo.zip", "w", zipfile.ZIP_DEFLATED) as z:
    for n in ["avatar.obj", "avatar.mtl"] + ([tex_name] if tex_name else []):
        z.write(out_dir / n, n)
print("verts", len(pos), "tris", len(idx) // 3, "texture", tex_name)
