using System;
using System.Linq;
using UnityEditor;
using UnityEditor.Build.Reporting;
using UnityEngine;

namespace Kart.Editor
{
    /// <summary>
    /// Batchmode Web build of the scenes in the build settings:
    /// <c>Unity -batchmode -projectPath unity/kart -buildTarget WebGL -executeMethod Kart.Editor.WebBuild.Build -quit</c>.
    /// Writes to <c>Build/Web</c> (not in git), or to the folder in KART_WEB_OUT.
    /// </summary>
    public static class WebBuild
    {
        public static void Build()
        {
            var output = Environment.GetEnvironmentVariable("KART_WEB_OUT");
            if (string.IsNullOrEmpty(output)) output = "Build/Web";
            var report = BuildPipeline.BuildPlayer(new BuildPlayerOptions
            {
                scenes = EditorBuildSettings.scenes.Where(s => s.enabled).Select(s => s.path).ToArray(),
                locationPathName = output,
                target = BuildTarget.WebGL,
                options = BuildOptions.None,
            });
            Debug.Log($"[Kart] Web build {report.summary.result}: {report.summary.totalErrors} errors, {report.summary.totalSize} bytes in {output}");
            if (Application.isBatchMode) EditorApplication.Exit(report.summary.result == BuildResult.Succeeded ? 0 : 1);
        }
    }
}
