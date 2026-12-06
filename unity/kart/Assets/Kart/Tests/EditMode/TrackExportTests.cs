using System.IO;
using NUnit.Framework;
using Kart.Editor;
using UnityEditor.SceneManagement;
using UnityEngine;

namespace Kart.Tests
{
    public sealed class TrackExportTests
    {
        static byte[] ServerFile() => File.ReadAllBytes(Path.Combine(TrackMenu.ServerTracks, "oval.json"));

        [SetUp]
        public void EmptyScene() => EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Single);

        [Test]
        public void AnUnchangedSceneExportsTheSameBytes()
        {
            var file = TrackFile.Parse(ServerFile());
            var root = TrackScene.Build(file, TrackScene.MeshOf(file));
            var first = TrackScene.Collect(root).ToBytes();
            var second = TrackScene.Collect(root).ToBytes();
            Assert.That(second, Is.EqualTo(first));
        }

        [Test]
        public void TheServerFileRoundTripsThroughAScene()
        {
            var bytes = ServerFile();
            var file = TrackFile.Parse(bytes);
            var root = TrackScene.Build(file, TrackScene.MeshOf(file));
            Assert.That(System.Text.Encoding.UTF8.GetString(TrackScene.Collect(root).ToBytes()), Is.EqualTo(System.Text.Encoding.UTF8.GetString(bytes)));
        }

        [Test]
        public void TheBuildsCopyIsTheServersFile()
        {
            var copy = File.ReadAllBytes(Path.Combine(Application.dataPath, "Kart/Tracks/oval.json"));
            Assert.That(TrackFile.Sha256(copy), Is.EqualTo(TrackFile.Sha256(ServerFile())));
            var sum = File.ReadAllText(Path.Combine(TrackMenu.ServerTracks, "oval.json.sha256")).Split(' ')[0];
            Assert.That(sum, Is.EqualTo(TrackFile.Sha256(copy)));
        }

        [Test]
        public void MovingAMarkerChangesTheHash()
        {
            var file = TrackFile.Parse(ServerFile());
            var root = TrackScene.Build(file, TrackScene.MeshOf(file));
            var before = TrackFile.Sha256(TrackScene.Collect(root).ToBytes());
            root.GetComponentInChildren<TrackProp>().transform.position += Vector3.right * 0.01f;
            Assert.That(TrackFile.Sha256(TrackScene.Collect(root).ToBytes()), Is.Not.EqualTo(before));
        }

        [Test]
        public void WritesNumbersAsJavaScriptDoes()
        {
            Assert.That(TrackFile.Number(19), Is.EqualTo("19"));
            Assert.That(TrackFile.Number(-30), Is.EqualTo("-30"));
            Assert.That(TrackFile.Number(-0.00001), Is.EqualTo("0"));
            Assert.That(TrackFile.Number(18.634899139404297), Is.EqualTo("18.6349"));
            Assert.That(TrackFile.Number(0.6000000238418579), Is.EqualTo("0.6"));
            Assert.That(TrackFile.Number(0.0001), Is.EqualTo("0.0001"));
            Assert.That(TrackFile.Number(-8388.607), Is.EqualTo("-8388.607"));
        }
    }
}
