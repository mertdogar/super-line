using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Newtonsoft.Json.Linq;
using SuperLine;
using SuperLine.Multiplayer;
using SuperLine.Unity;
using UnityEngine;

// The Unity client's real-SFU check, against unity/test-server/e2e.ts on port 8791. Runs in Play mode when the session
// flag is set: UnityEditor.SessionState.SetString("superline.e2e", "world").
public class FastPathE2E : MonoBehaviour
{
    public class Dot { public double X { get; set; } }
    public class State { public Dictionary<string, Dot> Players { get; set; } public int Ticks { get; set; } }
    public class Move { public string Type { get; set; } = "move"; public double Dx { get; set; } public int Id { get; set; } }

    class E2EWorld : WorldDefinition<State, Move, Dot>
    {
        public override bool IsFast(Move command) => true;
        public override void OnCommand(State state, Move command, PlayerContext ctx)
        {
            if (state.Players.TryGetValue(ctx.Player, out var me)) me.X += command.Dx;
        }
        public override bool TryEntity(State state, string id, out Dot entity) => state.Players.TryGetValue(id, out entity);
        public override Dot Lerp(Dot from, Dot to, float alpha) => new() { X = from.X + (to.X - from.X) * alpha };
    }

    const int Moves = 40;

    [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.AfterSceneLoad)]
    static void Boot()
    {
#if UNITY_EDITOR
        if (UnityEditor.SessionState.GetString("superline.e2e", "") == "world") new GameObject("FastPathE2E").AddComponent<FastPathE2E>();
#endif
    }

    SuperLineClient client;
    MultiplayerClient<State, Move, Dot> mp;
    float t0;

    static void Log(string s) => Debug.Log("[E2E] " + s);
    int Ms() => (int)((Time.realtimeSinceStartup - t0) * 1000);

    IEnumerator Wait(Task task, float seconds)
    {
        var until = Time.realtimeSinceStartup + seconds;
        while (!task.IsCompleted && Time.realtimeSinceStartup < until) yield return null;
    }

    IEnumerator Start()
    {
        t0 = Time.realtimeSinceStartup;
        var user = "unity" + UnityEngine.Random.Range(1000, 9999);
        client = new SuperLineClient(new SuperLineClientOptions
        {
            Transport = new WebSocketTransport("ws://127.0.0.1:8791"),
            Role = "user",
            Params = new Dictionary<string, string> { ["user"] = user },
        });
        mp = new MultiplayerClient<State, Move, Dot>(client, new E2EWorld(), new MultiplayerClientOptions { FastPath = new CloudflareFastPath() });
        var join = mp.Join("w");
        yield return Wait(join, 10);
        if (!join.IsCompletedSuccessfully) { Fail("join " + join.Exception?.InnerException?.Message); yield break; }
        var w = join.Result;
        var frames = 0;
        w.Frame += _ => frames++;
        Log($"joined as {w.SeatId} in {Ms()} ms, tick {w.Tick}");

        var until = Time.realtimeSinceStartup + 20;
        while (!w.Stats().FastPath && Time.realtimeSinceStartup < until) yield return null;
        if (!w.Stats().FastPath) { Fail("fast path never came up"); yield break; }
        Log($"fast path up at {Ms()} ms");

        var sent = new List<Task<CommandResult>>();
        for (var i = 1; i <= Moves; i++)
        {
            sent.Add(w.Send(new Move { Dx = 1, Id = i }));
            yield return new WaitForSecondsRealtime(0.05f);
        }
        var all = Task.WhenAll(sent);
        yield return Wait(all, 10);
        if (!all.IsCompletedSuccessfully) { Fail("commands " + all.Exception?.InnerException?.Message); yield break; }
        var handledCount = all.Result.Count(r => r.Handled);
        var appliedCount = all.Result.Count(r => r.Applied);
        Log($"results: {handledCount} handled (fast), {appliedCount} applied (connection), {Moves - handledCount - appliedCount} other");

        until = Time.realtimeSinceStartup + 5;
        while (w.State.Players[user].X != Moves && Time.realtimeSinceStartup < until) yield return null;
        var ids = client.Request("handled", JValue.CreateNull());
        yield return Wait(ids, 5);
        var server = ids.IsCompletedSuccessfully ? ids.Result.ToObject<int[]>() : Array.Empty<int>();
        var once = server.SequenceEqual(Enumerable.Range(1, Moves));
        yield return new WaitForSecondsRealtime(1.2f);
        var s = w.Stats();
        Log($"x={w.State.Players[user].X} serverRanEachOnceInOrder={once} frames={frames} fps={s.FramesPerSecond:F1} rtt={s.RttMs:F1} ms " +
            $"lost={s.FastFramesLost} fallbacks={s.FastFallbacks} trimmed={s.FastPacketsTrimmed} frameBytes={s.FrameBytes}");
        Log("server stats " + s.Server?.ToString(Newtonsoft.Json.Formatting.None));
        var pass = w.State.Players[user].X == Moves && once && handledCount == Moves && s.FastPath && s.FastFallbacks == 0;
        Log(pass ? "RESULT PASS" : "RESULT FAIL");
        var leave = w.Leave();
        yield return Wait(leave, 3);
        mp.Close();
        client.Close();
    }

    void Fail(string why) => Log("RESULT FAIL " + why);

    void OnDestroy()
    {
        mp?.Close();
        client?.Close();
    }
}
