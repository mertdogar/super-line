using System;
using System.Diagnostics;
using System.IO;
using System.Threading.Tasks;

namespace SuperLine.Tests;

/// <summary>Starts unity/test-server once for the run, or uses the ports in SUPERLINE_TEST_PORTS ("port authPort mpPort fastPort relayPort") when set.</summary>
public sealed class ServerFixture : IAsyncLifetime
{
    Process process;
    public string Url { get; private set; }
    /// <summary>The plugin-auth server: WebSocket at <see cref="AuthUrl"/>, `GET /mint?userId=` at <see cref="AuthHttp"/>.</summary>
    public string AuthUrl { get; private set; }
    public string AuthHttp { get; private set; }
    /// <summary>The plugin-multiplayer server: one ticking world in patch frames, plus `kick`.</summary>
    public string MpUrl { get; private set; }
    /// <summary>A world with a fast path whose links are binary WebSockets at <see cref="RelayUrl"/>.</summary>
    public string FastUrl { get; private set; }
    public string RelayUrl { get; private set; }

    public async Task InitializeAsync()
    {
        var given = Environment.GetEnvironmentVariable("SUPERLINE_TEST_PORTS");
        if (!string.IsNullOrEmpty(given))
        {
            Use(given);
            return;
        }
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir != null && !Directory.Exists(Path.Combine(dir.FullName, "unity", "test-server"))) dir = dir.Parent;
        if (dir == null) throw new InvalidOperationException("unity/test-server not found above " + AppContext.BaseDirectory);
        process = new Process
        {
            StartInfo = new ProcessStartInfo("/bin/sh", "-c \"exec pnpm exec tsx server.ts\"")
            {
                WorkingDirectory = Path.Combine(dir.FullName, "unity", "test-server"),
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                UseShellExecute = false,
            },
        };
        process.StartInfo.Environment["PORT"] = "0";
        var ready = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        var log = new System.Text.StringBuilder();
        process.OutputDataReceived += (_, e) =>
        {
            if (e.Data == null) return;
            log.AppendLine(e.Data);
            if (e.Data.StartsWith("READY ")) ready.TrySetResult(e.Data.Substring(6).Trim());
        };
        process.ErrorDataReceived += (_, e) =>
        {
            if (e.Data != null) log.AppendLine(e.Data);
        };
        process.Exited += (_, _) => ready.TrySetException(new InvalidOperationException("test server exited:\n" + log));
        process.EnableRaisingEvents = true;
        process.Start();
        process.BeginOutputReadLine();
        process.BeginErrorReadLine();
        var done = await Task.WhenAny(ready.Task, Task.Delay(60_000));
        if (done != ready.Task) throw new TimeoutException("test server not ready in 60 s:\n" + log);
        Use(await ready.Task);
    }

    void Use(string ports)
    {
        var p = ports.Split(' ');
        Url = $"ws://127.0.0.1:{p[0]}";
        AuthUrl = $"ws://127.0.0.1:{p[1]}";
        AuthHttp = $"http://127.0.0.1:{p[1]}";
        MpUrl = $"ws://127.0.0.1:{p[2]}";
        FastUrl = $"ws://127.0.0.1:{p[3]}";
        RelayUrl = $"ws://127.0.0.1:{p[4]}";
    }

    public Task DisposeAsync()
    {
        if (process is { HasExited: false }) process.Kill(entireProcessTree: true);
        process?.Dispose();
        return Task.CompletedTask;
    }
}

[CollectionDefinition("server")]
public sealed class ServerCollection : ICollectionFixture<ServerFixture>
{
}
