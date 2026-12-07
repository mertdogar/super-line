using System;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;

// Builds the Unity Web check (Assets/Spike/WebCheck.cs) into the folder given by -buildOutput:
//   unity build unity/spike/UnitySpike --target WebGL --execute-method WebCheckBuild.Build -o <dir>
public static class WebCheckBuild
{
    const string Scene = "Assets/Scenes/WebCheck.unity";

    public static void Build()
    {
        var args = Environment.GetCommandLineArgs();
        var i = Array.IndexOf(args, "-buildOutput");
        if (i < 0 || i + 1 >= args.Length) throw new ArgumentException("Pass -buildOutput <dir>");
        var scene = EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Single);
        new GameObject("WebCheck").AddComponent<WebCheck>();
        new GameObject("Camera").AddComponent<Camera>();
        EditorSceneManager.SaveScene(scene, Scene);
        PlayerSettings.WebGL.compressionFormat = WebGLCompressionFormat.Disabled;
        var report = BuildPipeline.BuildPlayer(new BuildPlayerOptions
        {
            scenes = new[] { Scene },
            locationPathName = args[i + 1],
            target = BuildTarget.WebGL,
            options = BuildOptions.None,
        });
        Debug.Log($"WebCheckBuild: {report.summary.result}, {report.summary.totalErrors} errors, {report.summary.totalTime}");
        if (report.summary.result != UnityEditor.Build.Reporting.BuildResult.Succeeded) EditorApplication.Exit(1);
    }
}
