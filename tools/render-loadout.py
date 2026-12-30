"""Use Blender's Cycles renderer to photograph the six original in-game meshes.

Run npm run art:loadout from the repository. Blender 4.3+ and Node are needed
only for this optional art step. The game loads the small transparent atlas.
"""
import json
import os
import subprocess
import sys
from pathlib import Path

import bpy
from mathutils import Vector

ROOT = Path(__file__).resolve().parents[1]
SCENE = bpy.context.scene
TARGET = ROOT / 'assets' / 'arena' / 'loadout.webp'
# Each tile covers 10 x 4 studio units. The exported model axes are right,
# up, forward. Map forward to image right and up to Blender's Z axis.
SOURCE = """
const vm=require('node:vm'),fs=require('node:fs');
const text=fs.readFileSync('src/arena/models.js','utf8');
const game=require('./server/duel.js');
const {ArenaGear}=vm.runInNewContext(text+';({ArenaGear});',{ArenaGame:game});
const assets=game.WEAPONS.map(({name},i)=>{
  const {vertices,indices}=ArenaGear.weapon(i);
  return {name,vertices,indices};
});
process.stdout.write(JSON.stringify(assets));
"""


def material(rgb, surface):
    rgb = tuple(max(.005, v) ** 2.12 for v in rgb)
    if surface == 9:
        rgb = (.048, .108, .23)
    name = str(surface) + ' · ' + ''.join(f'{round(v * 255):02x}' for v in rgb)
    old = bpy.data.materials.get(name)
    if old:
        return old
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = (*rgb, 1)
    mat.use_nodes = True
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    bsdf = nodes.get('Principled BSDF')
    bsdf.inputs['Base Color'].default_value = (*rgb, 1)
    bsdf.inputs['Metallic'].default_value = {1: .71, 9: .8}.get(surface, .018)
    bsdf.inputs['Roughness'].default_value = {1: .33, 2: .54, 5: .71, 9: .089}.get(surface, .46)
    if surface == 9:
        bsdf.inputs['Coat Weight'].default_value = .83
    else:
        coord = nodes.new('ShaderNodeTexCoord')
        grain = nodes.new('ShaderNodeTexNoise')
        grain.inputs['Scale'].default_value = 99 if surface == 1 else 66
        grain.inputs['Detail'].default_value = 2
        links.new(coord.outputs['Object'], grain.inputs['Vector'])
        bump = nodes.new('ShaderNodeBump')
        bump.inputs['Strength'].default_value = .09 if surface == 1 else .21
        bump.inputs['Distance'].default_value = .009
        links.new(grain.outputs['Fac'], bump.inputs['Height'])
        links.new(bump.outputs['Normal'], bsdf.inputs['Normal'])
    return mat


def model(data, i):
    raw = data['vertices']
    indices = data['indices']
    points, normals, colors = [], [], []
    for offset in range(0, len(raw), 11):
        x, y, z, nx, ny, nz, r, g, b, surface, bone = raw[offset:offset + 11]
        points.append(Vector((z, x, y)))
        normals.append(Vector((nz, nx, ny)))
        colors.append(((r, g, b), int(surface)))
    slots, faces, paints = {}, [], []
    for k in range(0, len(indices), 3):
        a, b, c = indices[k:k + 3]
        n = (points[b] - points[a]).cross(points[c] - points[a])
        if n.length_squared < 1e-15:
            continue
        if n.dot(normals[a] + normals[b] + normals[c]) < 0:
            b, c = c, b
        faces.append((a, b, c))
        paints.append(slots.setdefault(colors[a], len(slots)))
    mesh = bpy.data.meshes.new(data['name'])
    mesh.from_pydata(points, [], faces)
    for key in slots:
        mesh.materials.append(material(*key))
    mesh.polygons.foreach_set('material_index', paints)
    mesh.polygons.foreach_set('use_smooth', [True] * len(faces))
    mesh.normals_split_custom_set_from_vertices(normals)
    mesh.update()
    obj = bpy.data.objects.new(data['name'], mesh)
    SCENE.collection.objects.link(obj)
    obj.rotation_euler = (.207, -.059, -.249)
    rotation = obj.rotation_euler.to_matrix()
    coords = [rotation @ p for p in points]
    lo, hi = (Vector([f(p[axis] for p in coords) for axis in range(3)]) for f in (min, max))
    size = hi - lo
    scale = min(9.36 / size.x, 3.56 / size.z)
    obj.scale = (scale,) * 3
    center = Vector((-5 if i % 2 == 0 else 5, 0, 4 * (1 - i // 2)))
    obj.location = center - (hi + lo) * (.5 * scale)


def aim(obj, position, target=(0, 0, 0)):
    obj.location = position
    obj.rotation_euler = (Vector(target) - Vector(position)).to_track_quat('-Z', 'Y').to_euler()


def softbox(name, position, color, width, height, energy):
    lamp = bpy.data.lights.new(name, 'AREA')
    lamp.shape = 'RECTANGLE'
    lamp.size, lamp.size_y, lamp.energy = width, height, energy
    lamp.color = color
    obj = bpy.data.objects.new(name, lamp)
    SCENE.collection.objects.link(obj)
    aim(obj, position)


def studio():
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.object.delete(use_global=False)
    data = json.loads(subprocess.check_output(['node', '-e', SOURCE], cwd=ROOT))
    for i, entry in enumerate(data):
        model(entry, i)
    camera = bpy.data.cameras.new('Catalogue')
    camera.type, camera.ortho_scale = 'ORTHO', 20
    SCENE.camera = bpy.data.objects.new('Catalogue', camera)
    SCENE.collection.objects.link(SCENE.camera)
    aim(SCENE.camera, (0, -42, 0))
    softbox('Warm key', (-9, -13, 11), (1, .88, .74), 16, 8, 6600)
    softbox('Window', (11, -9, 4), (.66, .84, 1), 8, 15, 3500)
    softbox('Top strip', (0, 4, 12), (.74, .95, 1), 30, 2, 8100)
    softbox('Edge', (-1, 3, -12), (.58, .89, 1), 25, 1, 4900)
    SCENE.world.use_nodes = True
    SCENE.world.node_tree.nodes['Background'].inputs['Strength'].default_value = .4
    render = SCENE.render
    render.engine = 'CYCLES'
    SCENE.cycles.samples = int(os.environ.get('ARENA_SAMPLES', '64'))
    SCENE.cycles.max_bounces = 4
    # Build without a dependency on optional OpenImageDenoise support.
    SCENE.cycles.use_denoising = False
    render.film_transparent = True
    render.resolution_x, render.resolution_y, render.resolution_percentage = 1920, 1152, 100
    SCENE.view_settings.view_transform = 'AgX'
    SCENE.view_settings.look = 'AgX - Medium High Contrast'
    render.image_settings.file_format = 'WEBP'
    render.image_settings.color_mode = 'RGBA'
    render.image_settings.quality = 94
    render.filepath = str(TARGET)
    if '--' in sys.argv:
        render.filepath = str(Path(sys.argv[sys.argv.index('--') + 1]).resolve())
    bpy.ops.render.render(write_still=True)


studio()
