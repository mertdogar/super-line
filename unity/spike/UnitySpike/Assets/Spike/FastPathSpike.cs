#if !UNITY_WEBGL || UNITY_EDITOR
using System;
using System.Collections;
using System.Text;
using Unity.WebRTC;
using UnityEngine;
using UnityEngine.Networking;

// Spike: the client half of the Cloudflare SFU fast path on com.unity.webrtc, against unity/spike/relay.ts.
public class FastPathSpike : MonoBehaviour
{
    const string Base = "http://localhost:8790";

    [Serializable] class Opened { public string id; }
    [Serializable] class Signal { public string t; public string sdp; }
    [Serializable] class Reply { public string t; public string sdp; public int frame = -1; public int input = -1; public int maxBytes; }

    [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.AfterSceneLoad)]
    static void Boot()
    {
#if UNITY_EDITOR
        if (UnityEditor.SessionState.GetString("superline.e2e", "") == "spike") new GameObject("FastPathSpike").AddComponent<FastPathSpike>();
#endif
    }

    RTCPeerConnection pc;
    RTCDataChannel frame, input;
    string id;
    int frames, bigs, pongs, frameMin = int.MaxValue, frameMax = -1;
    double rttSum;
    float t0;

    static void Log(string s) => Debug.Log("[SPIKE] " + s);

    IEnumerator Start()
    {
        t0 = Time.realtimeSinceStartup;
        using (var r = Post("/open", ""))
        {
            yield return r.SendWebRequest();
            id = JsonUtility.FromJson<Opened>(r.downloadHandler.text).id;
        }
        Log("link " + id);

        var config = new RTCConfiguration
        {
            iceServers = new[] { new RTCIceServer { urls = new[] { "stun:stun.cloudflare.com:3478" } } },
        };
        pc = new RTCPeerConnection(ref config);
        pc.OnConnectionStateChange = s => Log("connection " + s);

        Reply offer = null;
        yield return Ask(new Signal { t = "open" }, x => offer = x);
        Log("offer received, " + offer.sdp.Length + " chars, max-message-size line: " + Line(offer.sdp, "a=max-message-size"));

        var remote = new RTCSessionDescription { type = RTCSdpType.Offer, sdp = offer.sdp };
        var setRemote = pc.SetRemoteDescription(ref remote);
        yield return setRemote;
        if (setRemote.IsError) { Fail("setRemote " + setRemote.Error.message); yield break; }
        var create = pc.CreateAnswer();
        yield return create;
        if (create.IsError) { Fail("createAnswer " + create.Error.message); yield break; }
        var desc = create.Desc;
        var setLocal = pc.SetLocalDescription(ref desc);
        yield return setLocal;
        if (setLocal.IsError) { Fail("setLocal " + setLocal.Error.message); yield break; }
        var answer = pc.LocalDescription.sdp;
        Log("answer max-message-size line: " + Line(answer, "a=max-message-size") + ", candidates inline: " + (answer.Contains("a=candidate") ? "yes" : "no"));

        Reply answered = null;
        yield return Ask(new Signal { t = "answer", sdp = answer }, x => answered = x);

        var deadline = Time.realtimeSinceStartup + 15;
        while (pc.ConnectionState != RTCPeerConnectionState.Connected && Time.realtimeSinceStartup < deadline) yield return null;
        if (pc.ConnectionState != RTCPeerConnectionState.Connected) { Fail("not connected: " + pc.ConnectionState); yield break; }
        Log($"connected in {Ms()} ms");

        Reply ch = null;
        yield return Ask(new Signal { t = "connected" }, x => ch = x);
        Log($"channels frame={ch.frame} input={ch.input} serverMaxBytes={ch.maxBytes}");

        frame = pc.CreateDataChannel("frames", new RTCDataChannelInit { negotiated = true, id = ch.frame, ordered = false, maxRetransmits = 0 });
        input = pc.CreateDataChannel("input", new RTCDataChannelInit { negotiated = true, id = ch.input, ordered = false, maxRetransmits = 0 });
        frame.OnMessage = OnFrame;
        frame.OnClose = () => Log("frame channel closed");
        input.OnClose = () => Log("input channel closed");
        input.OnMessage = b => Log("unexpected message on input: " + b.Length);

        deadline = Time.realtimeSinceStartup + 10;
        while ((frame.ReadyState != RTCDataChannelState.Open || input.ReadyState != RTCDataChannelState.Open) && Time.realtimeSinceStartup < deadline) yield return null;
        if (frame.ReadyState != RTCDataChannelState.Open) { Fail("frame channel " + frame.ReadyState); yield break; }
        Log($"channels open in {Ms()} ms; frame ordered={frame.Ordered} maxRetransmits={frame.MaxRetransmits} negotiated={frame.Negotiated} id={frame.Id}");

        for (var i = 0; i < 3; i++)
        {
            frame.Send("ack");
            yield return new WaitForSecondsRealtime(0.03f);
        }
        Log($"acked at {Ms()} ms");

        yield return new WaitForSecondsRealtime(6);
        Log($"after 6 s: frames={frames} (n {frameMin}..{frameMax}, {(frameMax - frameMin + 1) - frames} missing) big={bigs}");

        for (var i = 0; i < 20; i++)
        {
            input.Send(Encoding.UTF8.GetBytes($"ping:{i}:{Time.realtimeSinceStartupAsDouble * 1000:F1}"));
            yield return new WaitForSecondsRealtime(0.05f);
        }
        yield return new WaitForSecondsRealtime(1);
        Log($"pongs={pongs}/20 avgRtt={(pongs > 0 ? rttSum / pongs : 0):F1} ms");

        using (var r = UnityWebRequest.Get(Base + "/stats"))
        {
            yield return r.SendWebRequest();
            Log("relay stats " + r.downloadHandler.text);
        }

        frame.Close();
        input.Close();
        yield return new WaitForSecondsRealtime(0.5f);
        pc.Close();
        Log(pongs > 0 && frames > 0 ? "RESULT PASS" : "RESULT FAIL");
    }

    void OnFrame(byte[] b)
    {
        var s = Encoding.UTF8.GetString(b);
        if (s.StartsWith("frame:"))
        {
            var n = int.Parse(s.Split(':')[1]);
            frames++;
            frameMin = Math.Min(frameMin, n);
            frameMax = Math.Max(frameMax, n);
        }
        else if (s.StartsWith("pong:"))
        {
            pongs++;
            rttSum += Time.realtimeSinceStartupAsDouble * 1000 - double.Parse(s.Split(':')[2]);
        }
        else if (s.StartsWith("big:"))
        {
            bigs++;
            Log("big frame " + b.Length + " bytes");
        }
    }

    IEnumerator Ask(Signal s, Action<Reply> done)
    {
        using var r = Post("/signal/" + id, s.sdp == null ? "{\"t\":\"" + s.t + "\"}" : JsonUtility.ToJson(s));
        yield return r.SendWebRequest();
        if (r.result != UnityWebRequest.Result.Success) Fail(s.t + ": " + r.error + " " + r.downloadHandler.text);
        else done(JsonUtility.FromJson<Reply>(r.downloadHandler.text));
    }

    static UnityWebRequest Post(string path, string json)
    {
        var r = new UnityWebRequest(Base + path, "POST")
        {
            uploadHandler = new UploadHandlerRaw(Encoding.UTF8.GetBytes(json)),
            downloadHandler = new DownloadHandlerBuffer(),
        };
        r.SetRequestHeader("content-type", "application/json");
        return r;
    }

    static string Line(string sdp, string prefix)
    {
        foreach (var l in sdp.Split('\n')) if (l.StartsWith(prefix)) return l.Trim();
        return "(none)";
    }

    int Ms() => (int)((Time.realtimeSinceStartup - t0) * 1000);
    void Fail(string why) => Log("RESULT FAIL " + why);

    void OnDestroy()
    {
        frame?.Dispose();
        input?.Dispose();
        pc?.Dispose();
    }
}
#endif
