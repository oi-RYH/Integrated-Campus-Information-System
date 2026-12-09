# 장난감 병정을 기본 도형으로 만들고, 구성도와 같은 등각 투영으로 걷는 4컷 x 2방향을 투명 PNG로 찍음
import bpy, math, sys
OUT = sys.argv[sys.argv.index("--") + 1]
bpy.ops.wm.read_factory_settings(use_empty=True)
S = bpy.context.scene
def mat(name, rgb):
    lin = [((v + 0.055) / 1.055) ** 2.4 if v > 0.04045 else v / 12.92 for v in rgb]      # 화면 색(sRGB) -> 선형
    m = bpy.data.materials.new(name); m.diffuse_color = (*lin, 1); return m
hexc = lambda h: tuple(int(h[k:k + 2], 16) / 255 for k in (1, 3, 5))
# 색은 웹 화면의 파스텔 팔레트에 맞춤
M = dict(red=mat("red", hexc("#e0795a")), navy=mat("navy", hexc("#8fb0dc")), black=mat("black", hexc("#3a3530")),
         skin=mat("skin", hexc("#f9dcc0")), gold=mat("gold", hexc("#f6cf7c")), white=mat("white", hexc("#fffaf0")),
         paper=mat("paper", hexc("#fde6b6")), green=mat("green", hexc("#8fcf6a")), violet=mat("violet", hexc("#b79be6")),
         glass=mat("glass", hexc("#d9ecff")), flame=mat("flame", hexc("#ffd24a")), wood=mat("wood", hexc("#a9805a")))
def add(kind, m, loc, scale, parent=None, rot=(0, 0, 0)):
    # 눈만 구, 나머지는 전부 모서리가 둥근 직육면체 (구성도의 건물과 같은 모양)
    if kind == "sph":
        bpy.ops.mesh.primitive_uv_sphere_add(segments=24, ring_count=12, radius=1, location=loc)
        o = bpy.context.object; o.scale = scale
    elif kind == "cyl":                                   # 바퀴 전용
        bpy.ops.mesh.primitive_cylinder_add(vertices=24, radius=1, depth=1, location=loc, rotation=rot)
        o = bpy.context.object; o.scale = scale
    else:
        bpy.ops.mesh.primitive_cube_add(size=1, location=loc, rotation=rot)
        o = bpy.context.object; o.scale = scale
        bpy.ops.object.transform_apply(scale=True)          # 크기를 굳혀야 모서리가 고르게 둥글어짐
        # 윗면 · 아랫면이 옆면과 만나는 모서리(가로 모서리)만 둥글게. 옆면끼리 만나는 세로 모서리는 각진 채로
        me = o.data
        w = me.attributes.new("bevel_weight_edge", "FLOAT", "EDGE")
        for e in me.edges:
            z0, z1 = (me.vertices[i].co.z for i in e.vertices)
            w.data[e.index].value = 1.0 if abs(z0 - z1) < 1e-6 else 0.0
        b = o.modifiers.new("bevel", "BEVEL"); b.limit_method = "WEIGHT"; b.width = min(scale) * 0.30; b.segments = 5
    o.data.materials.append(M[m])
    if kind == "sph": bpy.ops.object.shade_smooth()
    else: bpy.ops.object.shade_smooth_by_angle(angle=math.radians(50))     # 둥근 곳만 매끈하게, 각진 모서리는 그대로
    if parent: o.parent = parent; o.matrix_parent_inverse = parent.matrix_world.inverted()
    return o
def pivot(loc, parent=None):
    e = bpy.data.objects.new("pivot", None); S.collection.objects.link(e); e.location = loc
    if parent: e.parent = parent; bpy.context.view_layer.update(); e.matrix_parent_inverse = parent.matrix_world.inverted()
    return e
def soldier():
    global root, body, limbs
    root = pivot((0, 0, 0)); body = pivot((0, 0, 0), root)
    bpy.context.view_layer.update()
    # 몸통(앞 = +y)
    add("box", "red", (0, 0, 1.04), (0.62, 0.22, 0.62), body)
    add("box", "white", (0, 0, 0.78), (0.66, 0.26, 0.10), body)                  # 허리띠
    add("box", "white", (0, 0.105, 1.08), (0.09, 0.05, 0.62), body, (0, 0.62, 0))  # 어깨띠 X
    add("box", "white", (0, 0.105, 1.08), (0.09, 0.05, 0.62), body, (0, -0.62, 0))
    # 머리와 모자
    add("box", "skin", (0, 0, 1.60), (0.50, 0.46, 0.46), body)
    add("sph", "black", (-0.11, 0.235, 1.63), (0.045, 0.03, 0.055), body); add("sph", "black", (0.11, 0.235, 1.63), (0.045, 0.03, 0.055), body)   # 눈
    add("box", "black", (0, 0, 2.10), (0.48, 0.44, 0.56), body)                  # 높은 모자
    add("box", "gold", (0, 0, 1.86), (0.52, 0.48, 0.09), body)
    add("box", "black", (0, 0.27, 1.84), (0.46, 0.16, 0.05), body)               # 챙
    add("box", "red", (0, 0.235, 2.20), (0.12, 0.05, 0.22), body)                # 깃 장식
    # 팔과 다리: 어깨 · 엉덩이에 회전축
    limbs = {}
    for side, x in (("L", -0.43), ("R", 0.43)):
        a = pivot((x, 0, 1.28), body); bpy.context.view_layer.update()
        add("box", "red", (x, 0, 1.06), (0.20, 0.22, 0.50), a); add("box", "skin", (x, 0, 0.75), (0.18, 0.20, 0.16), a)
        add("box", "gold", (x, 0, 1.36), (0.26, 0.28, 0.08), a)                  # 견장
        l = pivot((x * 0.37, 0, 0.72), root); bpy.context.view_layer.update()
        add("box", "navy", (x * 0.37, 0, 0.44), (0.25, 0.22, 0.58), l); add("box", "black", (x * 0.37, 0.05, 0.10), (0.27, 0.40, 0.20), l)
        limbs[side] = (a, l)
    # 등에 멘 편지 가방 (전달하는 내용)
    add("box", "paper", (0, -0.19, 1.06), (0.44, 0.14, 0.36), body)
    add("box", "red", (0, -0.265, 1.09), (0.11, 0.03, 0.11), body)               # 봉인

soldier()
# 카메라: 구성도와 같은 등각 투영 (화면 오른쪽 = +y)
cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam")); S.collection.objects.link(cam); S.camera = cam
cam.data.type = "ORTHO"; cam.data.ortho_scale = 4.0
d = 10; cam.location = (d, d, d + 1.45); cam.rotation_euler = (math.radians(54.7356), 0, math.radians(135))
S.render.engine = "BLENDER_WORKBENCH"; S.render.film_transparent = True
S.render.resolution_x = S.render.resolution_y = 640; S.render.image_settings.file_format = "PNG"; S.render.image_settings.color_mode = "RGBA"
sh = S.display.shading
sh.light = "STUDIO"; sh.color_type = "MATERIAL"; sh.show_object_outline = True; sh.object_outline_color = (0.11, 0.10, 0.09)
sh.show_shadows = False; sh.show_cavity = False; sh.show_specular_highlight = False
S.view_settings.view_transform = "Standard"; S.view_settings.exposure = 0.45; S.display.render_aa = "32"
SW = [34, 0, -34, 0]; BOB = [0.0, 0.06, 0.0, 0.06]
def shoot(name): S.render.filepath = f"{OUT}/{name}.png"; bpy.ops.render.render(write_still=True)
def walk(prefix):
    for name, heading in (("se", 0), ("ne", 90)):
        root.rotation_euler = (0, 0, math.radians(heading))
        for f in range(4):
            s = math.radians(SW[f])
            limbs["L"][1].rotation_euler = (s, 0, 0); limbs["R"][1].rotation_euler = (-s, 0, 0)
            limbs["L"][0].rotation_euler = (-s * 0.8, 0, 0); limbs["R"][0].rotation_euler = (s * 0.8, 0, 0)
            body.location = (0, 0, BOB[f]); body.rotation_euler = (0, 0, s * 0.12)
            shoot(f"{prefix}-{name}-{f}")
walk("soldier")
# 깃발병(ack): 같은 병정이 등에 초록 깃발을 꽂음
body.location = (0, 0, 0); body.rotation_euler = (0, 0, 0); bpy.context.view_layer.update()
add("box", "wood", (0.16, -0.30, 1.95), (0.07, 0.07, 1.9), body)
add("box", "green", (-0.22, -0.30, 2.62), (0.74, 0.05, 0.50), body)
walk("flag")
# 전령 자동차(명령)
for o in list(bpy.data.objects):
    if o is not cam: bpy.data.objects.remove(o, do_unlink=True)
root = pivot((0, 0, 0)); bpy.context.view_layer.update()
add("box", "violet", (0, 0, 0.62), (1.05, 1.85, 0.50), root)
add("box", "violet", (0, -0.12, 1.08), (0.95, 1.0, 0.46), root)
add("box", "glass", (0, 0.385, 1.10), (0.78, 0.04, 0.30), root); add("box", "glass", (0, -0.625, 1.10), (0.78, 0.04, 0.30), root)
for x in (-0.48, 0.48): add("box", "glass", (x, -0.12, 1.10), (0.04, 0.74, 0.28), root)
for x in (-0.33, 0.33): add("box", "flame", (x, 0.93, 0.66), (0.20, 0.05, 0.16), root)
add("box", "black", (0, 0.93, 0.44), (0.9, 0.08, 0.12), root)
for x in (-0.55, 0.55):
    for y in (-0.55, 0.58): add("cyl", "black", (x, y, 0.30), (0.30, 0.30, 0.20), root, (0, math.radians(90), 0))
add("box", "paper", (0, -0.12, 1.36), (0.50, 0.36, 0.08), root); add("box", "red", (0, -0.12, 1.41), (0.12, 0.12, 0.03), root)   # 지붕 위 편지
for name, heading in (("se", 0), ("ne", 90)):
    root.rotation_euler = (0, 0, math.radians(heading)); shoot(f"car-{name}-0")
# 로켓(경보): 오른쪽 아래로 날아감. 불꽃 길이만 다른 2컷
for o in list(bpy.data.objects):
    if o is not cam: bpy.data.objects.remove(o, do_unlink=True)
root = pivot((0, 0, 0)); bpy.context.view_layer.update()
z = 1.3
add("box", "white", (0, 0, z), (0.52, 1.5, 0.52), root)
add("box", "red", (0, 0.92, z), (0.44, 0.36, 0.44), root); add("box", "red", (0, 1.16, z), (0.26, 0.22, 0.26), root)       # 머리
add("box", "red", (0, -0.2, z), (0.56, 0.22, 0.56), root)
add("sph", "glass", (0, 0.35, z + 0.27), (0.14, 0.14, 0.05), root)
for dx, dz in ((0.36, 0), (-0.36, 0), (0, 0.36), (0, -0.36)): add("box", "red", (dx, -0.62, z + dz), (0.30 if dx else 0.08, 0.42, 0.30 if dz else 0.08), root)
fl = [add("box", "flame", (0, -0.95, z), (0.34, 0.36, 0.34), root), add("box", "red", (0, -1.2, z), (0.2, 0.3, 0.2), root)]
shoot("rocket-se-0")
add("box", "flame", (0, -1.25, z), (0.30, 0.5, 0.30), root); add("box", "red", (0, -1.6, z), (0.18, 0.3, 0.18), root)
shoot("rocket-se-1")
# 우체국 직원: 책상 앞에 앉아 도장을 찍음 (쉬는 자세 1컷 + 도장을 들었다 찍는 2컷)
for o in list(bpy.data.objects):
    if o is not cam: bpy.data.objects.remove(o, do_unlink=True)
soldier()
root.location = (0, -0.35, -0.22)                                  # 의자에 앉은 높이
for side in ("L", "R"): limbs[side][1].rotation_euler = (math.radians(88), 0, 0)       # 다리를 앞으로
bpy.context.view_layer.update()
desk = pivot((0, 0, 0)); bpy.context.view_layer.update()
add("box", "wood", (0, -0.55, 0.26), (0.70, 0.60, 0.50), desk)      # 의자
add("box", "wood", (0, -0.86, 0.80), (0.70, 0.12, 0.90), desk)      # 등받이
add("box", "wood", (0, 0.62, 0.92), (1.9, 0.95, 0.14), desk)       # 책상 상판
for x in (-0.8, 0.8): add("box", "wood", (x, 0.62, 0.44), (0.16, 0.80, 0.86), desk)
add("box", "wood", (0, 1.06, 0.55), (1.9, 0.07, 0.66), desk)        # 책상 앞판
add("box", "white", (0, 1.105, 0.56), (1.25, 0.03, 0.50), desk)     # 앞판의 명패 자리 (맡은 일 그림은 화면에서 그려 넣음)
add("box", "paper", (-0.50, 0.62, 1.05), (0.50, 0.40, 0.14), desk)  # 편지 더미
add("box", "white", (0.34, 0.66, 1.005), (0.46, 0.34, 0.03), desk)  # 도장 찍을 편지
add("box", "red", (0.34, 0.60, 1.025), (0.12, 0.12, 0.02), desk)
stamp = add("box", "black", (0.43, 0, 0.62), (0.16, 0.16, 0.22), limbs["R"][0])
for f, (l, r) in enumerate(((55, 55), (55, 125), (55, 62))):
    limbs["L"][0].rotation_euler = (math.radians(l), 0, 0); limbs["R"][0].rotation_euler = (math.radians(r), 0, 0)
    shoot(f"clerk-se-{f}")
