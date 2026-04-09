"""
AutoRetopo - Format Export Converter
Imports any supported format and exports to the target format.
Compatible with Blender 4.x / 5.x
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
    elif ext == ".ply":
        try:
            bpy.ops.wm.ply_import(filepath=filepath)
        except AttributeError:
            bpy.ops.import_mesh.ply(filepath=filepath)
    else:
        raise ValueError(f"Unsupported input format: {ext}")


def export_mesh(filepath):
    # Select all mesh objects
    bpy.ops.object.select_all(action="DESELECT")
    for obj in bpy.data.objects:
        if obj.type == "MESH":
            obj.select_set(True)
            bpy.context.view_layer.objects.active = obj

    ext = os.path.splitext(filepath)[1].lower()

    # Make sure output directory exists
    os.makedirs(os.path.dirname(filepath) or ".", exist_ok=True)

    if ext == ".obj":
        try:
            bpy.ops.wm.obj_export(filepath=filepath, export_selected_objects=True)
        except AttributeError:
            bpy.ops.export_scene.obj(filepath=filepath, use_selection=True)
    elif ext == ".fbx":
        bpy.ops.export_scene.fbx(
            filepath=filepath,
            use_selection=True,
            path_mode="COPY",
            embed_textures=True,
            apply_scale_options="FBX_SCALE_ALL",
        )
    elif ext in (".glb", ".gltf"):
        bpy.ops.export_scene.gltf(
            filepath=filepath,
            use_selection=True,
            export_format="GLB" if ext == ".glb" else "GLTF_SEPARATE",
        )
    elif ext == ".stl":
        try:
            bpy.ops.wm.stl_export(filepath=filepath, export_selected_objects=True)
        except AttributeError:
            bpy.ops.export_mesh.stl(filepath=filepath, use_selection=True)
    else:
        raise ValueError(f"Unsupported output format: {ext}")


def main():
    args = parse_args()
    print(f"Converting: {args.input} -> {args.output}", flush=True)

    clear_scene()
    import_mesh(args.input)
    export_mesh(args.output)

    print(f"Export complete: {args.output}", flush=True)


if __name__ == "__main__":
    main()
