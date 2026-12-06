using System.Collections.Generic;
using UnityEngine;
using UnityEngine.Rendering;

namespace Kart.Editor
{
    /// <summary>
    /// Between a track file (the server's frame: right-handed, counter-clockwise triangles) and a track in a Unity scene
    /// (left-handed): x flips, quaternions become (x, -y, -z, w) and every triangle's winding reverses.
    /// </summary>
    public static class TrackScene
    {
        /// <summary>A KartTrack root with one collision mesh and a marker per spawn, checkpoint and crate.</summary>
        public static KartTrack Build(TrackFile file, Mesh mesh)
        {
            var root = new GameObject("Track").AddComponent<KartTrack>();
            root.trackName = file.Name;

            var collision = new GameObject("Collision", typeof(MeshFilter), typeof(MeshRenderer), typeof(MeshCollider));
            collision.transform.SetParent(root.transform, false);
            collision.GetComponent<MeshFilter>().sharedMesh = mesh;
            collision.GetComponent<MeshCollider>().sharedMesh = mesh;
            var material = GraphicsSettings.currentRenderPipeline != null ? GraphicsSettings.currentRenderPipeline.defaultMaterial : null;
            if (material != null) collision.GetComponent<MeshRenderer>().sharedMaterial = material;

            var spawns = Group(root, "Spawns");
            for (var i = 0; i < file.Spawns.Count; i++) Marker<TrackSpawn>(spawns, $"Spawn {i}", file.Spawns[i]);
            var gates = Group(root, "Checkpoints");
            for (var i = 0; i < file.Checkpoints.Count; i++)
            {
                var g = file.Checkpoints[i];
                var gate = new GameObject(i == 0 ? "Start" : $"Checkpoint {i}").AddComponent<TrackGate>();
                gate.transform.SetParent(gates, false);
                gate.transform.SetPositionAndRotation(ToUnity(g.Position), Quaternion.LookRotation(ToUnity(g.Forward)));
                gate.halfWidth = (float)g.HalfWidth;
                gate.halfHeight = (float)g.HalfHeight;
            }
            var props = Group(root, "Props");
            for (var i = 0; i < file.Props.Count; i++) Marker<TrackProp>(props, $"Crate {i}", file.Props[i]);
            return root;
        }

        public static Mesh MeshOf(TrackFile file)
        {
            var vertices = new Vector3[file.Vertices.Count / 3];
            for (var i = 0; i < vertices.Length; i++)
                vertices[i] = ToUnity(new Vec3(file.Vertices[i * 3], file.Vertices[i * 3 + 1], file.Vertices[i * 3 + 2]));
            var triangles = new int[file.Indices.Count];
            for (var i = 0; i < triangles.Length; i += 3)
            {
                triangles[i] = file.Indices[i];
                triangles[i + 1] = file.Indices[i + 2];
                triangles[i + 2] = file.Indices[i + 1];
            }
            var mesh = new Mesh { name = file.Name, indexFormat = vertices.Length > 65535 ? IndexFormat.UInt32 : IndexFormat.UInt16 };
            mesh.vertices = vertices;
            mesh.triangles = triangles;
            mesh.RecalculateNormals();
            mesh.RecalculateBounds();
            return mesh;
        }

        /// <summary>The track file of a scene's track: every MeshCollider under the root, then its markers, in hierarchy order.</summary>
        public static TrackFile Collect(KartTrack root)
        {
            var file = new TrackFile { Name = root.trackName };
            foreach (var c in root.GetComponentsInChildren<MeshCollider>())
            {
                if (c.sharedMesh == null) continue;
                var m = c.transform.localToWorldMatrix;
                var at = file.Vertices.Count / 3;
                foreach (var v in c.sharedMesh.vertices)
                {
                    var p = FromUnity(m.MultiplyPoint3x4(v));
                    file.Vertices.Add(p.X);
                    file.Vertices.Add(p.Y);
                    file.Vertices.Add(p.Z);
                }
                var t = c.sharedMesh.triangles;
                for (var i = 0; i < t.Length; i += 3)
                {
                    file.Indices.Add(at + t[i]);
                    file.Indices.Add(at + t[i + 2]);
                    file.Indices.Add(at + t[i + 1]);
                }
            }
            foreach (var s in root.GetComponentsInChildren<TrackSpawn>()) file.Spawns.Add(Placed(s.transform));
            foreach (var g in root.GetComponentsInChildren<TrackGate>())
                file.Checkpoints.Add(new Gate
                {
                    Position = FromUnity(g.transform.position),
                    Forward = FromUnity(g.transform.forward),
                    HalfWidth = g.halfWidth,
                    HalfHeight = g.halfHeight,
                });
            foreach (var p in root.GetComponentsInChildren<TrackProp>()) file.Props.Add(Placed(p.transform));
            return file;
        }

        static Transform Group(KartTrack root, string name)
        {
            var t = new GameObject(name).transform;
            t.SetParent(root.transform, false);
            return t;
        }

        static void Marker<T>(Transform parent, string name, Placement p) where T : Component
        {
            var t = new GameObject(name).AddComponent<T>().transform;
            t.SetParent(parent, false);
            t.SetPositionAndRotation(ToUnity(p.Position), ToUnity(p.Rotation));
        }

        static Placement Placed(Transform t) => new Placement { Position = FromUnity(t.position), Rotation = FromUnity(t.rotation) };

        static Vector3 ToUnity(Vec3 v) => new Vector3((float)-v.X, (float)v.Y, (float)v.Z);
        static Quaternion ToUnity(Quat q) => new Quaternion((float)q.X, (float)-q.Y, (float)-q.Z, (float)q.W);
        static Vec3 FromUnity(Vector3 v) => new Vec3(-(double)v.x, v.y, v.z);
        static Quat FromUnity(Quaternion q) => new Quat(q.x, -(double)q.y, -(double)q.z, q.w);
    }
}
