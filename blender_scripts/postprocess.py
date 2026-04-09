"""
AutoRetopo - Stage 3: Post-processing + Statistics
Smoothing, relaxation, and mesh stats collection.
Compatible with Blender 4.x / 5.x
"""

import bpy
import bmesh
import sys
import os
import json
import math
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
    parser.add_argument("--smooth-strength", type=float, default=0.5)
    parser.add_argument("--relax-iterations", type=int, default=2)
    return parser.parse_args(argv)


def clear_scene():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for block in bpy.data.meshes:
        if block.users == 0:
            bpy.data.meshes.remove(block)


def import_obj(filepath):
    ext = os.path.splitext(filepath)[1].lower()
    if ext == ".obj":
        try:
            bpy.ops.wm.obj_import(filepath=filepath)
        except AttributeError:
            bpy.ops.import_scene.obj(filepath=filepath)
    elif ext == ".ply":
        bpy.ops.wm.ply_import(filepath=filepath)
    else:
        try:
            bpy.ops.wm.obj_import(filepath=filepath)
        except Exception:
            bpy.ops.import_scene.obj(filepath=filepath)

    for obj in bpy.data.objects:
        if obj.type == "MESH":
            bpy.context.view_layer.objects.active = obj
            obj.select_set(True)
            return obj
    raise RuntimeError("No mesh found")


def collect_stats(obj):
    mesh = obj.data
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bm.edges.ensure_lookup_table()
    bm.faces.ensure_lookup_table()
    bm.verts.ensure_lookup_table()

    triangles = 0
    quads = 0
    ngons = 0
    face_areas = []

    for face in bm.faces:
        n = len(face.verts)
        face_areas.append(face.calc_area())
        if n == 3:
            triangles += 1
        elif n == 4:
            quads += 1
        else:
            ngons += 1

    total_faces = triangles + quads + ngons
    quad_pct = (quads / total_faces * 100) if total_faces > 0 else 0
    non_manifold = sum(1 for e in bm.edges if not e.is_manifold)

    area_variance = 0
    if face_areas:
        mean = sum(face_areas) / len(face_areas)
        if mean > 0:
            variance = sum((a - mean) ** 2 for a in face_areas) / len(face_areas)
            area_variance = round(math.sqrt(variance) / mean, 3)

    bm.free()

    return {
        "vertices": len(mesh.vertices),
        "edges": len(mesh.edges),
        "triangles": triangles,
        "quads": quads,
        "ngons": ngons,
        "totalFaces": total_faces,
        "quadPercentage": round(quad_pct, 1),
        "nonManifoldEdges": non_manifold,
        "areaVariance": area_variance,
    }


def main():
    args = parse_args()
    progress("Loading quad mesh...")
    clear_scene()
    obj = import_obj(args.input)

    # Post-processing: Laplacian smooth for relaxation
    if args.relax_iterations > 0 and args.smooth_strength > 0:
        progress("Applying relaxation smoothing...")
        mod = obj.modifiers.new(name="LaplacianSmooth", type="LAPLACIANSMOOTH")
        mod.iterations = args.relax_iterations
        mod.lambda_factor = args.smooth_strength
        mod.lambda_border = 0
        bpy.ops.object.modifier_apply(modifier=mod.name)

    # Collect stats
    progress("Collecting mesh statistics...")
    stats = collect_stats(obj)

    # Export
    progress("Exporting final mesh...")
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj

    out_ext = os.path.splitext(args.output)[1].lower()
    if out_ext in (".glb", ".gltf"):
        bpy.ops.export_scene.gltf(filepath=args.output, use_selection=True, export_format="GLB")
    elif out_ext == ".fbx":
        bpy.ops.export_scene.fbx(filepath=args.output, use_selection=True)
    elif out_ext == ".stl":
        try:
            bpy.ops.wm.stl_export(filepath=args.output, export_selected_objects=True)
        except AttributeError:
            bpy.ops.export_mesh.stl(filepath=args.output, use_selection=True)
    else:
        try:
            bpy.ops.wm.obj_export(filepath=args.output, export_selected_objects=True)
        except AttributeError:
            bpy.ops.export_scene.obj(filepath=args.output, use_selection=True)

    # Output JSON result
    result = {"stats": stats}
    print("RESULT_JSON_START", flush=True)
    print(json.dumps(result), flush=True)
    print("RESULT_JSON_END", flush=True)
    progress("Post-processing complete")


if __name__ == "__main__":
    main()
