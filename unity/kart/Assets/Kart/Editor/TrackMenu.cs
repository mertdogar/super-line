using System;
using System.IO;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;

namespace Kart.Editor
{
    /// <summary>
    /// The scene is the single source of a track: Export Track writes the server's track file and its hash into
    /// examples/game-kart/tracks, and the copy this build joins with into Assets/Kart/Tracks.
    /// </summary>
    public static class TrackMenu
    {
        const string TrackAssets = "Assets/Kart/Tracks";
        const string Scenes = "Assets/Kart/Scenes";

        public static string ServerTracks => Path.GetFullPath(Path.Combine(Application.dataPath, "../../../examples/game-kart/tracks"));

        [MenuItem("Kart/Export Track")]
        public static void ExportMenu()
        {
            var hash = Export();
            EditorUtility.DisplayDialog("Track exported", $"sha256 {hash}", "OK");
        }

        /// <summary>Exports the open scene's track; returns the file's SHA-256.</summary>
        public static string Export()
        {
            var roots = UnityEngine.Object.FindObjectsByType<KartTrack>(FindObjectsInactive.Exclude);
            if (roots.Length != 1) throw new InvalidOperationException($"the open scene needs exactly one KartTrack, found {roots.Length}");
            var file = TrackScene.Collect(roots[0]);
            var bytes = file.ToBytes();
            var hash = TrackFile.Sha256(bytes);
            Directory.CreateDirectory(ServerTracks);
            File.WriteAllBytes(Path.Combine(ServerTracks, file.Name + ".json"), bytes);
            File.WriteAllText(Path.Combine(ServerTracks, file.Name + ".json.sha256"), $"{hash}  {file.Name}.json\n");
            var copy = $"{TrackAssets}/{file.Name}.json";
            File.WriteAllBytes(copy, bytes);
            AssetDatabase.ImportAsset(copy, ImportAssetOptions.ForceUpdate);
            var asset = AssetDatabase.LoadAssetAtPath<TextAsset>(copy);
            foreach (var game in UnityEngine.Object.FindObjectsByType<KartGame>(FindObjectsInactive.Include))
            {
                if (game.trackFile == asset) continue;
                game.trackFile = asset;
                EditorUtility.SetDirty(game);
                EditorSceneManager.MarkSceneDirty(game.gameObject.scene);
            }
            Debug.Log($"[Kart] exported {file.Name}: {bytes.Length} bytes, sha256 {hash}");
            return hash;
        }

        [MenuItem("Kart/Import Track From Server File…")]
        public static void ImportMenu()
        {
            var path = EditorUtility.OpenFilePanel("Track file", ServerTracks, "json");
            if (!string.IsNullOrEmpty(path)) Import(path);
        }

        /// <summary>Builds a new scene from a track file: the track's collision mesh and markers, a light, a camera, the game.</summary>
        public static string Import(string path)
        {
            var file = TrackFile.Parse(File.ReadAllBytes(path));
            var scene = EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Single);

            var mesh = TrackScene.MeshOf(file);
            var meshPath = $"{TrackAssets}/{file.Name}-collision.asset";
            AssetDatabase.DeleteAsset(meshPath);
            AssetDatabase.CreateAsset(mesh, meshPath);
            TrackScene.Build(file, mesh);

            var light = new GameObject("Sun").AddComponent<Light>();
            light.type = LightType.Directional;
            light.transform.rotation = Quaternion.Euler(50, -30, 0);
            var cam = new GameObject("Main Camera").AddComponent<Camera>();
            cam.tag = "MainCamera";
            cam.transform.SetPositionAndRotation(new Vector3(0, 60, -90), Quaternion.Euler(30, 0, 0));
            var game = new GameObject("Game").AddComponent<KartGame>();
            game.trackFile = AssetDatabase.LoadAssetAtPath<TextAsset>($"{TrackAssets}/{file.Name}.json");

            var scenePath = $"{Scenes}/{char.ToUpperInvariant(file.Name[0])}{file.Name.Substring(1)}.unity";
            EditorSceneManager.SaveScene(scene, scenePath);
            EditorBuildSettings.scenes = new[] { new EditorBuildSettingsScene(scenePath, true) };
            Debug.Log($"[Kart] imported {path} into {scenePath}");
            return scenePath;
        }

        /// <summary>Batch: build the oval's scene from the server's file, export it and save the scene.</summary>
        public static void Bootstrap()
        {
            var scenePath = Import(Path.Combine(ServerTracks, "oval.json"));
            Export();
            EditorSceneManager.SaveScene(EditorSceneManager.GetActiveScene(), scenePath);
        }
    }
}
