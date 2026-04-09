"""
AutoRetopo - Format Converter
Converts any supported 3D format to OBJ for Instant Meshes.
"""

import bpy
import sys
import os
import argparse


def parse_args():
    argv = sys.argv
    if "--" in argv:
        argv = argv[argv.index("--") + 1:]
    else:
        argv = []
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    return parser.parse_args(argv)


def clear_scene():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)


def main():
    args = parse_args()
    clear_scene()

    ext = os.path.splitext(args.input)[1].lower()
    if ext == ".obj":
        try:
            bpy.ops.wm.obj_import(filepath=args.input)
        except AttributeError:
            bpy.ops.import_scene.obj(filepath=args.input)
    elif ext == ".fbx":
        bpy.ops.import_scene.fbx(filepath=args.input)
    elif ext in (".glb", ".gltf"):
        bpy.ops.import_scene.gltf(filepath=args.input)
    elif ext == ".stl":
        try:
            bpy.ops.wm.stl_import(filepath=args.input)
        except AttributeError:
            bpy.ops.import_mesh.stl(filepath=args.input)

    # Select the mesh
    for obj in bpy.data.objects:
        if obj.type == "MESH":
            obj.select_set(True)
            bpy.context.view_layer.objects.active = obj
            break

    # Export as OBJ
    try:
        bpy.ops.wm.obj_export(filepath=args.output, export_selected_objects=True)
    except AttributeError:
        bpy.ops.export_scene.obj(filepath=args.output, use_selection=True)

    print(f"Converted to: {args.output}", flush=True)


if __name__ == "__main__":
    main()
