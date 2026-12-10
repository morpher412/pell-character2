"""Import Pell into Blender with his vertex colours wired into every material.

Pell's base colours live in vertex colours (glTF COLOR_0), multiplied by painted brush-stroke
textures. Depending on the Blender version, the glTF importer may not hook vertex colours into the
material, which makes him look flat grey/brown. This script imports the file and fixes that.

Usage (either):
  * Blender > Scripting workspace > Open this file > Run Script
    (edit GLB_PATH below if the file isn't next to this script in ../out/)
  * Command line:  blender --python blender/import_pell.py -- out/pell_raw.glb

Use out/pell_raw.glb (plain glTF) or out/pell.glb (KHR_mesh_quantization). Blender's importer may not
support the meshopt-compressed file.

Written against the Blender 3.6–4.x Python API. Not run in Blender by the author: check the console output.
"""
import os
import sys

import bpy

GLB_PATH = ""  # leave empty to use ../out/pell_raw.glb relative to this script


def resolve_path():
    if "--" in sys.argv:
        args = sys.argv[sys.argv.index("--") + 1:]
        if args:
            return os.path.abspath(args[0])
    if GLB_PATH:
        return GLB_PATH
    candidates = []
    try:
        text = bpy.context.space_data.text  # running from the Text Editor
        if text and text.filepath:
            candidates.append(os.path.dirname(bpy.path.abspath(text.filepath)))
    except AttributeError:
        pass
    if "__file__" in globals():
        candidates.append(os.path.dirname(os.path.abspath(__file__)))
    for d in candidates:
        p = os.path.normpath(os.path.join(d, "..", "out", "pell_raw.glb"))
        if os.path.exists(p):
            return p
    raise FileNotFoundError("Set GLB_PATH at the top of import_pell.py to the location of pell_raw.glb")


def color_attribute_name(mesh):
    attrs = getattr(mesh, "color_attributes", None)  # Blender 3.2+
    if attrs is not None and len(attrs):
        return attrs[0].name
    vcols = getattr(mesh, "vertex_colors", None)  # older Blender
    if vcols is not None and len(vcols):
        return vcols[0].name
    return None


def make_multiply(nodes):
    """Colour multiply node that works on both new (ShaderNodeMix) and old (MixRGB) Blender."""
    try:
        mix = nodes.new("ShaderNodeMix")
        mix.data_type = "RGBA"
        mix.blend_type = "MULTIPLY"
        mix.inputs[0].default_value = 1.0
        return mix, mix.inputs[6], mix.inputs[7], mix.outputs[2]
    except (RuntimeError, AttributeError, IndexError, TypeError):
        mix = nodes.new("ShaderNodeMixRGB")
        mix.blend_type = "MULTIPLY"
        mix.inputs["Fac"].default_value = 1.0
        return mix, mix.inputs["Color1"], mix.inputs["Color2"], mix.outputs["Color"]


def wire_vertex_colors(mat, attr_name):
    if not mat or not mat.use_nodes:
        return "skipped (no nodes)"
    nt = mat.node_tree
    bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if bsdf is None:
        return "skipped (no Principled BSDF)"
    # already wired by the importer?
    for n in nt.nodes:
        if n.type == "VERTEX_COLOR" and n.outputs["Color"].is_linked:
            return "already uses vertex colours"
    base = bsdf.inputs["Base Color"]
    vc = nt.nodes.new("ShaderNodeVertexColor")
    vc.layer_name = attr_name
    vc.location = (bsdf.location.x - 600, bsdf.location.y - 250)
    mix, a, b, out = make_multiply(nt.nodes)
    mix.location = (bsdf.location.x - 250, bsdf.location.y)
    if base.is_linked:
        src = base.links[0].from_socket
        nt.links.remove(base.links[0])
        nt.links.new(src, a)
    else:
        a.default_value = base.default_value[:]
    nt.links.new(vc.outputs["Color"], b)
    nt.links.new(out, base)
    return "wired"


def main():
    path = resolve_path()
    print(f"[pell] importing {path}")
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    new_objects = [o for o in bpy.data.objects if o not in before]

    done = set()
    for obj in new_objects:
        if obj.type != "MESH":
            continue
        attr = color_attribute_name(obj.data)
        if attr is None:
            print(f"[pell] {obj.name}: no colour attribute found")
            continue
        for slot in obj.material_slots:
            mat = slot.material
            if mat and mat.name not in done:
                print(f"[pell] material {mat.name}: {wire_vertex_colors(mat, attr)}")
                done.add(mat.name)

    # put the armature into the Neutral pose (other clips: Pointing, Resting)
    arm = next((o for o in new_objects if o.type == "ARMATURE"), None)
    if arm is not None:
        actions = [a.name for a in bpy.data.actions]
        print(f"[pell] actions: {actions}")
        neutral = next((a for a in bpy.data.actions if a.name.startswith("Neutral")), None)
        if neutral is not None:
            try:
                arm.animation_data_create()
                arm.animation_data.action = neutral
                print(f"[pell] armature {arm.name} -> {neutral.name}")
            except Exception as e:  # slotted actions etc. in newer versions
                print(f"[pell] could not assign Neutral automatically ({e}); pick it in the Action Editor")
    print("[pell] done. Eyelid shape key: 'EyesClosed' on Pell_Eyelids.")


main()
