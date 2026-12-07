using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using SuperLine;
using SuperLine.Multiplayer;
using SuperLine.Unity;
using UnityEngine;

// The Unity Web check: signs up (or signs back in from PlayerPrefs) against examples/game-arena-fast, joins a world,
// walks, and logs one `SLWEB {json}` line per phase to the browser console. Page query: ?server=ws://…/ws&fast=1.
// Built by WebCheckBuild.Build (Assets/Editor); the scene holds nothing else.
public class WebCheck : MonoBehaviour
{
    class Def : WorldDefinition<JToken, JToken>
    {
        public override bool IsFast(JToken command) => true;
    }

    const int Moves = 50;

    float t0;
    readonly List<string> errors = new List<string>();

    static string Query(string key, string fallback)
    {
        var url = Application.absoluteURL ?? "";
        var q = url.IndexOf('?');
        if (q < 0) return fallback;
        foreach (var part in url.Substring(q + 1).Split('&'))
        {
            var kv = part.Split(new[] { '=' }, 2);
            if (kv.Length == 2 && kv[0] == key) return Uri.UnescapeDataString(kv[1]);
        }
        return fallback;
    }

    void Log(string phase, JObject data)
    {
        data["phase"] = phase;
        data["ms"] = (int)((Time.realtimeSinceStartup - t0) * 1000);
        Debug.Log("SLWEB " + data.ToString(Formatting.None));
    }

    static IEnumerator Wait(Task task, float seconds)
    {
        var until = Time.realtimeSinceStartup + seconds;
        while (!task.IsCompleted && Time.realtimeSinceStartup < until) yield return null;
    }

    static string Why(Task t) => t.IsCompleted ? t.Exception?.InnerException?.Message ?? "canceled" : "timed out";

    IEnumerator Start()
    {
        t0 = Time.realtimeSinceStartup;
        var server = Query("server", "ws://localhost:8787/ws");
        var fast = Query("fast", "0") == "1";
        Log("start", new JObject { ["server"] = server, ["fast"] = fast, ["platform"] = Application.platform.ToString(), ["scheduler"] = SuperLine.Scheduler.Default.GetType().Name });

        var auth = new AuthClient(new AuthClientOptions
        {
            AuthedRole = "user",
            Storage = new PlayerPrefsTokenStorage("superline.webcheck.token"),
            Connect = (role, ps) =>
            {
                var c = new SuperLineClient(new SuperLineClientOptions { Transport = new WebSocketTransport(server), Role = role, Params = ps, KeepaliveMs = 5_000 });
                c.Error += (e, kind) => errors.Add($"{kind}: {e.Message}");
                c.Connected += () => Log("connected", new JObject { ["role"] = role });
                c.Disconnected += (code, _) => Log("disconnected", new JObject { ["role"] = role, ["code"] = code });
                return c;
            },
        });
        yield return Wait(auth.Ready, 10);
        if (!auth.Ready.IsCompletedSuccessfully)
        {
            Fail("auth.Ready " + Why(auth.Ready));
            yield break;
        }
        var restored = auth.State.Status == AuthStatus.Authed;
        if (!restored)
        {
            var n = UnityEngine.Random.Range(100000, 999999);
            var signUp = auth.SignUp($"web{n}@check.invalid", "web-check-password", "web" + n);
            yield return Wait(signUp, 10);
            if (!signUp.IsCompletedSuccessfully)
            {
                Fail("signUp " + Why(signUp));
                yield break;
            }
        }
        Log("auth", new JObject { ["restored"] = restored, ["user"] = auth.State.UserId });

        var mp = new MultiplayerClient<JToken, JToken, object>(auth.Client, new Def(), new MultiplayerClientOptions { FastPath = fast ? new CloudflareFastPath() : null });
        var join = mp.Join("web-check");
        yield return Wait(join, 10);
        if (!join.IsCompletedSuccessfully)
        {
            Fail("join " + Why(join));
            yield break;
        }
        var w = join.Result;
        var frames = 0;
        w.Frame += _ => frames++;
        Log("joined", new JObject { ["seat"] = w.SeatId, ["tick"] = w.Tick, ["tickRate"] = w.TickRate });

        if (fast)
        {
            var until = Time.realtimeSinceStartup + 20;
            while (!w.Stats().FastPath && Time.realtimeSinceStartup < until) yield return null;
            Log("fast", new JObject { ["up"] = w.Stats().FastPath });
        }

        var sent = new List<Task<CommandResult>>();
        for (var i = 0; i < Moves; i++)
        {
            sent.Add(w.Send(new JObject { ["x"] = i % 2 == 0 ? 1 : -1, ["y"] = 0 }));
            yield return new WaitForSecondsRealtime(0.1f);
        }
        var all = Task.WhenAll(sent);
        yield return Wait(all, 10);
        var results = sent.Where(t => t.IsCompletedSuccessfully).Select(t => t.Result).ToList();
        yield return new WaitForSecondsRealtime(1f);
        var s = w.Stats();
        var handled = results.Count(r => r.Handled);
        var applied = results.Count(r => r.Applied);
        var superseded = results.Count(r => r.Code == "SUPERSEDED");
        var pass = results.Count == Moves && handled + applied + superseded == Moves && frames > 0 && (!fast || s.FastPath) && errors.Count == 0;
        Log("result", new JObject
        {
            ["pass"] = pass,
            ["route"] = s.FastPath ? "fast" : "connection",
            ["frames"] = frames,
            ["fps"] = Math.Round(s.FramesPerSecond, 1),
            ["rttMs"] = s.RttMs == null ? null : (JToken)Math.Round(s.RttMs.Value, 1),
            ["sent"] = Moves,
            ["settled"] = results.Count,
            ["handled"] = handled,
            ["applied"] = applied,
            ["superseded"] = superseded,
            ["fastLost"] = s.FastFramesLost,
            ["fallbacks"] = s.FastFallbacks,
            ["errors"] = new JArray(errors),
        });
        var leave = w.Leave();
        yield return Wait(leave, 3);
        mp.Close();
        Log("done", new JObject { ["left"] = leave.IsCompletedSuccessfully });
    }

    void Fail(string why) => Log("result", new JObject { ["pass"] = false, ["error"] = why, ["errors"] = new JArray(errors) });
}
