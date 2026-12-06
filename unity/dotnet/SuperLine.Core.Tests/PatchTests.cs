using Newtonsoft.Json.Linq;
using SuperLine.Multiplayer;

namespace SuperLine.Tests;

public sealed class PatchTests
{
    static JToken J(string s) => JToken.Parse(s);

    [Theory]
    [InlineData("{\"a\":1,\"b\":{\"c\":2}}", "{\"a\":[5]}", "{\"a\":5,\"b\":{\"c\":2}}")]
    [InlineData("{\"a\":1,\"b\":{\"c\":2}}", "{\"b\":{\"c\":0}}", "{\"a\":1,\"b\":{}}")]
    [InlineData("{\"a\":1}", "{\"n\":[{\"x\":1}]}", "{\"a\":1,\"n\":{\"x\":1}}")]
    [InlineData("{\"l\":[1,2,3]}", "{\"l\":[{\"1\":[9]},2]}", "{\"l\":[1,9]}")]
    [InlineData("{\"l\":[1]}", "{\"l\":[{\"2\":[7]},3]}", "{\"l\":[1,null,7]}")]
    [InlineData("{\"l\":[{\"x\":1},{\"x\":2}]}", "{\"l\":[{\"1\":{\"x\":[5]}},2]}", "{\"l\":[{\"x\":1},{\"x\":5}]}")]
    public void Applies_the_ts_patch_format(string baseJson, string patch, string expected)
    {
        var b = J(baseJson);
        var copy = b.DeepClone();
        var next = StatePatch.Apply(b, J(patch));
        Assert.True(JToken.DeepEquals(J(expected), next), next.ToString());
        Assert.True(JToken.DeepEquals(copy, b), "the base was changed");
    }
}

public sealed class ClockTests
{
    [Fact]
    public void Estimates_the_tick_from_readings_and_the_round_trip()
    {
        var c = new ServerClock();
        Assert.Null(c.Tick(0));
        c.RoundTrip(100);
        c.Reading(10, 20, 0, "e", 1000);
        Assert.Equal(10 + 50 * 20 / 1000.0, c.Tick(1000));
        Assert.Equal(11 + 50 * 20 / 1000.0, c.Tick(1050));
        c.Reading(5, 20, null, "e", 2000);
        Assert.Equal(5, c.Tick(9999));
        c.Reading(100, 20, 0, "f", 3000);
        Assert.Equal("f", c.Epoch);
        Assert.Equal(101, c.Tick(3000));
    }
}

public sealed class PredictorTests
{
    sealed class Source : IPredictSource
    {
        public string Seat => "me";
        public double TickRate => 20;
        public double SendRate => 20;
        public long Tick { get; set; }
        public JToken State { get; set; }
        public double? Clock;
        public double? ServerTick(double now) => Clock;
    }

    [Fact]
    public void Replays_pending_commands_and_steps_up_to_the_clock_plus_lead()
    {
        var json = SuperLineClient.DefaultJson();
        var src = new Source { Tick = 10, State = JToken.Parse("{\"players\":{\"me\":{\"x\":0,\"vx\":1}},\"count\":0,\"ticks\":10}"), Clock = 13.2 };
        var p = new Predictor<Arena, ArenaCommand, Player>(new ArenaWorld(), src, json);
        var s = p.Predicted(0);
        Assert.Equal(4, s.Players["me"].X);
        Assert.Same(s, p.Predicted(0));
        p.Sent(1, new ArenaCommand { Type = "move", Dx = 10 }, 0);
        Assert.Equal(1, p.PendingCount);
        Assert.Equal(14, p.Predicted(0).Players["me"].X);
        src.State = JToken.Parse("{\"players\":{\"me\":{\"x\":12,\"vx\":1}},\"count\":1,\"ticks\":13}");
        src.Tick = 13;
        p.Shown(1);
        Assert.Equal(0, p.PendingCount);
        Assert.Equal(13, p.Predicted(0).Players["me"].X);
    }
}
