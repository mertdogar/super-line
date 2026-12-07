using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Text;
using SuperLine;
using SuperLine.Multiplayer;
using SuperLine.Unity;
using UnityEngine;
using UnityEngine.InputSystem;

namespace Kart
{
    /// <summary>
    /// Races in examples/game-kart: signs in (or signs up) with plugin-auth, joins the race on this build's track, drives
    /// with WASD or the arrow keys (space brakes), predicts its own kart with Jolt and draws every other kart and crate
    /// from the server's frames.
    /// </summary>
    public sealed class KartGame : MonoBehaviour
    {
        [Tooltip("The example server's WebSocket: `pnpm start` in examples/game-kart.")]
        public string serverUrl = "ws://localhost:8080/ws";
        [Tooltip("The race joins the world <race>@<SHA-256 of the track file>.")]
        public string race = "oval";
        [Tooltip("The track file this build drives, written by Kart > Export Track.")]
        public TextAsset trackFile;
        [Tooltip("Ask for the player's name before joining. Off: join at once as the account below.")]
        public bool lobby = true;
        public string email = "kart@example.com";
        public string password = "kart-racer-1";
        public string displayName = "unity";
        [Tooltip("Use the Cloudflare SFU fast path when the server has one.")]
        public bool fastPath = true;
        [Tooltip("Keep the access token between launches.")]
        public bool rememberSignIn = true;
        [Tooltip("The karts' and crates' material, tinted per object. A player build has no default material for URP, so without one they draw magenta.")]
        public Material material;
        [Tooltip("Log the connection's stats, corrections and drawing cost once a second, as one JSON line.")]
        public bool logStats;

        static readonly Vector3 KartSize = new Vector3(1.2f, 0.5f, 1.8f);
        const float CrateSize = 0.8f;
        const string NameKey = "superline.kart.name";
        const int MaxName = 16;
        const float CameraBack = 7;
        const float CameraUp = 3;
        const float CameraFollow = 5;
        /// <summary>A correction of the drawn own kart fades with this time constant: about 95% gone in 100 ms.</summary>
        const float BlendSeconds = 0.033f;

        /// <summary>When set, driven instead of the keyboard.</summary>
        public Drive Autopilot { get; set; }
        public World<KartState, Drive, Pose> World { get; private set; }
        public string Status { get; private set; }
        /// <summary>The drawn kart of this player, once it has one.</summary>
        public Transform OwnKart { get; private set; }
        /// <summary>How far the latest re-run of the prediction moved the own kart, metres; counted by <see cref="Corrections"/>.</summary>
        public double LastCorrection { get; private set; }
        public int Corrections { get; private set; }
        /// <summary>Milliseconds the own kart's drawing took this frame, the prediction's re-stepping included.</summary>
        public double PredictMs { get; private set; }

        AuthClient auth;
        KartSim sim;
        KartWorld def;
        Vector3 blendOffset;
        Quaternion blendRotation = Quaternion.identity;
        MultiplayerClient<KartState, Drive, Pose> mp;
        int gates;
        bool racing;
        string typed;
        Drive sent;
        readonly Dictionary<string, Transform> drawn = new Dictionary<string, Transform>();

        void Awake()
        {
#if UNITY_WEBGL && !UNITY_EDITOR
            // The Web player races on the server that served its page. The page's query can override that and the rest,
            // for a build served from elsewhere and for automated runs: ?server=ws://…&player=name&fast=0&stats=1.
            var url = Application.absoluteURL;
            var page = new Uri(url);
            serverUrl = $"{(page.Scheme == "https" ? "wss" : "ws")}://{page.Authority}/ws";
            var q = url.IndexOf('?');
            if (q < 0) return;
            foreach (var pair in url.Substring(q + 1).Split('#')[0].Split('&'))
            {
                var eq = pair.IndexOf('=');
                if (eq < 0) continue;
                var value = Uri.UnescapeDataString(pair.Substring(eq + 1));
                switch (pair.Substring(0, eq))
                {
                    case "server": serverUrl = value; break;
                    case "player": Name(value); lobby = false; break;
                    case "fast": fastPath = value != "0"; break;
                    case "stats": logStats = value == "1"; break;
                }
            }
#endif
        }

        void Start()
        {
            typed = PlayerPrefs.GetString(NameKey, "");
            if (!lobby) Race();
        }

        /// <summary>The account of a typed name: one per name, whatever characters it has.</summary>
        void Name(string name)
        {
            displayName = name;
            email = $"kart-{BitConverter.ToString(Encoding.UTF8.GetBytes(name.ToLowerInvariant())).Replace("-", "").ToLowerInvariant()}@example.com";
        }

        async void Race()
        {
            racing = true;
            Status = "connecting";
            var bytes = trackFile.bytes;
            var track = TrackFile.Parse(bytes);
            gates = track.Checkpoints.Count;
            var worldId = $"{race}@{TrackFile.Sha256(bytes)}";
            auth = new AuthClient(new AuthClientOptions
            {
                AuthedRole = "user",
                Storage = rememberSignIn ? new PlayerPrefsTokenStorage("superline.kart.token." + email) : null,
                Connect = (role, ps) => new SuperLineClient(new SuperLineClientOptions
                {
                    Transport = new WebSocketTransport(serverUrl),
                    Role = role,
                    Params = ps,
                    KeepaliveMs = 30_000,
                }),
            });
            try
            {
                await auth.Ready;
                if (auth.State.Status != AuthStatus.Authed)
                {
                    Status = "signing in";
                    try
                    {
                        await auth.SignIn(email, password);
                    }
                    catch (SuperLineError)
                    {
                        await auth.SignUp(email, password, displayName);
                    }
                }
                Status = "joining " + worldId;
                sim = new KartSim(track);
                def = new KartWorld(sim);
                mp = new MultiplayerClient<KartState, Drive, Pose>(auth.Client, def, new MultiplayerClientOptions
                {
                    ClockEveryMs = 1000,
                    FastPath = fastPath ? new CloudflareFastPath() : null,
                });
                var world = await mp.Join(worldId);
                def.Player = world.SeatId;
                World = world;
                World.Closed += (reason, detail) => Status = $"left the race: {reason} {detail}";
                Status = null;
            }
            catch (SuperLineError e)
            {
                Status = $"{e.Code}: {e.Message}";
            }
            catch (Exception e)
            {
                Status = "failed: " + e.Message;
            }
        }

        void Update()
        {
            var w = World;
            if (w == null || w.ClosedReason != null) return;
            var input = Autopilot ?? ReadInput();
            if (sent == null || input.Steer != sent.Steer || input.Throttle != sent.Throttle || input.Brake != sent.Brake)
            {
                sent = input;
                _ = w.Send(input);
            }

            var state = w.State;
            var seen = new HashSet<string>();
            foreach (var player in state.Seats.Keys)
            {
                seen.Add(player);
                var own = player == w.SeatId;
                var started = Stopwatch.GetTimestamp();
                var t = Place(player, KartSize, own ? new Color(1f, 0.55f, 0.1f) : new Color(0.25f, 0.55f, 1f));
                if (!own || t == null) continue;
                PredictMs = (Stopwatch.GetTimestamp() - started) * 1000.0 / Stopwatch.Frequency;
                OwnKart = t;
                Blend(t);
            }
            if (logStats) LogStats(w);
            for (var i = 0; i < state.Props.Count; i++)
            {
                var id = KartWorld.PropId(i);
                seen.Add(id);
                Place(id, Vector3.one * CrateSize, new Color(0.7f, 0.45f, 0.2f));
            }
            foreach (var id in new List<string>(drawn.Keys))
            {
                if (seen.Contains(id)) continue;
                Destroy(drawn[id].gameObject);
                drawn.Remove(id);
            }
        }

        void LateUpdate()
        {
            var cam = Camera.main;
            if (OwnKart == null || cam == null) return;
            var forward = Vector3.ProjectOnPlane(OwnKart.forward, Vector3.up).normalized;
            var target = OwnKart.position - forward * CameraBack + Vector3.up * CameraUp;
            cam.transform.position = Vector3.Lerp(cam.transform.position, target, 1 - Mathf.Exp(-CameraFollow * Time.deltaTime));
            cam.transform.LookAt(OwnKart.position + Vector3.up);
        }

        /// <summary>The own kart is drawn at its prediction plus an offset that hides each correction and fades out.</summary>
        void Blend(Transform t)
        {
            if (def.TryTakeCorrection(out var before, out var after))
            {
                var b = before.Mirrored;
                var a = after.Mirrored;
                var moved = new Vector3((float)(b.Position.X - a.Position.X), (float)(b.Position.Y - a.Position.Y), (float)(b.Position.Z - a.Position.Z));
                LastCorrection = moved.magnitude;
                Corrections++;
                blendOffset += moved;
                blendRotation = Unity(b.Rotation) * Quaternion.Inverse(Unity(a.Rotation)) * blendRotation;
            }
            var fade = Mathf.Exp(-Time.deltaTime / BlendSeconds);
            blendOffset *= fade;
            blendRotation = Quaternion.Slerp(Quaternion.identity, blendRotation, fade);
            t.SetPositionAndRotation(t.position + blendOffset, blendRotation * t.rotation);
        }

        readonly List<double> loggedCorrections = new List<double>();
        readonly List<double> loggedPredictMs = new List<double>();
        KartState loggedState;
        float loggedAt;
        bool loggedFastPath;

        void LogStats(World<KartState, Drive, Pose> w)
        {
            var s = w.Stats();
            loggedPredictMs.Add(PredictMs);
            if (!ReferenceEquals(w.State, loggedState))
            {
                loggedState = w.State;
                if (s.Correction.HasValue) loggedCorrections.Add(s.Correction.Value);
            }
            if (Time.realtimeSinceStartup - loggedAt < 1 && s.FastPath == loggedFastPath) return;
            loggedAt = Time.realtimeSinceStartup;
            loggedFastPath = s.FastPath;
            var positions = new Newtonsoft.Json.Linq.JObject();
            foreach (var player in w.State.Seats.Keys)
            {
                var kart = w.State.KartOf(player);
                if (kart == null) continue;
                var p = KartBody.Decode(kart.Body).Position;
                positions[player] = new Newtonsoft.Json.Linq.JArray(Math.Round(p.X, 2), Math.Round(p.Z, 2));
            }
            var line = new Newtonsoft.Json.Linq.JObject
            {
                ["t"] = Math.Round(Time.realtimeSinceStartup, 3),
                ["seat"] = w.SeatId,
                ["karts"] = w.State.Seats.Count,
                ["fastPath"] = s.FastPath,
                ["rttMs"] = s.RttMs,
                ["framesPerSecond"] = s.FramesPerSecond,
                ["frameBytes"] = s.FrameBytes,
                ["fastFramesLost"] = s.FastFramesLost,
                ["fastFallbacks"] = s.FastFallbacks,
                ["commands"] = s.CommandsSent,
                ["positions"] = positions,
                ["corrections"] = new Newtonsoft.Json.Linq.JArray(loggedCorrections.ConvertAll(x => (object)Math.Round(x, 5)).ToArray()),
                ["predictMs"] = new Newtonsoft.Json.Linq.JArray(loggedPredictMs.ConvertAll(x => (object)Math.Round(x, 3)).ToArray()),
            };
            loggedCorrections.Clear();
            loggedPredictMs.Clear();
            UnityEngine.Debug.Log("[KartStats] " + line.ToString(Newtonsoft.Json.Formatting.None));
        }

        static Quaternion Unity(Quat q) => new Quaternion((float)q.X, (float)q.Y, (float)q.Z, (float)q.W);

        Transform Place(string id, Vector3 size, Color color)
        {
            if (!World.TryAt(id, out var pose)) return null;
            if (!drawn.TryGetValue(id, out var t))
            {
                var go = GameObject.CreatePrimitive(PrimitiveType.Cube);
                go.name = id;
                Destroy(go.GetComponent<Collider>());
                var r = go.GetComponent<Renderer>();
                if (material != null) r.sharedMaterial = material;
                r.material.color = color;
                t = go.transform;
                t.localScale = size;
                drawn[id] = t;
            }
            t.SetPositionAndRotation(
                new Vector3((float)pose.X, (float)pose.Y, (float)pose.Z),
                new Quaternion((float)pose.Rotation.X, (float)pose.Rotation.Y, (float)pose.Rotation.Z, (float)pose.Rotation.W));
            return t;
        }

        static Drive ReadInput()
        {
            var d = new Drive();
            var k = Keyboard.current;
            if (k == null) return d;
            if (k.aKey.isPressed || k.leftArrowKey.isPressed) d.Steer -= 1;
            if (k.dKey.isPressed || k.rightArrowKey.isPressed) d.Steer += 1;
            if (k.wKey.isPressed || k.upArrowKey.isPressed) d.Throttle += 1;
            if (k.sKey.isPressed || k.downArrowKey.isPressed) d.Throttle -= 1;
            if (k.spaceKey.isPressed) d.Brake = 1;
            return d;
        }

        void Lobby(float scale)
        {
            var label = new GUIStyle(GUI.skin.label) { fontSize = 22, alignment = TextAnchor.MiddleCenter };
            var field = new GUIStyle(GUI.skin.textField) { fontSize = 22, alignment = TextAnchor.MiddleLeft };
            var button = new GUIStyle(GUI.skin.button) { fontSize = 22 };
            var enter = Event.current.type == EventType.KeyDown && Event.current.keyCode is KeyCode.Return or KeyCode.KeypadEnter;
            GUILayout.BeginArea(new Rect(Screen.width / scale / 2 - 180, Screen.height / scale / 2 - 90, 360, 180), GUI.skin.box);
            GUILayout.Label("Your name", label, GUILayout.Height(40));
            GUI.SetNextControlName("name");
            typed = GUILayout.TextField(typed, MaxName, field, GUILayout.Height(40));
            GUILayout.Space(12);
            var name = typed.Trim();
            GUI.enabled = name.Length > 0;
            var go = GUILayout.Button("Race", button, GUILayout.Height(44)) || (enter && GUI.enabled);
            GUI.enabled = true;
            GUILayout.EndArea();
            if (GUI.GetNameOfFocusedControl() == "") GUI.FocusControl("name");
            if (!go) return;
            PlayerPrefs.SetString(NameKey, name);
            Name(name);
            Race();
        }

        void OnGUI()
        {
            // Screen pixels are device pixels: on a dense display unscaled text is half its size.
            var scale = Mathf.Max(1, Screen.height / 600f);
            GUI.matrix = Matrix4x4.Scale(new Vector3(scale, scale, 1));
            if (!racing)
            {
                Lobby(scale);
                return;
            }
            var lines = new List<string>();
            if (Status != null) lines.Add(Status);
            var w = World;
            if (w != null)
            {
                var me = w.State.KartOf(w.SeatId);
                if (me != null)
                {
                    var lap = me.Lap == 0 ? "on the grid" : $"lap {me.Lap}/{w.State.Laps}";
                    lines.Add(me.Place > 0 ? $"finished {Ordinal(me.Place)}" : $"{lap} · next checkpoint {me.Next + 1}/{gates}");
                }
                var s = w.Stats();
                lines.Add($"{w.Id.Substring(0, Math.Min(w.Id.Length, race.Length + 13))}… · {w.State.Seats.Count} karts · {(s.FastPath ? "fast path" : "WebSocket")}");
                lines.Add($"rtt {(s.RttMs.HasValue ? s.RttMs.Value.ToString("F0") : "?")} ms · {s.FramesPerSecond:F0} frames/s · {s.FrameBytes} B · delay {s.RenderDelayMs:F0} ms");
                lines.Add($"lost {s.FastFramesLost} · fallbacks {s.FastFallbacks} · commands {s.CommandsSent}");
                lines.Add($"correction {(s.Correction.HasValue ? s.Correction.Value.ToString("F3") : "?")} m · re-run {LastCorrection:F3} m · predict {PredictMs:F2} ms");
            }
            GUI.Label(new Rect(10, 10, 700, 100), string.Join("\n", lines));
        }

        static string Ordinal(int n) => n + (n % 100 is 11 or 12 or 13 ? "th" : (n % 10) switch { 1 => "st", 2 => "nd", 3 => "rd", _ => "th" });

        void OnDestroy()
        {
            mp?.Close();
            auth?.Client?.Close();
            sim?.Dispose();
        }
    }
}
