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

    [Fact]
    public void A_patched_state_shares_what_the_patch_left_alone()
    {
        var from = StateNode.From(J("{\"map\":{\"tiles\":[1,2,3]},\"players\":{\"a\":{\"x\":1},\"b\":{\"x\":2}},\"list\":[{\"k\":1},{\"k\":2}]}"));
        var next = from.Apply(J("{\"players\":{\"a\":{\"x\":[5]}},\"list\":[{\"1\":{\"k\":[9]}},2]}"));
        Assert.Same(from.Items[0], next.Items[0]);
        Assert.Same(from.Items[1].Items[1], next.Items[1].Items[1]);
        Assert.NotSame(from.Items[1].Items[0], next.Items[1].Items[0]);
        Assert.Same(from.Items[2].Items[0], next.Items[2].Items[0]);
        Assert.True(JToken.DeepEquals(J("{\"map\":{\"tiles\":[1,2,3]},\"players\":{\"a\":{\"x\":5},\"b\":{\"x\":2}},\"list\":[{\"k\":1},{\"k\":9}]}"), next.Token()));
        Assert.True(JToken.DeepEquals(J("{\"x\":1}"), from.Items[1].Items[0].Token()), "the base was changed");
    }

    sealed class Shape
    {
        public string Name;
        public double? Size;
        public long Count;
        public bool On;
        public string When;
        public List<int[]> Grid;
        public Dictionary<string, Shape> Kids;
        [Newtonsoft.Json.JsonConverter(typeof(Shared))] public JToken Map;
        public int After;
    }

    sealed class Shared : Newtonsoft.Json.JsonConverter
    {
        public override bool CanConvert(Type t) => true;
        public override object ReadJson(Newtonsoft.Json.JsonReader reader, Type t, object existing, Newtonsoft.Json.JsonSerializer s) => reader is StateReader r ? r.TakeToken() : JToken.Load(reader);
        public override void WriteJson(Newtonsoft.Json.JsonWriter writer, object value, Newtonsoft.Json.JsonSerializer s) => ((JToken)value).WriteTo(writer);
    }

    [Fact]
    public void A_state_reads_into_a_type_as_its_json_would_and_a_converter_takes_a_part_uncopied()
    {
        var json = SuperLineClient.DefaultJson();
        var text = "{\"name\":\"a\",\"size\":1.5,\"count\":9007199254740991,\"on\":true,\"when\":\"2026-01-02T03:04:05.000Z\",\"grid\":[[1,2],[],[3]],"
            + "\"kids\":{\"k\":{\"name\":null,\"size\":null,\"count\":0,\"on\":false,\"grid\":null,\"kids\":{},\"map\":[1,{\"z\":null}],\"after\":1}},\"map\":{\"tiles\":[1,2,{\"deep\":[true]}]},\"after\":7}";
        var parsed = SuperLineClient.ParseJson(text);
        var node = StateNode.From(parsed);
        var shape = node.To<Shape>(json);
        var plain = JToken.FromObject(shape, json);
        Assert.True(JToken.DeepEquals(JToken.FromObject(parsed.ToObject<Shape>(json), json), plain), plain.ToString());
        Assert.Equal("2026-01-02T03:04:05.000Z", shape.When);
        Assert.Equal(7, shape.After);
        Assert.Equal(1, shape.Kids["k"].After);
        Assert.True(JToken.DeepEquals(parsed, node.Token()));

        var next = node.Apply(J("{\"after\":[8],\"kids\":{\"k\":{\"after\":[2]}}}"));
        var later = next.To<Shape>();
        Assert.Equal(8, later.After);
        Assert.Same(shape.Map, later.Map);
        Assert.Same(shape.Kids["k"].Map, later.Kids["k"].Map);
        Assert.Null(later.Map.Parent);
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
    [Fact]
    public void A_late_reading_bends_the_clock_and_never_steps_it()
    {
        var c = new ServerClock();
        c.Reading(10, 20, 0, "e", 1000);
        var before = c.Tick(2040).Value;
        c.Reading(30, 20, 0, "e", 2040);
        Assert.Equal(before, c.Tick(2040).Value, 9);
        Assert.True(c.Tick(2100) > before);
        Assert.Equal(30 + (2300 - 2010) * 20 / 1000.0, c.Tick(2300).Value, 9);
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
        public StateNode State { get; set; }
        public double? Clock;
        public double? ServerTick(double now) => Clock;
    }

    [Fact]
    public void Replays_pending_commands_and_steps_up_to_the_clock_plus_lead()
    {
        var json = SuperLineClient.DefaultJson();
        var src = new Source { Tick = 10, State = StateNode.From(JToken.Parse("{\"players\":{\"me\":{\"x\":0,\"vx\":1}},\"count\":0,\"ticks\":10}")), Clock = 13.2 };
        var p = new Predictor<Arena, ArenaCommand, Player>(new ArenaWorld(), src, json);
        var s = p.Predicted(0);
        Assert.Equal(4, s.Players["me"].X);
        Assert.Same(s, p.Predicted(0));
        p.Sent(1, new ArenaCommand { Type = "move", Dx = 10 }, 0);
        Assert.Equal(1, p.PendingCount);
        Assert.Equal(14, p.Predicted(0).Players["me"].X);
        src.State = StateNode.From(JToken.Parse("{\"players\":{\"me\":{\"x\":12,\"vx\":1}},\"count\":1,\"ticks\":13}"));
        src.Tick = 13;
        p.Shown(1);
        Assert.Equal(0, p.PendingCount);
        Assert.Equal(13, p.Predicted(0).Players["me"].X);
    }

    [Fact]
    public void Holds_its_lead_while_the_commands_land_a_tick_apart()
    {
        var json = SuperLineClient.DefaultJson();
        var src = new Source { Tick = 10, State = StateNode.From(JToken.Parse("{\"players\":{},\"count\":0,\"ticks\":10}")), Clock = 10.5 };
        var p = new Predictor<Arena, ArenaCommand, Player>(new ArenaWorld(), src, json);
        var seen = new List<double>();
        for (var seq = 1; seq <= 20; seq++)
        {
            p.Sent(seq, new ArenaCommand { Type = "move", Dx = 1 }, 0);
            p.Applied(seq, 10 + 1 + seq % 2);
            p.Settle(seq);
            seen.Add(p.Lead);
        }
        Assert.All(seen, lead => Assert.Equal(3, lead));
    }
}

public sealed class GlideTests
{
    static Glide<double> New() => new((a, b, t) => a + (b - a) * t, 50);

    [Fact]
    public void A_frame_that_predicts_the_same_place_leaves_the_pace_alone()
    {
        var g = New();
        g.At(0, true, 10, 0);
        Assert.Equal(0, g.At(1, true, 11, 50));
        Assert.Equal(0.25, g.At(1, false, 11.25, 62.5), 6);
        Assert.Equal(0.5, g.At(1, true, 11.5, 75), 6);
        Assert.Equal(0.75, g.At(1, true, 11.75, 87.5), 6);
        Assert.Equal(1, g.At(2, true, 12, 100), 6);
        Assert.Equal(1.5, g.At(2, false, 12.5, 125), 6);
    }

    [Fact]
    public void A_correction_within_a_tick_is_bent_in_over_one_tick()
    {
        var g = New();
        g.At(0, true, 10, 0);
        g.At(1, true, 11, 50);
        Assert.Equal(0.5, g.At(3, true, 11.5, 75), 6);
        var mid = g.At(3, false, 11.75, 87.5);
        Assert.InRange(mid, 0.75, 2.25);
        Assert.Equal(3.5, g.At(4, false, 12.5, 125), 6);
    }
}
