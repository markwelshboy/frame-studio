"""Retarget native MHR GLB pose rotations without replacing canonical geometry.

Only rotations and a global grounding translation are changed. Driver
proportions, skin, morph weights and camera translation are never copied.
"""
import numpy as np

from .neutral_reconstruction import Model, matrix_quat


def rotation(m):
    r = np.asarray(m[:3, :3], float)
    if not np.isfinite(r).all() or not np.allclose(r.T @ r, np.eye(3), atol=2e-5) or not np.isclose(np.linalg.det(r), 1, atol=2e-5):
        raise ValueError("Pose transfer requires unscaled, rigid native MHR transforms")
    u, _, vt = np.linalg.svd(r)
    return u @ vt


def bind_rotations(model):
    ibm = model.array(model.skin["inverseBindMatrices"]).reshape(-1, 4, 4).transpose(0, 2, 1)
    return {i: rotation(np.linalg.inv(ibm[k]))
            for k, node in enumerate(model.skin["joints"])
            for i in [int(model.nodes[node]["name"][5:])]}


def hierarchy(model):
    ids = {v: k for k, v in model.ids.items()}
    return {i: ids.get(model.parents.get(node), -1) for i, node in model.ids.items()}


def lengths(model, parents):
    return np.array([np.linalg.norm(model.joints[i]-model.joints[p])
                     for i,p in sorted(parents.items()) if p >= 0])


def transfer(canonical_bytes, driver_bytes):
    target, driver = Model(canonical_bytes), Model(driver_bytes)
    parents = hierarchy(target)
    if parents != hierarchy(driver):
        raise ValueError("Driver does not have the canonical MHR joint hierarchy")
    tb, db = bind_rotations(target), bind_rotations(driver)
    for model in (target, driver):
        for node in model.ids.values():
            rotation(model.world[node])
    original_lengths = lengths(target, parents)
    # Transfer each driver's world-space deformation relative to its own
    # bind axes; re-express in the target bind axes and target parent frame.
    desired = {i: rotation(driver.world[driver.ids[i]]) @ db[i].T @ tb[i]
               for i in target.ids}
    for i, node in target.ids.items():
        parent = parents[i]
        if parent >= 0:
            pr = desired[parent]
        else:
            p = target.parents.get(node)
            pr = rotation(target.world[p]) if p is not None else np.eye(3)
        target.nodes[node]["rotation"] = matrix_quat(pr.T @ desired[i])
    target.update()
    error = float(np.max(np.abs(lengths(target, parents)-original_lengths)))
    if error > 1e-5:
        raise ValueError("Canonical bone lengths changed; transfer aborted")
    max_angle = max(float(np.degrees(np.arccos(np.clip((np.trace(
        rotation(target.world[target.ids[i]]).T @ desired[i])-1)/2,-1,1)))) for i in target.ids)
    if max_angle > .01:
        raise ValueError("Transferred joint orientation check failed")
    # Match the driver's orientation, not its camera-dependent translation.
    # Ground the lowest skin point and center pelvis in X/Z; no contact solve.
    v = target.vertices()
    hip = target.joints[1]
    target.wrap(1., [-float(hip[0]), -float(v[:,1].min()), -float(hip[2])], "retarget_grounded")
    v = target.vertices()
    return target.encode(), {
        "method": "mhr-bind-relative-rotation-v1",
        "joint_count": 127,
        "max_bone_length_error_m": error,
        "max_orientation_error_deg": max_angle,
        "raw_bounds_m": (v.max(axis=0)-v.min(axis=0)).tolist(),
        "warnings": ["Driver orientation retained, including any perspective-related lean.",
                     "Canonical morph weights retained; no new pose-corrective morphs, surface contact or soft-body solve."]
    }
