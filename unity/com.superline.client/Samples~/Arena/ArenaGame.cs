using System;
using System.Collections.Generic;
using SuperLine.Multiplayer;
using SuperLine.Unity;
using UnityEngine;
#if ENABLE_INPUT_SYSTEM
using UnityEngine.InputSystem;
#endif

namespace SuperLine.Samples.Arena
{
    /// <summary>
    /// Plays examples/game-arena-fast from Unity: signs in (or signs up) with plugin-auth, joins a world, walks with
    /// WASD or the arrow keys, and draws the arena with primitives. Add it to an empty scene and press Play.
    /// </summary>
    public sealed class ArenaGame : MonoBehaviour
    {
        [Tooltip("The example server's WebSocket, `pnpm start` in examples/game-arena-fast.")]
        public string serverUrl = "ws://localhost:8080/ws";
        public string world = "lobby";
        public string email = "unity@example.com";
        public string password = "unity-arena-1";
        public string displayName = "unity";
        [Tooltip("Use the Cloudflare SFU fast path when the server has one.")]
        public bool fastPath = true;

        AuthClient auth;
        MultiplayerClient<ArenaState, Walk, Point> mp;
        World<ArenaState, Walk, Point> w;
        string status = "connecting";
        (double x, double y) sent = (double.NaN, double.NaN);
        readonly Dictionary<string, Transform> drawn = new Dictionary<string, Transform>();
        readonly List<GameObject> walls = new List<GameObject>();
        int wallCount = -1;

        async void Start()
        {
            SetUpCamera();
            auth = new AuthClient(new AuthClientOptions
            {
                AuthedRole = "user",
                Storage = new PlayerPrefsTokenStorage("superline.arena.token"),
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
                    status = "signing in";
                    try
                    {
                        await auth.SignIn(email, password);
                    }
                    catch (SuperLineError)
                    {
                        await auth.SignUp(email, password, displayName);
                    }
                }
                status = "joining " + world;
                mp = new MultiplayerClient<ArenaState, Walk, Point>(auth.Client, new ArenaWorld(), new MultiplayerClientOptions
                {
                    ClockEveryMs = 1000,
                    FastPath = fastPath ? new CloudflareFastPath() : null,
                });
                w = await mp.Join(world);
                w.Closed += (reason, detail) => status = $"left the world: {reason} {detail}";
                status = null;
            }
            catch (Exception e)
            {
                status = "failed: " + e.Message;
            }
        }

        void Update()
        {
            if (w == null || w.ClosedReason != null) return;
            var input = ReadInput();
            if (input.x != sent.x || input.y != sent.y)
            {
                sent = input;
                _ = w.Send(new Walk { X = input.x, Y = input.y });
            }
            var state = w.State;
            if (state.Walls.Count != wallCount) DrawWalls(state.Walls);
            var seen = new HashSet<string> { "ball" };
            Place("ball", PrimitiveType.Sphere, ArenaWorld.BallRadius * 2, Color.white);
            foreach (var id in state.Players.Keys)
            {
                seen.Add(id);
                Place(id, PrimitiveType.Cylinder, ArenaWorld.PlayerRadius * 2, id == w.SeatId ? new Color(1f, 0.6f, 0.1f) : new Color(0.3f, 0.6f, 1f));
            }
            foreach (var id in new List<string>(drawn.Keys))
            {
                if (seen.Contains(id)) continue;
                Destroy(drawn[id].gameObject);
                drawn.Remove(id);
            }
        }

        void Place(string id, PrimitiveType shape, double size, Color color)
        {
            if (!w.TryAt(id, out var at)) return;
            if (!drawn.TryGetValue(id, out var t))
            {
                var go = GameObject.CreatePrimitive(shape);
                go.name = id;
                go.GetComponent<Renderer>().material.color = color;
                t = go.transform;
                t.localScale = new Vector3((float)size, shape == PrimitiveType.Cylinder ? 0.5f : (float)size, (float)size);
                drawn[id] = t;
            }
            t.position = new Vector3((float)at.X, 0.5f, -(float)at.Y);
        }

        void DrawWalls(List<Wall> list)
        {
            foreach (var go in walls) Destroy(go);
            walls.Clear();
            foreach (var wall in list)
            {
                var go = GameObject.CreatePrimitive(PrimitiveType.Cube);
                go.name = "wall";
                go.transform.localScale = new Vector3((float)wall.W, 1, (float)wall.H);
                go.transform.position = new Vector3((float)(wall.X + wall.W / 2), 0.5f, -(float)(wall.Y + wall.H / 2));
                go.GetComponent<Renderer>().material.color = new Color(0.25f, 0.25f, 0.3f);
                walls.Add(go);
            }
            wallCount = list.Count;
        }

        static (double x, double y) ReadInput()
        {
            float x = 0, y = 0;
#if ENABLE_INPUT_SYSTEM
            var k = Keyboard.current;
            if (k != null)
            {
                if (k.aKey.isPressed || k.leftArrowKey.isPressed) x -= 1;
                if (k.dKey.isPressed || k.rightArrowKey.isPressed) x += 1;
                if (k.wKey.isPressed || k.upArrowKey.isPressed) y -= 1;
                if (k.sKey.isPressed || k.downArrowKey.isPressed) y += 1;
            }
#else
            x = Input.GetAxisRaw("Horizontal");
            y = -Input.GetAxisRaw("Vertical");
#endif
            return (x, y);
        }

        void SetUpCamera()
        {
            var cam = Camera.main;
            if (cam == null) cam = new GameObject("Camera").AddComponent<Camera>();
            cam.orthographic = true;
            cam.orthographicSize = (float)ArenaWorld.Height / 2 + 1;
            cam.transform.position = new Vector3((float)ArenaWorld.Width / 2, 20, -(float)ArenaWorld.Height / 2);
            cam.transform.rotation = Quaternion.Euler(90, 0, 0);
            cam.clearFlags = CameraClearFlags.SolidColor;
            cam.backgroundColor = new Color(0.1f, 0.12f, 0.1f);
        }

        void OnGUI()
        {
            var lines = new List<string>();
            if (status != null) lines.Add(status);
            if (w != null)
            {
                var s = w.Stats();
                lines.Add($"{w.SeatId} in {w.Id} · {(s.FastPath ? "fast path" : "WebSocket")}");
                lines.Add($"rtt {s.RttMs:F0} ms · {s.FramesPerSecond:F0} frames/s · {s.FrameBytes} B · delay {s.RenderDelayMs:F0} ms");
                lines.Add($"lead {s.PredictionLeadTicks:F1} ticks · correction {s.Correction:F2} · lost {s.FastFramesLost}");
            }
            GUI.Label(new Rect(10, 10, 600, 80), string.Join("\n", lines));
        }

        void OnDestroy()
        {
            mp?.Close();
            auth?.Client.Close();
        }
    }
}
