"""
AutoRetopo - Stage 1: Blender Preprocessing
Voxel remesh + smoothing to clean up input mesh before Instant Meshes.
Compatible with Blender 4.x / 5.x
"""

import bpy
import sys
import os
import argparse


def progress(msg):
    print(f"PROGRESS:{msg}", flush=True)


def parse_args():
    argv = sys.argv
    if "--" in argv:
        argv = argv[argv.index("--") + 1:]
    else:
        argv = []
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--voxel-size", type=float, default=0.05)
    parser.add_argument("--smoothing-iterations", type=int, default=3)
    parser.add_argument("--fill-interior", type=int, default=0)
    return parser.parse_args(argv)


def clear_scene():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for block in bpy.data.meshes:
        if block.users == 0:
            bpy.data.meshes.remove(block)


def import_mesh(filepath):
    ext = os.path.splitext(filepath)[1].lower()
    if ext == ".obj":
        try:
            bpy.ops.wm.obj_import(filepath=filepath)
        except AttributeError:
            bpy.ops.import_scene.obj(filepath=filepath)
    elif ext == ".fbx":
        bpy.ops.import_scene.fbx(filepath=filepath)
    elif ext in (".glb", ".gltf"):
        bpy.ops.import_scene.gltf(filepath=filepath)
    elif ext == ".stl":
        try:
            bpy.ops.wm.stl_import(filepath=filepath)
        except AttributeError:
            bpy.ops.import_mesh.stl(filepath=filepath)
    else:
        raise ValueError(f"Unsupported: {ext}")

    for obj in bpy.context.selected_objects:
        if obj.type == "MESH":
            bpy.context.view_layer.objects.active = obj
            return obj
    for obj in bpy.data.objects:
        if obj.type == "MESH":
            bpy.context.view_layer.objects.active = obj
            return obj
    raise RuntimeError("No mesh found after import")


def main():
    args = parse_args()
    progress("Importing mesh...")
    clear_scene()
    obj = import_mesh(args.input)
    print(f"  Imported: {len(obj.data.vertices)} verts, {len(obj.data.polygons)} faces", flush=True)

    # Voxel Remesh
    progress("Applying voxel remesh...")
    mod = obj.modifiers.new(name="VoxelRemesh", type="REMESH")
    mod.mode = "VOXEL"
    mod.voxel_size = args.voxel_size
    mod.use_smooth_shade = True
    bpy.ops.object.modifier_apply(modifier=mod.name)
    print(f"  After voxel remesh: {len(obj.data.polygons)} faces", flush=True)

    # Smoothing
    if args.smoothing_iterations > 0:
        progress("Smoothing...")
        mod = obj.modifiers.new(name="Smooth", type="SMOOTH")
        mod.iterations = args.smoothing_iterations
        mod.factor = 0.5
        bpy.ops.object.modifier_apply(modifier=mod.name)

    # Export as OBJ
    progress("Exporting preprocessed mesh...")
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj

    try:
        bpy.ops.wm.obj_export(filepath=args.output, export_selected_objects=True)
    except AttributeError:
        bpy.ops.export_scene.obj(filepath=args.output, use_selection=True)

    print(f"  Exported to: {args.output}", flush=True)
    progress("Preprocessing complete")


if __name__ == "__main__":
    main()
